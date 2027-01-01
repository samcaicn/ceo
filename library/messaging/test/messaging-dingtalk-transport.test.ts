/**
 * The DingTalk (钉钉) Stream transport — the half of the channel that talks to the platform:
 * connection-ticket registration over HTTP and the WebSocket session loop under the connector
 * messaging-dingtalk.test.ts drives.
 *
 * - `openDingtalkConnection` registers with clientId/clientSecret and the robot-callback
 *   subscription, and its request body is asserted through an injected fetch (no network).
 * - A push frame is ACKed before it is dispatched: a CALLBACK answers `{response:{}}`, an
 *   EVENT `{status:"SUCCESS"}`, a ping echoes the opaque verbatim, a disconnect gets no
 *   response at all (the platform drops the TCP after 10s and a fresh ticket is required).
 * - The session registers again on every reconnect — a ticket is one-shot and expires in
 *   90s — and reports a registration refusal once instead of retrying a credential the
 *   platform turned down. A socket that goes silent (a half-open pipe, no close event) is
 *   dropped by the watchdog and retried.
 *
 * Nothing here opens a socket: the session runs on a fake passed through
 * `DingtalkTransportOpts.createSocket` / `register` — hooks rather than module mocks
 * (vitest.config.ts shares one module registry across files, so `vi.mock` is unavailable).
 */
import { describe, expect, it } from "vitest";
import type { DingtalkCredentials, DingtalkSocket } from "../src/dingtalk-stream.js";
import {
  DINGTALK_API_BASE,
  DINGTALK_BOT_TOPIC,
  DingtalkStreamSession,
  dingtalkStreamUrl,
  encodeDingtalkAck,
  openDingtalkConnection,
  parseDingtalkPush,
} from "../src/dingtalk-stream.js";
import { MessagingChannelError } from "../src/connector.js";
import { waitFor } from "./helpers.js";

const CREDS: DingtalkCredentials = { appKey: "dingapp-001", appSecret: "ding-secret-ABCD-1234" };

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// A fake socket: every frame in and out is the test's, and no I/O happens.
// ---------------------------------------------------------------------------

class FakeDingtalkSocket {
  /** WebSocket.OPEN; the session only ever writes into a socket in this state. */
  readyState = 1;
  readonly sent: string[] = [];
  closes = 0;
  opened = false;
  private readonly listeners = new Map<string, ((evt: never) => void)[]>();

  constructor(readonly url: string) {}

  addEventListener(type: "open", fn: () => void): void;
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
  }

  /** The handshake completed, as a real socket does asynchronously. */
  open(): void {
    this.opened = true;
    this.emit("open", {});
  }

  /** Pushes one frame in, as the platform would. */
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

  /** The parsed ACK frames sent so far, in order. */
  acks(): Array<{ code?: number; headers?: { messageId?: string }; data?: string }> {
    return this.sent.map(
      (text) =>
        JSON.parse(text) as { code?: number; headers?: { messageId?: string }; data?: string },
    );
  }

  private emit(type: string, evt: { data?: unknown; code?: number }): void {
    for (const fn of this.listeners.get(type) ?? []) (fn as (e: unknown) => void)(evt);
  }
}

interface Harness {
  sockets: FakeDingtalkSocket[];
  tickets: Array<{ endpoint: string; ticket: string }>;
  registerCalls: number;
  messages: Array<Record<string, unknown>>;
  events: Array<Record<string, unknown>>;
  errors: unknown[];
  readies: number;
  session: DingtalkStreamSession;
  close(): void;
}

function harnessOf(
  opts: {
    retryMs?: number;
    handshakeTimeoutMs?: number;
    silenceTimeoutMs?: number;
    register?: () => Promise<{ endpoint: string; ticket: string }>;
  } = {},
): Harness {
  const sockets: FakeDingtalkSocket[] = [];
  const tickets: Array<{ endpoint: string; ticket: string }> = [];
  const messages: Array<Record<string, unknown>> = [];
  const events: Array<Record<string, unknown>> = [];
  const errors: unknown[] = [];
  const state = { readies: 0, registerCalls: 0 };
  const session = new DingtalkStreamSession(
    CREDS,
    {
      onMessage: (data) => {
        messages.push(data);
      },
      onEvent: (data) => {
        events.push(data);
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
      handshakeTimeoutMs: opts.handshakeTimeoutMs ?? 10_000,
      silenceTimeoutMs: opts.silenceTimeoutMs ?? 10_000,
      register:
        opts.register ??
        (async () => {
          state.registerCalls += 1;
          const ticket = { endpoint: "stream.dingtalk.com", ticket: `tkt-${state.registerCalls}` };
          tickets.push(ticket);
          return ticket;
        }),
      createSocket: (url): DingtalkSocket => {
        const socket = new FakeDingtalkSocket(url);
        sockets.push(socket);
        queueMicrotask(() => socket.open());
        return socket;
      },
    },
  );
  return {
    sockets,
    tickets,
    get registerCalls() {
      return state.registerCalls;
    },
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

describe("DingTalk connection registration", () => {
  it("posts the app pair and the robot-callback subscription, and returns the ticket", async () => {
    const seen: { current: { url?: string; init?: RequestInit } | null } = { current: null };
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      seen.current = { url: String(url), init };
      return new Response(JSON.stringify({ endpoint: "stream.dingtalk.com", ticket: "tkt-abc" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const ticket = await openDingtalkConnection(CREDS, 1000, fetchImpl);
    expect(seen.current?.url).toBe(`${DINGTALK_API_BASE}/v1.0/gateway/connections/open`);
    const body = JSON.parse(String(seen.current?.init?.body)) as {
      clientId: string;
      clientSecret: string;
      subscriptions: Array<{ type: string; topic: string }>;
    };
    expect(body).toEqual({
      clientId: CREDS.appKey,
      clientSecret: CREDS.appSecret,
      subscriptions: [
        { type: "EVENT", topic: "*" },
        { type: "CALLBACK", topic: DINGTALK_BOT_TOPIC },
      ],
      ua: expect.any(String),
    });
    expect(ticket).toEqual({ endpoint: "stream.dingtalk.com", ticket: "tkt-abc" });
  });

  it("reports a refused registration as unrecoverable", async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ errcode: 40001, errmsg: "invalid app" }), {
        status: 400,
      })) as unknown as typeof fetch;
    const err = await openDingtalkConnection(CREDS, 1000, fetchImpl).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MessagingChannelError);
    expect((err as MessagingChannelError).recovers).toBe(false);
  });

  it("builds the socket URL with a scheme when the endpoint is a bare host", () => {
    expect(dingtalkStreamUrl({ endpoint: "stream.dingtalk.com", ticket: "t/1 2" })).toBe(
      "wss://stream.dingtalk.com/connect?ticket=t%2F1%202",
    );
    expect(dingtalkStreamUrl({ endpoint: "wss://stream.dingtalk.com/", ticket: "x" })).toBe(
      "wss://stream.dingtalk.com/connect?ticket=x",
    );
  });
});

describe("the DingTalk push codec", () => {
  it("reads a callback, an event and a ping, and names the rest unknown", () => {
    expect(
      parseDingtalkPush(
        JSON.stringify({
          specVersion: "1.0",
          type: "CALLBACK",
          headers: { topic: DINGTALK_BOT_TOPIC, messageId: "mm1", contentType: "application/json" },
          data: JSON.stringify({ msgId: "m1", conversationType: "2" }),
        }),
      ),
    ).toEqual({
      kind: "callback",
      messageId: "mm1",
      data: { msgId: "m1", conversationType: "2" },
    });
    expect(
      parseDingtalkPush(
        JSON.stringify({
          type: "EVENT",
          headers: { topic: "*", messageId: "ev1" },
          data: JSON.stringify({ eventType: "user_add_org" }),
        }),
      ),
    ).toEqual({ kind: "event", messageId: "ev1", data: { eventType: "user_add_org" } });
    expect(
      parseDingtalkPush(
        JSON.stringify({
          type: "SYSTEM",
          headers: { topic: "ping", messageId: "pp1" },
          data: JSON.stringify({ opaque: "opaque-1" }),
        }),
      ),
    ).toEqual({ kind: "ping", messageId: "pp1", opaque: "opaque-1" });
    expect(parseDingtalkPush("not json")).toEqual({ kind: "unknown" });
    // No messageId: nothing to ACK with, so the frame is not actionable.
    expect(
      parseDingtalkPush(JSON.stringify({ type: "CALLBACK", headers: {}, data: "{}" })),
    ).toEqual({ kind: "unknown" });
  });

  it("encodes an ACK carrying the inbound messageId", () => {
    expect(JSON.parse(encodeDingtalkAck("mm9", { response: {} }))).toEqual({
      code: 200,
      message: "OK",
      headers: { messageId: "mm9", contentType: "application/json" },
      data: JSON.stringify({ response: {} }),
    });
  });
});

describe("the DingTalk stream session", () => {
  it("registers, connects with the ticket and reports the handshake", async () => {
    const h = harnessOf();
    try {
      h.session.start();
      await waitFor(() => h.readies === 1);
      expect(h.tickets[0]).toEqual({ endpoint: "stream.dingtalk.com", ticket: "tkt-1" });
      expect(h.sockets[0]!.url).toBe("wss://stream.dingtalk.com/connect?ticket=tkt-1");
      expect(h.session.ready).toBe(true);
      expect(h.errors).toHaveLength(0);
    } finally {
      h.close();
    }
  });

  it("ACKs a callback before dispatching it, and an event with SUCCESS", async () => {
    const h = harnessOf();
    try {
      h.session.start();
      await waitFor(() => h.readies === 1);
      const socket = h.sockets[0]!;
      socket.deliver({
        type: "CALLBACK",
        headers: { topic: DINGTALK_BOT_TOPIC, messageId: "cb1" },
        data: JSON.stringify({ msgId: "m1", text: { content: "hi" } }),
      });
      expect(h.messages).toEqual([{ msgId: "m1", text: { content: "hi" } }]);
      expect(socket.acks()[0]).toMatchObject({ code: 200, headers: { messageId: "cb1" } });
      expect(JSON.parse(socket.acks()[0]!.data!)).toEqual({ response: {} });
      socket.deliver({
        type: "EVENT",
        headers: { topic: "*", messageId: "ev1" },
        data: JSON.stringify({ eventType: "user_add_org" }),
      });
      expect(h.events).toEqual([{ eventType: "user_add_org" }]);
      expect(JSON.parse(socket.acks()[1]!.data!)).toEqual({
        status: "SUCCESS",
        message: "success",
      });
    } finally {
      h.close();
    }
  });

  it("echoes a ping's opaque back verbatim, and never answers a disconnect", async () => {
    const h = harnessOf();
    try {
      h.session.start();
      await waitFor(() => h.readies === 1);
      const socket = h.sockets[0]!;
      socket.deliver({
        type: "SYSTEM",
        headers: { topic: "ping", messageId: "pg1" },
        data: JSON.stringify({ opaque: "opaque-42" }),
      });
      expect(JSON.parse(socket.acks()[0]!.data!)).toEqual({ opaque: "opaque-42" });
      // disconnect: no ACK; the old socket is dropped and a fresh registration opens
      // a new one (the old ticket cannot be reused).
      socket.deliver({
        type: "SYSTEM",
        headers: { topic: "disconnect", contentType: "application/json" },
        data: JSON.stringify({ reason: "connection is expired" }),
      });
      await waitFor(() => h.sockets.length === 2);
      expect(socket.sent).toHaveLength(1); // the ping ACK only
      expect(h.registerCalls).toBe(2);
      expect(h.sockets[1]!.url).toBe("wss://stream.dingtalk.com/connect?ticket=tkt-2");
      await waitFor(() => h.readies === 2);
    } finally {
      h.close();
    }
  });

  it("reconnects and re-registers after a routine drop, reporting the outage once", async () => {
    const h = harnessOf();
    try {
      h.session.start();
      await waitFor(() => h.readies === 1);
      h.sockets[0]!.drop(1006);
      await waitFor(() => h.sockets.length === 2);
      await waitFor(() => h.readies === 2);
      expect(h.registerCalls).toBe(2);
      expect(h.errors).toHaveLength(1);
      expect(h.errors[0]).toBeInstanceOf(Error);
    } finally {
      h.close();
    }
  });

  it("reports a refused registration once, then recovers when the platform accepts again", async () => {
    let attempts = 0;
    const h = harnessOf({
      retryMs: 5,
      register: async () => {
        attempts += 1;
        if (attempts === 1) throw new MessagingChannelError("registration refused", false);
        return { endpoint: "stream.dingtalk.com", ticket: `tkt-${attempts}` };
      },
    });
    try {
      h.session.start();
      await waitFor(() => h.errors.length === 1);
      await waitFor(() => h.readies === 1);
      expect(h.errors).toHaveLength(1);
      // The retry registered a fresh ticket; the first attempt never produced one.
      expect(h.sockets[0]!.url).toBe("wss://stream.dingtalk.com/connect?ticket=tkt-2");
    } finally {
      h.close();
    }
  });

  it("drops a socket that goes silent without a close event", async () => {
    const h = harnessOf({ silenceTimeoutMs: 20 });
    try {
      h.session.start();
      await waitFor(() => h.readies === 1);
      await waitFor(() => h.sockets.length === 2);
      expect(h.sockets[0]!.closes).toBeGreaterThanOrEqual(1);
    } finally {
      h.close();
    }
  });

  it("close() ends the session: the socket is closed, nothing more is opened, nothing reported", async () => {
    const h = harnessOf();
    try {
      h.session.start();
      await waitFor(() => h.readies === 1);
      h.close();
      expect(h.sockets[0]!.closes).toBe(1);
      await settle(40);
      expect(h.sockets).toHaveLength(1);
      expect(h.errors).toHaveLength(0);
    } finally {
      h.close();
    }
  });
});
