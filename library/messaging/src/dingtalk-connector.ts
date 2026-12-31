/**
 * DingTalk (钉钉) messaging connector — Stream 模式长连接渠道。入站走 WebSocket（见
 * dingtalk-stream.ts），出站走 OpenAPI HTTP，两者凭证同一对 AppKey/AppSecret。
 *
 * ## 与企微的分工差异
 *
 * 企微的出站帧与入站回调共用同一条 wss，连接器因此自持会话；钉钉的出站是独立的
 * OpenAPI（`/v1.0/robot/oToMessages/batchSend`、`/v1.0/robot/groupMessages/send`，
 * `x-acs-dingtalk-access-token` 鉴权），所以本连接器只把 Stream 会话用于入站，出站由
 * `createClient` 直接发 HTTP——没有「暗绑定」问题：出站目标已编码在 chatId/reply ref 里。
 *
 * ## 会话定位编码
 *
 * 出站需要按会话类型取不同字段：群聊用 `conversationId`（openConversationId），单聊用
 * `senderStaffId`（userIds）。chatId 因此带类型前缀（`c:`/`u:`），reply ref 沿用企微的
 * JSON 二元组（[chatId, msgId]），msgid 主要充当桥的入站去重键——钉钉 OpenAPI 没有
 * 「回复某条消息」的概念，发消息即主动推送。
 *
 * ## 文本与 Markdown
 *
 * 机器人消息支持 text/markdown 等模板；这里统一走 text（`sampleText` +
 * `msgParam.content`）。`renderMarkdown` 开启（默认）时先把回复树归约为纯文本，与企微
 * 同一渲染器（plaintext.ts），读者看到的是文字而不是 `**`、`#`。
 */
import { userAgent } from "@prismshadow/penguin-core";
import { MessagingUnsupportedError } from "./media.js";
import type {
  MessagingChannelConnector,
  MessagingClient,
  MessagingConnection,
  MessagingConnectorHandlers,
  MessagingInboundMessage,
  MessagingSendOptions,
} from "./connector.js";
import { MessagingChannelError, httpStatusRecovers } from "./connector.js";
import { parseMarkdown } from "./markdown.js";
import { markdownTextOf } from "./plaintext.js";
import { Component, Bind } from "@prismshadow/penguin-core/kernel";
import { DingtalkStreamSession, DINGTALK_API_BASE } from "./dingtalk-stream.js";
import type {
  DingtalkCredentials,
  DingtalkSocket,
  DingtalkTransportOpts,
} from "./dingtalk-stream.js";

/** The DingTalk binding's stored config document (`messaging_bindings.config_json`). */
export interface DingtalkBindingConfig extends Record<string, unknown> {
  appKey: string;
  appSecret: string;
}

/** Narrows a stored config document; throws a readable error on a malformed one. */
export function dingtalkConfigOf(config: Record<string, unknown>): DingtalkBindingConfig {
  const { appKey, appSecret } = config;
  if (
    typeof appKey !== "string" ||
    appKey === "" ||
    typeof appSecret !== "string" ||
    appSecret === ""
  ) {
    throw new Error("malformed dingtalk binding config (appKey/appSecret)");
  }
  return { appKey, appSecret };
}

/**
 * The reply ref: a JSON pair of the chat id and the inbound message id — same encoding as
 * WeCom, for the same reason (either half may carry any character). The bridge stores it;
 * this connector reads it back.
 */
export function dingtalkReplyRefOf(chatId: string, msgId: string): string {
  return JSON.stringify([chatId, msgId]);
}

/** Reads a reply ref back to its chat and message; throws on a ref this connector did not mint. */
export function parseDingtalkReplyRef(ref: string): { chatId: string; msgId: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(ref);
  } catch {
    throw new Error(`malformed dingtalk reply ref "${ref}"`);
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length !== 2 ||
    typeof parsed[0] !== "string" ||
    parsed[0] === "" ||
    typeof parsed[1] !== "string" ||
    parsed[1] === ""
  ) {
    throw new Error(`malformed dingtalk reply ref "${ref}"`);
  }
  return { chatId: parsed[0], msgId: parsed[1] };
}

/** 出站目标：群聊用会话 id，单聊用成员 id。chatId 的前缀就是类型判别。 */
export type DingtalkTarget =
  { kind: "group"; conversationId: string } | { kind: "user"; userId: string };

/** Reads a chat id back to its send target; throws on one this connector did not mint. */
export function parseDingtalkChatId(chatId: string): DingtalkTarget {
  if (chatId.startsWith("c:")) {
    const conversationId = chatId.slice(2);
    if (conversationId === "") throw new Error(`malformed dingtalk chat id "${chatId}"`);
    return { kind: "group", conversationId };
  }
  if (chatId.startsWith("u:")) {
    const userId = chatId.slice(2);
    if (userId === "") throw new Error(`malformed dingtalk chat id "${chatId}"`);
    return { kind: "user", userId };
  }
  throw new Error(`malformed dingtalk chat id "${chatId}"`);
}

/** One inbound callback's business JSON, reduced to the bridge's shape. */
export function dingtalkInboundMessageOf(data: Record<string, unknown>): MessagingInboundMessage {
  const conversationType = typeof data.conversationType === "string" ? data.conversationType : "";
  const conversationId = typeof data.conversationId === "string" ? data.conversationId : "";
  const senderStaffId = typeof data.senderStaffId === "string" ? data.senderStaffId : "";
  const chatKind = conversationType === "2" ? "group" : "direct";
  // 群聊的会话 id 是 conversationId，单聊没有它——出站必须发到正确的地方，缺 id 时不
  // 猜（宁可让桥报「没有会话」，也不把群消息回到个人）。
  const chatId =
    chatKind === "group"
      ? conversationId !== ""
        ? `c:${conversationId}`
        : ""
      : senderStaffId !== ""
        ? `u:${senderStaffId}`
        : "";
  const rawText = data.text;
  const raw =
    rawText !== null && typeof rawText === "object"
      ? (rawText as { content?: unknown }).content
      : undefined;
  const text =
    data.msgtype === "text" && typeof raw === "string" && raw.trim() !== "" ? raw.trim() : null;
  return {
    chatId,
    chatKind,
    messageId: typeof data.msgId === "string" ? data.msgId : "",
    text,
    ...(senderStaffId !== ""
      ? {
          senderId: senderStaffId,
          senderName: typeof data.senderNick === "string" ? data.senderNick : senderStaffId,
        }
      : {}),
  };
}

// —— OpenAPI 出站 ————————————————————————————————————————————————————————————

const CALL_TIMEOUT_MS = 15_000;
const TOKEN_REFRESH_MARGIN_SEC = 60;

/** 一次 OpenAPI 调用的失败信封（{errcode, errmsg} 或纯 HTTP 状态）。 */
interface DingtalkErrorBody {
  errcode?: number;
  errmsg?: string;
  message?: string;
}

/** 发出一条文本消息到一个会话目标；凭证换取由 token 缓存负责。 */
export interface DingtalkOpenApiClient {
  /** 凭证检查：换取一次 access token（平台没有更便宜的探针）。 */
  checkCredentials(): Promise<void>;
  sendText(target: DingtalkTarget, content: string): Promise<void>;
}

function fetchErrorText(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === "TimeoutError" || err.name === "AbortError") return "request timed out";
    const cause = (err as { cause?: unknown }).cause;
    if (cause instanceof Error && cause.message !== "") return cause.message;
    return err.message;
  }
  return String(err);
}

/**
 * 生产客户端：access token 短缓存 + 两个发送端点。`fetchImpl` 是测试注入点。
 */
export function createDingtalkOpenApiClient(
  creds: DingtalkCredentials,
  fetchImpl: typeof fetch = fetch,
): DingtalkOpenApiClient {
  let token = "";
  let expiresAtMs = 0;
  let inFlight: Promise<string> | null = null;

  const exchange = async (): Promise<string> => {
    let res: Response;
    try {
      res = await fetchImpl(`${DINGTALK_API_BASE}/v1.0/oauth2/accessToken`, {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": userAgent() },
        body: JSON.stringify({ appKey: creds.appKey, appSecret: creds.appSecret }),
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
    } catch (err) {
      throw new MessagingChannelError(
        `DingTalk token exchange failed: ${fetchErrorText(err)}`,
        true,
      );
    }
    const body = (await res.json().catch(() => null)) as
      ({ accessToken?: string; expireIn?: number | string } & DingtalkErrorBody) | null;
    const accessToken = typeof body?.accessToken === "string" ? body.accessToken : "";
    if (body === null || accessToken === "") {
      const detail = body?.errmsg ?? body?.message ?? `HTTP ${res.status}`;
      throw new MessagingChannelError(
        `DingTalk token exchange failed: ${detail}${body?.errcode !== undefined ? ` (errcode ${body.errcode})` : ""}`,
        httpStatusRecovers(res.status),
      );
    }
    const ttl = Number(body.expireIn);
    const seconds = Number.isFinite(ttl) && ttl > 0 ? Math.min(ttl, 7200) : 7200;
    token = accessToken;
    expiresAtMs = Date.now() + Math.max(seconds - TOKEN_REFRESH_MARGIN_SEC, 1) * 1000;
    return token;
  };

  const tokens = {
    get: async (): Promise<string> => {
      if (token !== "" && Date.now() < expiresAtMs) return token;
      inFlight ??= exchange().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
    invalidate: (): void => {
      expiresAtMs = 0;
    },
  };

  /**
   * One authenticated POST; a 401 drops the cached token and replays ONCE, so a secret
   * rotated in the console surfaces as an error instead of an endless retry loop.
   */
  const post = async (
    path: string,
    payload: Record<string, unknown>,
    what: string,
  ): Promise<void> => {
    await postOnce(path, payload, what, true);
  };

  const postOnce = async (
    path: string,
    payload: Record<string, unknown>,
    what: string,
    retry: boolean,
  ): Promise<void> => {
    const accessToken = await tokens.get();
    let res: Response;
    try {
      res = await fetchImpl(`${DINGTALK_API_BASE}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-acs-dingtalk-access-token": accessToken,
          "user-agent": userAgent(),
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
    } catch (err) {
      throw new MessagingChannelError(`${what} failed: ${fetchErrorText(err)}`, true);
    }
    const body = (await res.json().catch(() => null)) as DingtalkErrorBody | null;
    const refused =
      res.status < 200 || res.status >= 300 || (body?.errcode !== undefined && body.errcode !== 0);
    if (refused) {
      if (res.status === 401 && retry) {
        tokens.invalidate();
        return postOnce(path, payload, what, false);
      }
      const detail = body?.errmsg ?? body?.message ?? `HTTP ${res.status}`;
      throw new MessagingChannelError(
        `${what} failed: ${detail}${body?.errcode !== undefined ? ` (errcode ${body.errcode})` : ""}`,
        httpStatusRecovers(res.status),
      );
    }
  };

  return {
    async checkCredentials(): Promise<void> {
      await tokens.get();
    },
    async sendText(target, content): Promise<void> {
      const msgParam = JSON.stringify({ content });
      const msgKey = "sampleText";
      const robotCode = creds.appKey;
      if (target.kind === "group") {
        await post(
          "/v1.0/robot/groupMessages/send",
          { robotCode, openConversationId: target.conversationId, msgKey, msgParam },
          "Group message send",
        );
        return;
      }
      await post(
        "/v1.0/robot/oToMessages/batchSend",
        { robotCode, userIds: [target.userId], msgKey, msgParam },
        "Message send",
      );
    },
  };
}

export interface DingtalkConnectorOpts {
  /** Test hook: the sockets the Stream sessions run on (default: undici's WebSocket). */
  createSocket?: (url: string) => DingtalkSocket;
  /** Test hook: connection-ticket registration (default: the official endpoint). */
  register?: DingtalkTransportOpts["register"];
  /** Test hook: the OpenAPI fetch (default: global fetch). */
  fetchImpl?: typeof fetch;
  /** Test hook: reconnect backoff (default: exponential, 1s → 60s). */
  retryMs?: (failures: number) => number;
  /** Test hook: handshake deadline. */
  handshakeTimeoutMs?: number;
  /** Test hook: silence deadline. */
  silenceTimeoutMs?: number;
}

export class DingtalkConnector implements MessagingChannelConnector {
  readonly channel = "dingtalk" as const;

  private readonly sessions = new Map<string, DingtalkStreamSession>();

  constructor(private readonly opts: DingtalkConnectorOpts = {}) {}

  async createClient(config: Record<string, unknown>): Promise<MessagingClient> {
    const creds = dingtalkConfigOf(config);
    const client =
      this.opts.fetchImpl !== undefined
        ? createDingtalkOpenApiClient(creds, this.opts.fetchImpl)
        : createDingtalkOpenApiClient(creds);
    const send = (text: string, chatId: string): Promise<void> =>
      client.sendText(parseDingtalkChatId(chatId), text);
    return {
      // access token 交换就是凭证探针：密钥对有效即通过，没有更便宜的调用。
      checkCredentials: (): Promise<null> => client.checkCredentials().then(() => null),
      sendText: (chatId, text, opts) => send(this.rendered(text, opts), chatId),
      replyText: (ref, text, opts) => {
        const { chatId } = parseDingtalkReplyRef(ref);
        return send(this.rendered(text, opts), chatId);
      },
      sendImage: () => Promise.reject(unsupported("an image")),
      sendFile: () => Promise.reject(unsupported("a file")),
    };
  }

  async connect(
    config: Record<string, unknown>,
    handlers: MessagingConnectorHandlers,
  ): Promise<MessagingConnection> {
    const creds = dingtalkConfigOf(config);
    // 同一应用重连（保存凭证重启连接器）不能留两条会话读一个事件流。
    this.forget(creds.appKey);
    const session = new DingtalkStreamSession(
      creds,
      {
        onMessage: (data) => {
          void handlers.onMessage(dingtalkInboundMessageOf(data));
        },
        ...(handlers.onReady ? { onReady: handlers.onReady } : {}),
        ...(handlers.onError ? { onError: handlers.onError } : {}),
      },
      {
        ...(this.opts.createSocket !== undefined ? { createSocket: this.opts.createSocket } : {}),
        ...(this.opts.register !== undefined ? { register: this.opts.register } : {}),
        ...(this.opts.retryMs !== undefined ? { retryMs: this.opts.retryMs } : {}),
        ...(this.opts.handshakeTimeoutMs !== undefined
          ? { handshakeTimeoutMs: this.opts.handshakeTimeoutMs }
          : {}),
        ...(this.opts.silenceTimeoutMs !== undefined
          ? { silenceTimeoutMs: this.opts.silenceTimeoutMs }
          : {}),
      },
    );
    session.start();
    this.sessions.set(creds.appKey, session);
    return {
      close: () => {
        this.forget(creds.appKey);
      },
    };
  }

  private forget(appKey: string): void {
    const session = this.sessions.get(appKey);
    if (session === undefined) return;
    this.sessions.delete(appKey);
    session.close();
  }

  /** Applies the binding's Markdown preference: rendered as plain text, or sent as written. */
  private rendered(text: string, opts: MessagingSendOptions | undefined): string {
    return opts?.markdown === true ? markdownTextOf(parseMarkdown(text)) : text;
  }
}

function unsupported(what: string): MessagingUnsupportedError {
  return new MessagingUnsupportedError(`DingTalk cannot send ${what} yet.`);
}

/** The dingtalk connector, contributed to messaging.connectors like any third-party one would be. */
@Component({
  contributes: {
    "MessagingModule.connectors": [
      {
        id: "messaging-dingtalk.connector",
        channel: "dingtalk",
      },
    ],
  },
})
export class DingtalkMessaging {
  @Bind("messaging-dingtalk.connector") connector!: MessagingChannelConnector;
  setup() {
    this.connector = new DingtalkConnector();
  }
}
