/**
 * WeCom (企业微信) messaging connector — the fourth implementation of the MessagingChannelConnector
 * seam, and the second whose platform speaks a long connection. It owns everything WeCom-specific:
 * the config document's shape (BotID + Secret), the transport behind it (injectable for tests —
 * see wecom-gateway.ts), and the reduction of the two subscribed frame kinds to the bridge's
 * normalized inbound shape.
 *
 * ## One connection carries both directions
 *
 * Unlike QQ — whose outbound half is an HTTP OpenAPI while only inbound arrives on the gateway —
 * WeCom's replies are FRAMES ON THE SAME WebSocket the callbacks arrive on. So this connector
 * keeps the gateway session alive on itself: `connect` opens it for inbound, and the client
 * `createClient` hands the bridge sends through that same session rather than opening a second
 * one. The account is part of the session key for the same reason QQ's ledgers are: one bot has
 * one event stream, and two sessions on it would race (the enable gate already refuses the
 * second live binding, but the connector must not depend on that).
 *
 * A send with no live session — the test-message endpoint on a saved-but-dark binding, or a
 * run whose gateway is between reconnects — uses a ONE-SHOT session: subscribe, send, close. It
 * costs a handshake, which is the price of a channel whose only mouth is a connection; throwing
 * instead would report a working credential as broken.
 *
 * ## Replies, and why each is one frame
 *
 * WeCom's `aibot_respond_msg` carries a `finish` flag: several `finish:false` segments followed
 * by one `finish:true` is the platform's streaming reply. The bridge's outbound model does not
 * fit that shape on its own — it decides WHERE a reply goes and splits a long one into chunks,
 * but it never tells a connector which chunk is the last of a run. Sending every chunk as its
 * own finished sequence (`finish:true`) is therefore the honest mapping today: one outbound
 * message per call, exactly as Feishu and Telegram deliver, with nothing held back. The codec
 * keeps the segmented form (encodeRespond takes `finish`), so a run boundary the bridge grows
 * later — an end-of-run signal — can adopt it without touching the wire.
 *
 * ## Text only, and why Markdown arrives as text
 *
 * Inbound: a callback body is one text message or nothing this product can use. A non-text
 * `msgtype` normalizes to a message with no text and no attachments, which the bridge answers
 * with its not-supported notice — the same outcome as dropping it, minus the silence. Images
 * and files are NOT fetched: nothing here decodes them yet, and a notice that names what stayed
 * behind beats a half-delivered attachment.
 *
 * Outbound: the platform's text frame has no Markdown. With `renderMarkdown` on (the default),
 * the reply is reduced to its PLAIN TEXT first — markers gone, links kept as `text (url)` — so
 * the reader sees prose where the other channels show formatting. Off, the source goes as
 * written. Either way a message is never lost to a rendering the platform refuses.
 */
import { MessagingUnsupportedError } from "./media.js";
import type {
  MessagingChannelConnector,
  MessagingClient,
  MessagingConnection,
  MessagingConnectorHandlers,
  MessagingInboundMessage,
  MessagingSendOptions,
} from "./connector.js";
import { parseMarkdown } from "./markdown.js";
import { markdownTextOf } from "./plaintext.js";
import { WecomGatewaySession, stripMention } from "./wecom-gateway.js";
import type {
  WecomCredentials,
  WecomMsgCallbackBody,
  WecomSocket,
  WecomTransportOpts,
} from "./wecom-gateway.js";
import { Component, Bind } from "@prismshadow/penguin-core/kernel";

/** The WeCom binding's stored config document (`messaging_bindings.config_json`). */
export interface WeComBindingConfig extends Record<string, unknown> {
  botId: string;
  secret: string;
  /** Private-deployment gateway override; blank means the official host. */
  wsUrl?: string;
}

/** Narrows a stored config document; throws a readable error on a malformed one. */
export function wecomConfigOf(config: Record<string, unknown>): WeComBindingConfig {
  const { botId, secret } = config;
  if (typeof botId !== "string" || botId === "" || typeof secret !== "string" || secret === "") {
    throw new Error("malformed wecom binding config (botId/secret)");
  }
  const wsUrl =
    typeof config.wsUrl === "string" && config.wsUrl.trim() !== ""
      ? config.wsUrl.trim()
      : undefined;
  return wsUrl === undefined ? { botId, secret } : { botId, secret, wsUrl };
}

/**
 * The reply ref: the chat id with the inbound message's own id appended, because a WeCom
 * response must name BOTH the chat and the message it answers (streaming replies carry the
 * inbound `msgid`; the bridge threads only the run's first chunk, so the connector reads the
 * chat off the ref too rather than trusting the row's last chat). Also the bridge's inbound
 * dedupe key — the platform may push one `msgid` more than once.
 *
 * A JSON pair, not a separator: both halves are opaque to this product and either may carry
 * any character the platform invents, so a delimiter would be guesswork that a future id can
 * break silently. The ref stays a string because that is what the bridge stores.
 */
export function wecomReplyRefOf(chatId: string, msgid: string): string {
  return JSON.stringify([chatId, msgid]);
}

/** Reads a reply ref back to its chat and message; throws on a ref this connector did not mint. */
export function parseWecomReplyRef(ref: string): { chatId: string; msgid: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(ref);
  } catch {
    throw new Error(`malformed wecom reply ref "${ref}"`);
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length !== 2 ||
    typeof parsed[0] !== "string" ||
    parsed[0] === "" ||
    typeof parsed[1] !== "string" ||
    parsed[1] === ""
  ) {
    throw new Error(`malformed wecom reply ref "${ref}"`);
  }
  return { chatId: parsed[0], msgid: parsed[1] };
}

// Re-exported for the connector tests and any caller that renders WeCom's text form; the
// renderer itself lives in plaintext.ts, shared with DingTalk's robot (both are plain-text).
export { markdownTextOf } from "./plaintext.js";

/**
 * One inbound callback frame as the bridge sees it. Exported for the transport tests: this is
 * the whole of the channel's normalization, and it must be readable without a socket.
 */
export function wecomInboundMessageOf(body: WecomMsgCallbackBody): MessagingInboundMessage {
  // `chattype` is "single" or "group"; anything else (a future value, a malformed frame)
  // reads as a direct chat, the shape that needs no reply target beyond the chat itself.
  const chatKind = body.chattype === "group" ? "group" : "direct";
  const raw = body.text?.content;
  const text =
    body.msgtype === "text" && typeof raw === "string"
      ? // A group message packs "@机器人名 正文" into the content; the mention is the platform's
        // addressing, not the user's words. A single chat carries no mention and stripMention
        // returns it unchanged.
        (chatKind === "group" ? stripMention(raw) : raw).trim() || null
      : null;
  return {
    chatId: typeof body.chatid === "string" ? body.chatid : "",
    chatKind,
    // The dedupe key: the platform guarantees delivery by pushing one msgid more than once,
    // and the bridge collapses repeats downstream. No id opts out rather than deduping wrong.
    messageId: typeof body.msgid === "string" ? body.msgid : "",
    text,
    ...(typeof body.from?.userid === "string"
      ? { senderId: body.from.userid, senderName: body.from.name ?? body.from.userid }
      : {}),
  };
}

export interface WecomConnectorOpts {
  /** Test hook: the sockets the gateway sessions run on (default: undici's WebSocket). */
  createSocket?: (url: string) => WecomSocket;
  /** Test hook: gateway reconnect backoff (default: exponential, 1s → 60s). */
  retryMs?: (failures: number) => number;
  /** Test hook: heartbeat interval. */
  heartbeatMs?: number;
  /** Test hook: subscription deadline. */
  handshakeTimeoutMs?: number;
  /** Test hook: outbound response deadline. */
  callTimeoutMs?: number;
}

export class WecomConnector implements MessagingChannelConnector {
  readonly channel = "wecom" as const;

  /**
   * The live gateway of each connected bot, keyed by BotID. It lives on the connector rather
   * than on the connection object for the reason QQ's ledgers do: inbound events arrive through
   * `connect`, sends through the client `createClient` hands the bridge, and both halves need
   * the same wire.
   */
  private readonly sessions = new Map<string, WecomGatewaySession>();

  constructor(private readonly opts: WecomConnectorOpts = {}) {}

  async createClient(config: Record<string, unknown>): Promise<MessagingClient> {
    const creds = wecomConfigOf(config);
    const send = (text: string, chatId: string, msgid: string | null): Promise<void> =>
      this.withSession(creds, (session) =>
        msgid === null
          ? session.sendText(chatId, text)
          : session.respond({ chatId, msgid, content: text, finish: true }),
      );
    // A local binding rather than a method call: inside the object literal below `this`
    // is the client, not the connector.
    const probe = (): Promise<void> => this.withSession(creds, () => Promise.resolve());
    return {
      // The subscription IS the credential check: a bot the platform accepts is a credential
      // that works, and one it refuses is reported with the platform's own errcode text.
      checkCredentials: (): Promise<null> => probe().then(() => null),
      sendText: (chatId, text, opts) => send(this.rendered(text, opts), chatId, null),
      replyText: (ref, text, opts) => {
        const { chatId, msgid } = parseWecomReplyRef(ref);
        return send(this.rendered(text, opts), chatId, msgid);
      },
      sendImage: () => Promise.reject(unsupported("an image")),
      sendFile: () => Promise.reject(unsupported("a file")),
    };
  }

  async connect(
    config: Record<string, unknown>,
    handlers: MessagingConnectorHandlers,
  ): Promise<MessagingConnection> {
    const creds = wecomConfigOf(config);
    // A re-connect on the same bot (a credential save that restarted the connector) must not
    // leave two sessions reading one event stream.
    this.forget(creds.botId);
    const session = this.newSession(creds, {
      onMessage: (body) => {
        void handlers.onMessage(wecomInboundMessageOf(body));
      },
      ...(handlers.onReady ? { onReady: handlers.onReady } : {}),
      ...(handlers.onError ? { onError: handlers.onError } : {}),
    });
    session.start();
    this.sessions.set(creds.botId, session);
    return {
      close: () => {
        this.forget(creds.botId);
      },
    };
  }

  // —— The shared wire ————————————————————————————————————————————————————————

  /** The gateway options a session is built with: the connector's hooks, verbatim. */
  private gatewayOpts(): WecomTransportOpts {
    return {
      ...(this.opts.createSocket !== undefined ? { createSocket: this.opts.createSocket } : {}),
      ...(this.opts.retryMs !== undefined ? { retryMs: this.opts.retryMs } : {}),
      ...(this.opts.heartbeatMs !== undefined ? { heartbeatMs: this.opts.heartbeatMs } : {}),
      ...(this.opts.handshakeTimeoutMs !== undefined
        ? { handshakeTimeoutMs: this.opts.handshakeTimeoutMs }
        : {}),
      ...(this.opts.callTimeoutMs !== undefined ? { callTimeoutMs: this.opts.callTimeoutMs } : {}),
    };
  }

  private newSession(
    creds: WecomCredentials,
    handlers: ConstructorParameters<typeof WecomGatewaySession>[1],
  ): WecomGatewaySession {
    return new WecomGatewaySession(creds, handlers, this.gatewayOpts());
  }

  /** Closes and forgets one bot's live session (idempotent). */
  private forget(botId: string): void {
    const session = this.sessions.get(botId);
    if (session === undefined) return;
    this.sessions.delete(botId);
    session.close();
  }

  /**
   * Runs `fn` against a live session when there is a ready one, and against a one-shot
   * session otherwise — the test-message endpoint on a dark binding, or a send racing a
   * reconnect. The one-shot form subscribes, resolves, and closes; a subscription the platform
   * refuses propagates, because a credential that cannot open the wire cannot deliver either.
   */
  private async withSession<T>(
    creds: WecomCredentials,
    fn: (session: WecomGatewaySession) => Promise<T>,
  ): Promise<T> {
    const live = this.sessions.get(creds.botId);
    if (live !== undefined && live.ready) return fn(live);

    let failure: unknown = null;
    const session = this.newSession(creds, {
      onMessage: () => {},
      onError: (err) => {
        failure = err;
      },
    });
    try {
      await new Promise<void>((resolve, reject) => {
        session.start();
        const deadline = Date.now() + (this.opts.handshakeTimeoutMs ?? 30_000);
        const tick = (): void => {
          if (session.ready) {
            resolve();
            return;
          }
          // A refused subscription reports through onError long before the deadline; waiting
          // for the full timeout would turn the platform's own reason into "too slow".
          if (failure !== null) {
            reject(failure instanceof Error ? failure : new Error(String(failure)));
            return;
          }
          if (Date.now() > deadline) {
            reject(new Error("wecom gateway did not finish its subscription"));
            return;
          }
          setTimeout(tick, 10);
        };
        tick();
      });
      return await fn(session);
    } finally {
      session.close();
    }
  }

  /** Applies the binding's Markdown preference: rendered as plain text, or sent as written. */
  private rendered(text: string, opts: MessagingSendOptions | undefined): string {
    return opts?.markdown === true ? markdownTextOf(parseMarkdown(text)) : text;
  }
}

function unsupported(what: string): MessagingUnsupportedError {
  return new MessagingUnsupportedError(`WeCom cannot send ${what} yet.`);
}

/** The wecom connector, contributed to messaging.connectors like any third-party one would be. */
@Component({
  contributes: {
    "MessagingModule.connectors": [
      {
        id: "messaging-wecom.connector",
        channel: "wecom",
      },
    ],
  },
})
export class WecomMessaging {
  @Bind("messaging-wecom.connector") connector!: MessagingChannelConnector;
  setup() {
    this.connector = new WecomConnector();
  }
}
