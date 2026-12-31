/**
 * The WeCom connector (messaging-wecom): everything between the normalized wire and the
 * bridge's inbound/outbound model, driven over a fake socket.
 *
 * - Config shape: the stored document is BotID + Secret (+ optional gateway), and a malformed
 *   one is refused rather than half-read.
 * - Inbound normalization: a callback body becomes the bridge's message; a group text loses
 *   its `@bot` prefix, a non-text message keeps no text (the bridge answers with its notice),
 *   and every body carries an id so the bridge can dedupe redeliveries.
 * - Outbound: a reply names BOTH the chat and the inbound message (`chatId:msgid`), and is
 *   reduced to plain text when Markdown rendering is on. A send with no live connection uses
 *   a one-shot session — the price of a channel whose only mouth is a connection.
 * - Credentials: the subscription IS the check. A platform refusal rejects unrecoverably.
 */
import { describe, expect, it } from "vitest";
import type { WecomMsgCallbackBody, WecomSocket } from "../src/wecom-gateway.js";
import {
  markdownTextOf,
  parseWecomReplyRef,
  wecomConfigOf,
  wecomInboundMessageOf,
  wecomReplyRefOf,
  WecomConnector,
} from "../src/wecom-connector.js";
import { parseMarkdown } from "../src/markdown.js";
import { MessagingChannelError } from "../src/connector.js";
import { waitFor } from "./helpers.js";

const CREDS = { botId: "wb_bot_001", secret: "wecom-secret-ABCD-1234" };
const CONFIG = { botId: CREDS.botId, secret: CREDS.secret };

interface SentFrame {
  cmd?: string;
  headers?: { req_id?: string };
  body?: Record<string, unknown>;
}

/** The far end of the gateway's socket, scripted per test. */
class FakeWecomSocket {
  readyState = 1;
  readonly sent: string[] = [];
  closed = 0;
  /** What a subscription answers with instead of success; undefined means healthy. */
  subscribeError?: number;
  private readonly listeners = new Map<string, ((evt: never) => void)[]>();

  constructor(readonly url: string) {}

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
    const frame = JSON.parse(data) as SentFrame;
    const reqId = frame.headers?.req_id ?? "";
    if (frame.cmd === "ping") {
      this.deliver({ headers: { req_id: reqId } });
      return;
    }
    const errcode = frame.cmd === "aibot_subscribe" ? (this.subscribeError ?? 0) : 0;
    this.deliver({ headers: { req_id: reqId }, errcode, errmsg: errcode === 0 ? "ok" : "refused" });
  }

  deliver(frame: Record<string, unknown>): void {
    this.emit("message", { data: JSON.stringify(frame) });
  }

  close(): void {
    this.closed += 1;
    this.readyState = 3;
    this.emit("close", { code: 1000 });
  }

  frames(cmd: string): SentFrame[] {
    return this.sent
      .map((text) => JSON.parse(text) as SentFrame)
      .filter((frame) => frame.cmd === cmd);
  }

  private emit(type: string, evt: { data?: unknown; code?: number }): void {
    for (const fn of this.listeners.get(type) ?? []) (fn as (e: unknown) => void)(evt);
  }
}

function harness(subscribeError?: number) {
  const sockets: FakeWecomSocket[] = [];
  const connector = new WecomConnector({
    retryMs: () => 5,
    heartbeatMs: 10_000,
    handshakeTimeoutMs: 10_000,
    callTimeoutMs: 10_000,
    createSocket: (url): WecomSocket => {
      const socket = new FakeWecomSocket(url);
      socket.subscribeError = subscribeError;
      sockets.push(socket);
      return socket;
    },
  });
  return { connector, sockets };
}

/** A group text callback as the platform dispatches it. */
function groupText(overrides: Partial<WecomMsgCallbackBody> = {}): WecomMsgCallbackBody {
  return {
    msgid: "wm-1",
    aibotid: CREDS.botId,
    chatid: "wr_chat_1",
    chattype: "group",
    msgtype: "text",
    from: { userid: "zhangsan", name: "张三" },
    text: { content: "@小帮手 帮我查一下库存" },
    ...overrides,
  } as WecomMsgCallbackBody;
}

describe("wecom binding config", () => {
  it("reads the BotID/Secret pair and drops a blank gateway override", () => {
    expect(wecomConfigOf(CONFIG)).toEqual({ botId: CREDS.botId, secret: CREDS.secret });
    expect(wecomConfigOf({ ...CONFIG, wsUrl: "   " })).toEqual({
      botId: CREDS.botId,
      secret: CREDS.secret,
    });
    expect(wecomConfigOf({ ...CONFIG, wsUrl: " wss://gw.example.com/ws " })).toEqual({
      ...CREDS,
      wsUrl: "wss://gw.example.com/ws",
    });
  });

  it("refuses a malformed document instead of half-reading it", () => {
    expect(() => wecomConfigOf({ secret: "s" })).toThrow(/malformed/);
    expect(() => wecomConfigOf({ botId: "b", secret: "" })).toThrow(/malformed/);
  });
});

describe("markdownTextOf", () => {
  it("reduces a reply to prose: markers gone, links kept as text (url)", () => {
    const md = "## 库存\n\n**一共 3 件**，[详情](https://example.com/stock)。\n\n- 甲\n- 乙";
    expect(markdownTextOf(parseMarkdown(md))).toBe(
      "库存\n一共 3 件，详情 (https://example.com/stock)。\n- 甲\n- 乙",
    );
  });

  it("puts one newline between blocks and never leaves a blank run", () => {
    expect(markdownTextOf(parseMarkdown("# T\n\npara one\n\npara two"))).toBe(
      "T\npara one\npara two",
    );
  });
});

describe("wecomInboundMessageOf", () => {
  it("strips the @-mention in a group text and keeps the sender", () => {
    const msg = wecomInboundMessageOf(groupText());
    expect(msg).toMatchObject({
      chatId: "wr_chat_1",
      chatKind: "group",
      messageId: "wm-1",
      senderId: "zhangsan",
      senderName: "张三",
      text: "帮我查一下库存",
    });
  });

  it("treats a mention-only group text as no text (the bridge answers its notice)", () => {
    expect(wecomInboundMessageOf(groupText({ text: { content: "@小帮手" } })).text).toBeNull();
  });

  it("maps a direct chat without stripping anything", () => {
    const msg = wecomInboundMessageOf(
      groupText({ chattype: "direct", text: { content: "@oops still here" } }),
    );
    expect(msg.chatKind).toBe("direct");
    expect(msg.text).toBe("@oops still here");
  });

  it("keeps no text for a message kind nothing decodes yet", () => {
    const msg = wecomInboundMessageOf(groupText({ msgtype: "image" }));
    expect(msg.text).toBeNull();
    expect(msg.messageId).toBe("wm-1");
  });
});

describe("wecom reply refs", () => {
  it("round-trips chat id and inbound message id through one opaque string", () => {
    const ref = wecomReplyRefOf("wr:chat", "wm:1");
    expect(JSON.parse(ref)).toEqual(["wr:chat", "wm:1"]);
    expect(parseWecomReplyRef(ref)).toEqual({ chatId: "wr:chat", msgid: "wm:1" });
  });

  it("keeps either half verbatim however many colons the platform invents", () => {
    const ref = wecomReplyRefOf("wr:a:b", "wm:c:d");
    expect(parseWecomReplyRef(ref)).toEqual({ chatId: "wr:a:b", msgid: "wm:c:d" });
  });

  it("throws on a ref this connector did not mint", () => {
    expect(() => parseWecomReplyRef("wr_chat_1:wm-1")).toThrow(/malformed/);
    expect(() => parseWecomReplyRef("[]")).toThrow(/malformed/);
  });
});

describe("WecomConnector over a fake socket", () => {
  it("subscribes on connect and normalizes a dispatched callback into the bridge's message", async () => {
    const { connector, sockets } = harness();
    const inbound: unknown[] = [];
    const conn = await connector.connect(CONFIG, { onMessage: (msg) => void inbound.push(msg) });
    await waitFor(() => sockets.length === 1);
    const socket = sockets[0]!;
    expect(socket.frames("aibot_subscribe")[0]!.body).toMatchObject({
      bot_id: CREDS.botId,
      secret: CREDS.secret,
    });
    socket.deliver({
      cmd: "aibot_msg_callback",
      headers: { req_id: "r" },
      body: groupText(),
    });
    await waitFor(() => inbound.length === 1);
    expect(inbound[0]).toMatchObject({ chatId: "wr_chat_1", text: "帮我查一下库存" });
    conn.close();
    expect(socket.closed).toBe(1);
  });

  it("answers a reply on the live session: a text frame naming chat AND inbound message", async () => {
    const { connector, sockets } = harness();
    const conn = await connector.connect(CONFIG, { onMessage: () => {} });
    await waitFor(() => sockets.length === 1);
    const socket = sockets[0]!;

    const client = await connector.createClient(CONFIG);
    await client.replyText(
      wecomReplyRefOf("wr_chat_1", "wm-1"),
      "**到了**，请看 [表](https://e/x)",
      {
        markdown: true,
      },
    );
    const respond = socket.frames("aibot_respond_msg").at(-1);
    expect(respond?.body).toMatchObject({
      chatid: "wr_chat_1",
      msgid: "wm-1",
      msgtype: "text",
      finish: true,
      text: { content: "到了，请看 表 (https://e/x)" },
    });
    conn.close();
  });

  it("sends a proactive text by chat id", async () => {
    const { connector, sockets } = harness();
    const conn = await connector.connect(CONFIG, { onMessage: () => {} });
    await waitFor(() => sockets.length === 1);
    const client = await connector.createClient(CONFIG);
    await client.sendText("wr_chat_9", "**hello** [world](https://e)", { markdown: true });
    expect(sockets[0]!.frames("aibot_send_msg").at(-1)?.body).toMatchObject({
      chatid: "wr_chat_9",
      msgtype: "text",
      text: { content: "hello world (https://e)" },
    });
    conn.close();
  });

  it("checks credentials on the live session without another handshake", async () => {
    const { connector, sockets } = harness();
    const conn = await connector.connect(CONFIG, { onMessage: () => {} });
    await waitFor(() => sockets.length === 1);
    const before = sockets.length;
    expect(await (await connector.createClient(CONFIG)).checkCredentials()).toBeNull();
    expect(sockets.length).toBe(before);
    conn.close();
  });

  it("opens a one-shot session to deliver onto a dark binding", async () => {
    const { connector, sockets } = harness();
    const client = await connector.createClient(CONFIG);
    await client.replyText(wecomReplyRefOf("wr_chat_dark", "wm-9"), "你好");
    await waitFor(
      () => sockets.length === 1 && sockets[0]!.frames("aibot_respond_msg").length === 1,
    );
    expect(sockets[0]!.frames("aibot_respond_msg")[0]!.body?.text).toEqual({ content: "你好" });
    // The one-shot session is spent, not kept: the bot's event stream stays with `connect`.
    await waitFor(() => sockets[0]!.closed === 1);
  });

  it("reports a refused subscription as an unrecoverable credential failure", async () => {
    const { connector } = harness(40001);
    await expect((await connector.createClient(CONFIG)).checkCredentials()).rejects.toBeInstanceOf(
      MessagingChannelError,
    );
    try {
      await (await connector.createClient(CONFIG)).checkCredentials();
    } catch (err) {
      expect((err as MessagingChannelError).recovers).toBe(false);
    }
  });
});
