/**
 * The DingTalk connector over fakes — config narrowing, chat/reply-ref encoding, inbound
 * normalization, the OpenAPI client's request shapes (injected fetch), and the connector's
 * own connect/normalize/close path.
 *
 * The transport (registration + WebSocket loop) has its own suite; here the connector sees a
 * fake socket for `connect` and a fake fetch for sends, so no network is touched.
 */
import { describe, expect, it } from "vitest";
import type { DingtalkSocket } from "../src/dingtalk-stream.js";
import {
  DingtalkConnector,
  dingtalkConfigOf,
  dingtalkInboundMessageOf,
  dingtalkReplyRefOf,
  parseDingtalkChatId,
  parseDingtalkReplyRef,
  createDingtalkOpenApiClient,
} from "../src/dingtalk-connector.js";
import { DINGTALK_API_BASE, DINGTALK_BOT_TOPIC } from "../src/dingtalk-stream.js";
import { MessagingChannelError } from "../src/connector.js";
import { waitFor } from "./helpers.js";

const CONFIG = { appKey: "dingapp-001", appSecret: "ding-secret-ABCD-1234" };

// ---------------------------------------------------------------------------
// Fake socket + a fake OpenAPI transport.
// ---------------------------------------------------------------------------

class FakeDingtalkSocket {
  readyState = 1;
  readonly sent: string[] = [];
  closes = 0;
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

  deliver(frame: Record<string, unknown>): void {
    this.emit("message", { data: JSON.stringify(frame) });
  }

  open(): void {
    this.emit("open", {});
  }

  close(): void {
    this.closes += 1;
    this.readyState = 3;
    this.emit("close", { code: 1000 });
  }

  private emit(type: string, evt: { data?: unknown; code?: number }): void {
    for (const fn of this.listeners.get(type) ?? []) (fn as (e: unknown) => void)(evt);
  }
}

/** One recorded HTTP call. */
interface Call {
  url: string;
  init?: RequestInit;
}

function fetchOf(
  handler: (url: string, init?: RequestInit) => { status?: number; body: unknown },
): { fetchImpl: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const text = String(url);
    calls.push({ url: text, init });
    const out = handler(text, init);
    return new Response(typeof out.body === "string" ? out.body : JSON.stringify(out.body), {
      status: out.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

const okToken = { accessToken: "tk-live", expireIn: 7200 };

// ---------------------------------------------------------------------------

describe("Dingtalk config and ids", () => {
  it("narrows a stored config and rejects a malformed one", () => {
    expect(dingtalkConfigOf(CONFIG)).toEqual(CONFIG);
    expect(() => dingtalkConfigOf({ appKey: "", appSecret: "x" })).toThrow(/malformed/);
    expect(() => dingtalkConfigOf({ appKey: "k" })).toThrow(/malformed/);
  });

  it("round-trips a reply ref and refuses one it did not mint", () => {
    const ref = dingtalkReplyRefOf("c:cid==", "m:1");
    expect(parseDingtalkReplyRef(ref)).toEqual({ chatId: "c:cid==", msgId: "m:1" });
    expect(() => parseDingtalkReplyRef("nonsense")).toThrow(/malformed/);
    expect(() => parseDingtalkReplyRef(JSON.stringify(["a"]))).toThrow(/malformed/);
    // A colon in either half must survive: the pair is JSON, not a delimiter split.
    expect(parseDingtalkReplyRef(dingtalkReplyRefOf("c:a:b", "m:c:d"))).toEqual({
      chatId: "c:a:b",
      msgId: "m:c:d",
    });
  });

  it("encodes group and direct chat ids with their type prefix", () => {
    expect(parseDingtalkChatId("c:cidabc")).toEqual({ kind: "group", conversationId: "cidabc" });
    expect(parseDingtalkChatId("u:staff1")).toEqual({ kind: "user", userId: "staff1" });
    expect(() => parseDingtalkChatId("c:")).toThrow(/malformed/);
    expect(() => parseDingtalkChatId("bare")).toThrow(/malformed/);
  });
});

describe("dingtalkInboundMessageOf", () => {
  it("maps a group callback to a prefixed group chat id", () => {
    expect(
      dingtalkInboundMessageOf({
        msgId: "m1",
        conversationType: "2",
        conversationId: "cidG1",
        senderStaffId: "u1",
        senderNick: "张三",
        robotCode: "dingrobot",
        msgtype: "text",
        text: { content: "在吗" },
      }),
    ).toMatchObject({
      chatId: "c:cidG1",
      chatKind: "group",
      messageId: "m1",
      text: "在吗",
      senderId: "u1",
      senderName: "张三",
    });
  });

  it("maps a single-chat callback to a prefixed user chat id and never guesses one", () => {
    expect(
      dingtalkInboundMessageOf({
        msgId: "m2",
        conversationType: "1",
        senderStaffId: "u9",
        msgtype: "text",
        text: { content: "hi" },
      }),
    ).toMatchObject({ chatId: "u:u9", chatKind: "direct", messageId: "m2", text: "hi" });
    // A group callback with no conversationId stays unaddressable rather than replying to
    // the sender personally.
    expect(
      dingtalkInboundMessageOf({
        msgId: "m3",
        conversationType: "2",
        senderStaffId: "u2",
        msgtype: "text",
        text: { content: "x" },
      }).chatId,
    ).toBe("");
    // No sender id at all: same rule on a direct chat.
    expect(
      dingtalkInboundMessageOf({
        msgId: "m4",
        conversationType: "1",
        msgtype: "text",
        text: { content: "x" },
      }).chatId,
    ).toBe("");
  });

  it("normalizes a non-text message to no text, and drops blank content", () => {
    expect(
      dingtalkInboundMessageOf({
        msgId: "m5",
        conversationType: "1",
        senderStaffId: "u3",
        msgtype: "picture",
        text: { content: "" },
      }).text,
    ).toBeNull();
    expect(
      dingtalkInboundMessageOf({
        msgId: "m6",
        conversationType: "1",
        senderStaffId: "u3",
        msgtype: "text",
        text: { content: "   " },
      }).text,
    ).toBeNull();
  });
});

describe("the DingTalk OpenAPI client", () => {
  it("checks credentials by exchanging an access token", async () => {
    const { fetchImpl, calls } = fetchOf(() => ({ body: okToken }));
    const client = createDingtalkOpenApiClient(CONFIG, fetchImpl);
    await client.checkCredentials();
    expect(calls[0]!.url).toBe(`${DINGTALK_API_BASE}/v1.0/oauth2/accessToken`);
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({
      appKey: CONFIG.appKey,
      appSecret: CONFIG.appSecret,
    });
  });

  it("sends a group message to groupMessages/send with the cached token", async () => {
    const { fetchImpl, calls } = fetchOf((url) =>
      url.includes("/oauth2/") ? { body: okToken } : { body: {} },
    );
    const client = createDingtalkOpenApiClient(CONFIG, fetchImpl);
    await client.sendText({ kind: "group", conversationId: "cidG1" }, "你好");
    const send = calls[1]!;
    expect(send.url).toBe(`${DINGTALK_API_BASE}/v1.0/robot/groupMessages/send`);
    expect(send.init?.headers).toMatchObject({ "x-acs-dingtalk-access-token": "tk-live" });
    expect(JSON.parse(String(send.init?.body))).toEqual({
      robotCode: CONFIG.appKey,
      openConversationId: "cidG1",
      msgKey: "sampleText",
      msgParam: JSON.stringify({ content: "你好" }),
    });
  });

  it("sends a single-chat message to oToMessages/batchSend", async () => {
    const { fetchImpl, calls } = fetchOf((url) =>
      url.includes("/oauth2/") ? { body: okToken } : { body: {} },
    );
    const client = createDingtalkOpenApiClient(CONFIG, fetchImpl);
    await client.sendText({ kind: "user", userId: "u9" }, "hi");
    const send = calls[1]!;
    expect(send.url).toBe(`${DINGTALK_API_BASE}/v1.0/robot/oToMessages/batchSend`);
    expect(JSON.parse(String(send.init?.body))).toEqual({
      robotCode: CONFIG.appKey,
      userIds: ["u9"],
      msgKey: "sampleText",
      msgParam: JSON.stringify({ content: "hi" }),
    });
  });

  it("reports a refused send with the platform's reason", async () => {
    const { fetchImpl } = fetchOf((url) =>
      url.includes("oauth2")
        ? { body: okToken }
        : { status: 400, body: { errcode: 60020, errmsg: "no permission" } },
    );
    const client = createDingtalkOpenApiClient(CONFIG, fetchImpl);
    const err = await client.sendText({ kind: "user", userId: "u1" }, "x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MessagingChannelError);
    expect(String(err)).toContain("no permission");
  });
});

describe("DingtalkConnector over a fake socket", () => {
  function harness() {
    const sockets: FakeDingtalkSocket[] = [];
    const inbound: unknown[] = [];
    let readies = 0;
    const errors: unknown[] = [];
    const connector = new DingtalkConnector({
      // The connector's session must not reach for the real registration endpoint: the
      // test drives the socket it hands back.
      register: async () => {
        const ticket = { endpoint: "stream.dingtalk.com", ticket: `tkt-${sockets.length + 1}` };
        return ticket;
      },
      retryMs: () => 5,
      handshakeTimeoutMs: 10_000,
      silenceTimeoutMs: 10_000,
      createSocket: (url): DingtalkSocket => {
        const socket = new FakeDingtalkSocket(url);
        sockets.push(socket);
        queueMicrotask(() => socket.open());
        return socket;
      },
    });
    return {
      sockets,
      inbound,
      errors,
      connector,
      get readies() {
        return readies;
      },
      onReady: () => {
        readies += 1;
      },
    };
  }

  it("connects, normalizes a dispatched callback into the bridge's message, and closes cleanly", async () => {
    const h = harness();
    const conn = await h.connector.connect(CONFIG, {
      onMessage: (msg) => void h.inbound.push(msg),
      onReady: () => h.onReady(),
      onError: (err) => h.errors.push(err),
    });
    await waitFor(() => h.readies === 1);
    const socket = h.sockets[0]!;
    socket.deliver({
      type: "CALLBACK",
      headers: { topic: DINGTALK_BOT_TOPIC, messageId: "cb1" },
      data: JSON.stringify({
        msgId: "m1",
        conversationType: "1",
        senderStaffId: "u9",
        senderNick: "李四",
        msgtype: "text",
        text: { content: "查一下库存" },
      }),
    });
    await waitFor(() => h.inbound.length === 1);
    expect(h.inbound[0]).toMatchObject({ chatId: "u:u9", text: "查一下库存", messageId: "m1" });
    conn.close();
    expect(socket.closes).toBe(1);
  });

  it("renders Markdown to plain text when the bridge asks, and sends it through the OpenAPI", async () => {
    const { fetchImpl, calls } = fetchOf(() => ({ body: okToken }));
    const connector = new DingtalkConnector({ fetchImpl });
    const client = await connector.createClient(CONFIG);
    await client.replyText(dingtalkReplyRefOf("c:cidG1", "m1"), "**库存**\n\n- 甲\n- 乙", {
      markdown: true,
    });
    const send = calls[calls.length - 1]!;
    expect(send.url).toBe(`${DINGTALK_API_BASE}/v1.0/robot/groupMessages/send`);
    const body = JSON.parse(String(send.init?.body)) as { msgParam: string };
    expect(JSON.parse(body.msgParam)).toEqual({ content: "库存\n- 甲\n- 乙" });
  });

  it("keeps the source text when the binding turns rendering off", async () => {
    const { fetchImpl, calls } = fetchOf(() => ({ body: okToken }));
    const connector = new DingtalkConnector({ fetchImpl });
    const client = await connector.createClient(CONFIG);
    await client.sendText("u:u9", "**原样**", { markdown: false });
    const body = JSON.parse(String(calls[calls.length - 1]!.init?.body)) as { msgParam: string };
    expect(JSON.parse(body.msgParam)).toEqual({ content: "**原样**" });
  });

  it("refuses an image or file send as unsupported", async () => {
    const { fetchImpl } = fetchOf(() => ({ body: okToken }));
    const connector = new DingtalkConnector({ fetchImpl });
    const client = await connector.createClient(CONFIG);
    const file = { fileName: "chart.png", data: Buffer.from("pixels") };
    await expect(client.sendImage("u:u9", file)).rejects.toThrow(/cannot send/i);
    await expect(client.sendFile("u:u9", file)).rejects.toThrow(/cannot send/i);
  });
});
