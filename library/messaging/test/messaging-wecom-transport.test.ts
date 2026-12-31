/**
 * The WeCom (企业微信) long-connection gateway — the half of the channel that talks to
 * Tencent's `openws` WebSocket, under the connector messaging-wecom.test.ts will drive.
 *
 * - The session subscribes with the bot credentials and reports the handshake; an inbound
 *   `aibot_msg_callback` / `aibot_event_callback` frame is handed to the handlers whole (the
 *   @-prefix strip and the `chattype` mapping are the CONNECTOR's normalization, not the
 *   transport's — see stripMention below).
 * - A call is paired with its own response by `headers.req_id`: `errcode 0` resolves it, a
 *   refusal rejects it as unrecoverable (so a bad secret is reported once, never retried),
 *   and an unmatched failed response is still news. A socket that never answers the
 *   subscription, or stops answering heartbeats, is dropped and retried.
 * - Close codes carry their verdict: a routine drop resubscribes, a 4xxx refusal stops for
 *   good. `wecomCloseRecovers` is asserted at the socket rather than on a hand-built error,
 *   so the reconnect decision behind the dashboard's "needs a human" count is the one tested.
 *
 * Nothing here opens a socket: the gateway runs on a fake socket passed through
 * `WecomTransportOpts.createSocket` — hooks rather than module mocks (vitest.config.ts shares
 * one module registry across files, so `vi.mock` is not available to this suite).
 */
import { describe, expect, it } from "vitest";
import type { WecomCredentials, WecomMsgCallbackBody, WecomSocket } from "../src/wecom-gateway.js";
import {
  WECOM_DEFAULT_WS_URL,
  WecomGatewaySession,
  encodePing,
  encodeRespond,
  encodeSendText,
  encodeSubscribe,
  parseWecomFrame,
  stripMention,
  wecomCloseRecovers,
} from "../src/wecom-gateway.js";
import { MessagingChannelError, MessagingConnectionClosedError } from "../src/connector.js";
import { waitFor } from "./helpers.js";

const CREDS: WecomCredentials = { botId: "wb_bot_001", secret: "wecom-secret-ABCD-1234" };

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// A fake socket: every frame in and out is the test's, and no I/O happens.
// ---------------------------------------------------------------------------

interface SentFrame {
  cmd?: string;
  headers?: { req_id?: string };
  body?: Record<string, unknown>;
}

class FakeWecomSocket {
  /** WebSocket.OPEN; the session only ever writes into a socket in this state. */
  readyState = 1;
  readonly sent: string[] = [];
  closes = 0;
  /** Answer every call frame as a healthy gateway does; a test turns this off to go quiet. */
  autoAck = true;
  private readonly listeners = new Map<string, ((evt: never) => void)[]>();

  constructor(readonly url: string) {}

  // The seam's own three signatures, so the fake is assignable to WecomSocket rather than
  // cast into it: a fake whose listener shape has drifted should not compile.
  addEventListener(type: "message", fn: (evt: { data: unknown }) => void): void;
  addEventListener(type: "error", fn: () => void): void;
  addEventListener(type: "close", fn: (evt: { code: number }) => void): void;
  addEventListener(type: string, fn: (evt: never) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  send(data: string): void {
    this.sent.push(data);
    if (!this.autoAck) return;
    const frame = JSON.parse(data) as SentFrame;
    const reqId = frame.headers?.req_id ?? "";
    // `ping` is answered by a pong (headers only); every other call gets a success response.
    this.deliver(
      frame.cmd === "ping"
        ? { headers: { req_id: reqId } }
        : { headers: { req_id: reqId }, errcode: 0, errmsg: "ok" },
    );
  }

  /** Pushes one frame in, as a dispatch would. */
  deliver(frame: Record<string, unknown>): void {
    this.emit("message", { data: JSON.stringify(frame) });
  }

  /** The far end closed with this code. */
  drop(code: number): void {
    this.readyState = 3;
    this.emit("close", { code });
  }

  close(): void {
    this.closes += 1;
    this.readyState = 3;
    // A real socket answers close() with a close event; without it the session's own
    // close-listener would never run and its reconnect logic could not be driven.
    this.emit("close", { code: 1000 });
  }

  /** The parsed frames of one command, in order. */
  frames(cmd: string): SentFrame[] {
    return this.sent
      .map((text) => JSON.parse(text) as SentFrame)
      .filter((frame) => frame.cmd === cmd);
  }

  private emit(type: string, evt: { data?: unknown; code?: number }): void {
    for (const fn of this.listeners.get(type) ?? []) (fn as (e: unknown) => void)(evt);
  }
}

/** A gateway under test: the session, the sockets it opened, and what it reported. */
interface Harness {
  sockets: FakeWecomSocket[];
  messages: WecomMsgCallbackBody[];
  events: Array<{ event: string; body: Record<string, unknown> }>;
  errors: unknown[];
  readies: number;
  session: WecomGatewaySession;
  close(): void;
}

function harnessOf(
  opts: {
    autoAck?: boolean;
    retryMs?: number;
    heartbeatMs?: number;
    handshakeTimeoutMs?: number;
    callTimeoutMs?: number;
  } = {},
): Harness {
  const sockets: FakeWecomSocket[] = [];
  const messages: WecomMsgCallbackBody[] = [];
  const events: Array<{ event: string; body: Record<string, unknown> }> = [];
  const errors: unknown[] = [];
  const state = { readies: 0 };
  const session = new WecomGatewaySession(
    CREDS,
    {
      onMessage: (body) => {
        messages.push(body);
      },
      onEvent: (event, body) => {
        events.push({ event, body });
      },
      onReady: () => {
        state.readies += 1;
      },
      onError: (err) => {
        errors.push(err);
      },
    },
    {
      retryMs: () => opts.retryMs ?? 5,
      heartbeatMs: opts.heartbeatMs ?? 10_000,
      handshakeTimeoutMs: opts.handshakeTimeoutMs ?? 10_000,
      callTimeoutMs: opts.callTimeoutMs ?? 10_000,
      createSocket: (url): WecomSocket => {
        const socket = new FakeWecomSocket(url);
        socket.autoAck = opts.autoAck ?? true;
        sockets.push(socket);
        return socket;
      },
    },
  );
  return {
    sockets,
    messages,
    events,
    errors,
    get readies() {
      return state.readies;
    },
    session,
    close: () => session.close(),
  };
}

// ---------------------------------------------------------------------------

describe("the WeCom frame codec", () => {
  it("reads a message callback body and an event callback whole", () => {
    expect(
      parseWecomFrame(
        JSON.stringify({
          cmd: "aibot_msg_callback",
          headers: { req_id: "r1" },
          body: { msgid: "m1", chatid: "c1", chattype: "group", text: { content: "@bot hi" } },
        }),
      ),
    ).toEqual({
      kind: "message",
      body: { msgid: "m1", chatid: "c1", chattype: "group", text: { content: "@bot hi" } },
    });
    expect(
      parseWecomFrame(
        JSON.stringify({ cmd: "aibot_event_callback", body: { event: "enter_chat" } }),
      ),
    ).toEqual({ kind: "event", event: "enter_chat", body: { event: "enter_chat" } });
  });

  it("tells a pong from a refused response by the header alone, and names the rest unknown", () => {
    expect(parseWecomFrame(JSON.stringify({ headers: { req_id: "p1" } }))).toEqual({
      kind: "pong",
      reqId: "p1",
    });
    expect(
      parseWecomFrame(
        JSON.stringify({ headers: { req_id: "r1" }, errcode: 40001, errmsg: "bad secret" }),
      ),
    ).toEqual({ kind: "response", reqId: "r1", errcode: 40001, errmsg: "bad secret" });
    expect(parseWecomFrame("not json")).toEqual({ kind: "unknown" });
    expect(parseWecomFrame(JSON.stringify({ cmd: "something_new" }))).toEqual({
      kind: "unknown",
      cmd: "something_new",
    });
  });

  it("strips the @-mention prefix the platform packs into group text", () => {
    expect(stripMention("@小帮手 帮我查一下")).toBe("帮我查一下");
    expect(stripMention("@小帮手\t第二行")).toBe("第二行");
    expect(stripMention("没有 @ 前缀")).toBe("没有 @ 前缀");
    // A mention with nothing after it is an empty message, not the token itself.
    expect(stripMention("@小帮手")).toBe("");
  });

  it("encodes the subscribe, ping and outbound frames with the ids the responses come back on", () => {
    const sub = encodeSubscribe(CREDS, "req-sub");
    expect(JSON.parse(sub.text)).toEqual({
      cmd: "aibot_subscribe",
      headers: { req_id: "req-sub" },
      body: { bot_id: CREDS.botId, secret: CREDS.secret },
    });
    expect(JSON.parse(encodePing("req-ping").text)).toEqual({
      cmd: "ping",
      headers: { req_id: "req-ping" },
    });
    expect(
      JSON.parse(
        encodeRespond({ chatId: "c1", msgid: "m1", content: "part", finish: false }, "req-r1").text,
      ),
    ).toEqual({
      cmd: "aibot_respond_msg",
      headers: { req_id: "req-r1" },
      body: {
        chatid: "c1",
        msgid: "m1",
        msgtype: "text",
        text: { content: "part" },
        finish: false,
      },
    });
    expect(JSON.parse(encodeSendText("c1", "hello", "req-s1").text)).toEqual({
      cmd: "aibot_send_msg",
      headers: { req_id: "req-s1" },
      body: { chatid: "c1", msgtype: "text", text: { content: "hello" } },
    });
  });

  it("calls only a platform-side drop recovering, and a 4xxx refusal final", () => {
    expect(wecomCloseRecovers(1006)).toBe(true); // abnormal closure: the network's fault
    expect(wecomCloseRecovers(1001)).toBe(true); // going away: a restart
    expect(wecomCloseRecovers(1000)).toBe(true); // routine close
    expect(wecomCloseRecovers(1011)).toBe(true); // server error
    expect(wecomCloseRecovers(4000)).toBe(false); // the reserved, credential-flavoured range
    expect(wecomCloseRecovers(4999)).toBe(false);
  });
});

describe("the WeCom gateway session", () => {
  it("subscribes with the bot credentials and reports the handshake", async () => {
    const h = harnessOf();
    try {
      h.session.start();
      await waitFor(() => h.readies === 1);
      const socket = h.sockets[0]!;
      expect(socket.url).toBe(WECOM_DEFAULT_WS_URL);
      expect(socket.frames("aibot_subscribe")[0]).toMatchObject({
        headers: { req_id: expect.any(String) },
        body: { bot_id: CREDS.botId, secret: CREDS.secret },
      });
      expect(h.session.ready).toBe(true);
      expect(h.errors).toHaveLength(0);
    } finally {
      h.close();
    }
  });

  it("hands inbound callbacks to the handlers whole, and opens nothing it cannot use", async () => {
    const h = harnessOf();
    try {
      h.session.start();
      await waitFor(() => h.readies === 1);
      const body: WecomMsgCallbackBody = {
        msgid: "m1",
        chatid: "c1",
        chattype: "group",
        from: { userid: "u1", name: "Zhang" },
        msgtype: "text",
        text: { content: "@小帮手 在吗" },
      };
      h.sockets[0]!.deliver({ cmd: "aibot_msg_callback", headers: { req_id: "x" }, body });
      expect(h.messages).toEqual([body]); // raw: the @ strip and chattype map belong to the connector
      h.sockets[0]!.deliver({
        cmd: "aibot_event_callback",
        body: { event: "enter_chat", chatid: "c1" },
      });
      expect(h.events).toEqual([
        { event: "enter_chat", body: { event: "enter_chat", chatid: "c1" } },
      ]);
      h.sockets[0]!.deliver({ cmd: "something_new" });
      expect(h.errors).toHaveLength(0);
    } finally {
      h.close();
    }
  });

  it("rejects a refused subscription once and never retries a credential the platform turned down", async () => {
    const h = harnessOf({ autoAck: false });
    try {
      h.session.start();
      await waitFor(() => h.sockets.length === 1);
      const reqId = (JSON.parse(h.sockets[0]!.sent[0]!) as SentFrame).headers!.req_id!;
      h.sockets[0]!.deliver({
        headers: { req_id: reqId },
        errcode: 40001,
        errmsg: "invalid secret",
      });
      await waitFor(() => h.errors.length === 1);
      await settle(40); // several backoff rounds at 5ms, had it retried
      expect(h.sockets).toHaveLength(1);
      expect(h.readies).toBe(0);
      const err = h.errors[0] as MessagingChannelError;
      expect(err).toBeInstanceOf(MessagingChannelError);
      expect(err.recovers).toBe(false);
      expect(String(err)).toContain("40001");
    } finally {
      h.close();
    }
  });

  it("reports a failed response nobody was waiting for", async () => {
    const h = harnessOf();
    try {
      h.session.start();
      await waitFor(() => h.readies === 1);
      h.sockets[0]!.deliver({ headers: { req_id: "orphan" }, errcode: 50000, errmsg: "boom" });
      await waitFor(() => h.errors.length === 1);
      expect(String(h.errors[0])).toContain("50000");
    } finally {
      h.close();
    }
  });

  it("resubscribes after a recoverable drop and reports the second handshake", async () => {
    const h = harnessOf();
    try {
      h.session.start();
      await waitFor(() => h.readies === 1);
      h.sockets[0]!.drop(1006);
      await waitFor(() => h.sockets.length === 2);
      // The second socket's first frame is the subscription again — the handshake is not
      // assumed to survive a reconnect.
      const first = JSON.parse(h.sockets[1]!.sent[0]!) as SentFrame;
      expect(first.cmd).toBe("aibot_subscribe");
      expect(first.body).toMatchObject({ bot_id: CREDS.botId, secret: CREDS.secret });
      await waitFor(() => h.readies === 2);
      // A routine drop is retried, not reported: there is nothing a person has to do.
      expect(h.errors).toHaveLength(0);
    } finally {
      h.close();
    }
  });

  it("stops for good on a fatal close code rather than retrying forever", async () => {
    const h = harnessOf();
    try {
      h.session.start();
      await waitFor(() => h.readies === 1);
      h.sockets[0]!.drop(4001);
      await waitFor(() => h.errors.length === 1);
      await settle(40);
      expect(h.sockets).toHaveLength(1);
      const err = h.errors[0] as MessagingConnectionClosedError;
      expect(err).toBeInstanceOf(MessagingConnectionClosedError);
      expect(err.closeCode).toBe(4001);
      expect(err.recovers).toBe(false);
    } finally {
      h.close();
    }
  });

  it("drops a socket that opened and then never answered the subscription", async () => {
    const h = harnessOf({ autoAck: false, handshakeTimeoutMs: 20 });
    try {
      h.session.start();
      await waitFor(() => h.sockets.length === 2);
      expect(h.sockets[0]!.closes).toBe(1);
      expect(h.readies).toBe(0);
    } finally {
      h.close();
    }
  });

  it("retries a subscription whose response never came back", async () => {
    const h = harnessOf({ autoAck: false, callTimeoutMs: 20 });
    try {
      h.session.start();
      await waitFor(() => h.sockets.length === 2);
    } finally {
      h.close();
    }
  });

  it("drops a socket that stops answering heartbeats", async () => {
    const h = harnessOf({ heartbeatMs: 20 });
    try {
      h.session.start();
      await waitFor(() => h.readies === 1);
      h.sockets[0]!.autoAck = false; // the gateway keeps pinging; nothing comes back
      await waitFor(() => h.sockets[0]!.closes >= 1);
      // Two intervals of silence, then the socket goes and the session reconnects.
      await waitFor(() => h.sockets.length === 2);
    } finally {
      h.close();
    }
  });

  it("close() ends the session: the socket is closed, nothing more is opened, nothing is reported", async () => {
    const h = harnessOf({ autoAck: false });
    try {
      h.session.start();
      await waitFor(() => h.sockets.length === 1);
      h.close();
      expect(h.sockets[0]!.closes).toBe(1);
      await settle(40);
      expect(h.sockets).toHaveLength(1);
      expect(h.errors).toHaveLength(0);
      expect(h.readies).toBe(0);
    } finally {
      h.close();
    }
  });
});
