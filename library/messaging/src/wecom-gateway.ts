/**
 * 企业微信「智能机器人」WebSocket 长连接网关：帧编解码 + 会话循环。
 *
 * 官方协议（developer.work.weixin.qq.com/document/path/101463）：建连后先 `aibot_subscribe`
 * （bot_id+secret）完成鉴权订阅；入站帧 `aibot_msg_callback`/`aibot_event_callback`；出站
 * `aibot_respond_msg`（finish=false 分段流式、true 收尾）与主动推送 `aibot_send_msg`；
 * 每 ~30s 一次心跳保活；断线由本模块指数退避重连并重新订阅。长连接模式不做消息加解密。
 *
 * transport 可注入（createSocket），与 qq-api 的 GatewaySession 同一形态：单测用 fake socket
 * 驱动握手、心跳、各种关闭码，不开真实网络。
 */
import { WebSocket } from "undici";
import { MessagingConnectionClosedError, MessagingChannelError } from "./connector.js";

/** 默认网关地址（私有化部署可配置）。 */
export const WECOM_DEFAULT_WS_URL = "wss://openws.work.weixin.qq.com";

/** 心跳间隔：官方建议 30s，留出余量取 25s。 */
export const WECOM_HEARTBEAT_MS = 25_000;

/** 握手（订阅回包）超时：订阅是建连后的第一个往返，超时即视为黑洞连接并重试。 */
export const WECOM_HANDSHAKE_TIMEOUT_MS = 30_000;

/** 一次出站调用的回包等待上限。 */
export const WECOM_CALL_TIMEOUT_MS = 15_000;

export interface WecomCredentials {
  botId: string;
  secret: string;
  /** 覆盖网关地址（私有部署）。 */
  wsUrl?: string;
}

/** 本模块用到的 WebSocket 切片，测试可注入 fake。 */
export interface WecomSocket {
  readonly readyState: number;
  addEventListener(type: "message", fn: (evt: { data: unknown }) => void): void;
  addEventListener(type: "error", fn: () => void): void;
  addEventListener(type: "close", fn: (evt: { code: number }) => void): void;
  send(data: string): void;
  close(): void;
}

export interface WecomTransportOpts {
  createSocket?: (url: string) => WecomSocket;
  /** 测试钩子：重连退避（默认 1s 翻倍、60s 封顶）。 */
  retryMs?: (failures: number) => number;
  /** 测试钩子：心跳间隔。 */
  heartbeatMs?: number;
  /** 测试钩子：握手超时。 */
  handshakeTimeoutMs?: number;
  /** 测试钩子：出站回包超时。 */
  callTimeoutMs?: number;
}

/** 一条入站消息归一化前的原始字段（未知字段原样保留，便于排查）。 */
export interface WecomMsgCallbackBody {
  msgid?: string;
  aibotid?: string;
  chatid?: string;
  chattype?: string;
  from?: { userid?: string; name?: string };
  msgtype?: string;
  text?: { content?: string };
  [key: string]: unknown;
}

export type WecomFrame =
  | { kind: "message"; body: WecomMsgCallbackBody }
  | { kind: "event"; event: string; body: Record<string, unknown> }
  | { kind: "response"; reqId: string; errcode: number; errmsg: string }
  | { kind: "pong"; reqId: string }
  | { kind: "unknown"; cmd?: string };

interface FrameHead {
  cmd?: string;
  headers?: { req_id?: string };
  errcode?: number;
  errmsg?: string;
  body?: Record<string, unknown>;
}

/** 解析一个入站文本帧；无法识别时归为 unknown 而不是丢弃（排障可见）。 */
export function parseWecomFrame(text: string): WecomFrame {
  let frame: FrameHead;
  try {
    frame = JSON.parse(text) as FrameHead;
  } catch {
    return { kind: "unknown" };
  }
  const cmd = typeof frame.cmd === "string" ? frame.cmd : undefined;
  if (cmd === "aibot_msg_callback") {
    return { kind: "message", body: (frame.body ?? {}) as WecomMsgCallbackBody };
  }
  if (cmd === "aibot_event_callback") {
    const event = typeof frame.body?.event === "string" ? frame.body.event : "unknown";
    return { kind: "event", event, body: frame.body ?? {} };
  }
  // 不带 cmd 的回包：订阅/发送的应答或心跳 pong。
  if (cmd === undefined && frame.headers !== undefined) {
    const reqId = frame.headers.req_id ?? "";
    if (frame.errcode === undefined) return { kind: "pong", reqId };
    return { kind: "response", reqId, errcode: frame.errcode, errmsg: frame.errmsg ?? "" };
  }
  return { kind: "unknown", cmd };
}

/**
 * 剥离群消息里的 @机器人 前缀：平台把 "@机器人名 正文" 整串放进 text.content，
 * @token 总是第一个空白分段。没有 @ 前缀时原样返回。
 */
export function stripMention(content: string): string {
  const space = searchFirstSpace(content);
  // No whitespace at all: the whole frame is one token, so it is a bare mention (an empty
  // message once stripped) rather than text that merely starts with an address.
  const head = space === -1 ? content : content.slice(0, space);
  if (!head.startsWith("@")) return content;
  return space === -1 ? "" : content.slice(space + 1).trimStart();
}

function searchFirstSpace(s: string): number {
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i]!;
    if (c === " " || c === "\t") return i;
  }
  return -1;
}

let reqSeq = 0;

function nextReqId(): string {
  reqSeq += 1;
  return `wecom-${Date.now().toString(36)}-${reqSeq}`;
}

/** 订阅帧（鉴权）。 */
export function encodeSubscribe(
  creds: WecomCredentials,
  reqId = nextReqId(),
): { reqId: string; text: string } {
  return {
    reqId,
    text: JSON.stringify({
      cmd: "aibot_subscribe",
      headers: { req_id: reqId },
      body: { bot_id: creds.botId, secret: creds.secret },
    }),
  };
}

/** 心跳帧。 */
export function encodePing(reqId = nextReqId()): { reqId: string; text: string } {
  return { reqId, text: JSON.stringify({ cmd: "ping", headers: { req_id: reqId } }) };
}

export interface WecomRespondSegment {
  chatId: string;
  /** 被回复的入站消息 id（流式回复必须携带）。 */
  msgid: string;
  content: string;
  finish: boolean;
}

/** 流式回复的一帧（finish=false 中间段 / true 收尾）。 */
export function encodeRespond(
  seg: WecomRespondSegment,
  reqId = nextReqId(),
): { reqId: string; text: string } {
  return {
    reqId,
    text: JSON.stringify({
      cmd: "aibot_respond_msg",
      headers: { req_id: reqId },
      body: {
        chatid: seg.chatId,
        msgid: seg.msgid,
        msgtype: "text",
        text: { content: seg.content },
        finish: seg.finish,
      },
    }),
  };
}

/** 主动推送（无入站触发）。 */
export function encodeSendText(
  chatId: string,
  content: string,
  reqId = nextReqId(),
): { reqId: string; text: string } {
  return {
    reqId,
    text: JSON.stringify({
      cmd: "aibot_send_msg",
      headers: { req_id: reqId },
      body: { chatid: chatId, msgtype: "text", text: { content } },
    }),
  };
}

/** 关闭码是否可自动恢复：凭证/权限类拒绝不可恢复，其余（网络、网关重启）可重连。 */
export function wecomCloseRecovers(code: number): boolean {
  // 平台约定的鉴权失败码段（4xxx 中由订阅回包表达的拒绝走 errcode，这里兜底连接层关闭）。
  if (code === 1006 || code === 1001) return true;
  if (code >= 4000 && code < 5000) return false;
  return true;
}

export interface WecomGatewayHandlers {
  onMessage(body: WecomMsgCallbackBody): void;
  onEvent?(event: string, body: Record<string, unknown>): void;
  onReady?(): void;
  onError?(err: unknown): void;
}

interface PendingCall {
  resolve: () => void;
  reject: (err: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * 一个机器人凭证的长连接会话：订阅、心跳、指数退避重连、入站分发、出站回包配对。
 * `close()` 结束会话（幂等）；重连成功后 `onReady` 再触发一次。
 */
export class WecomGatewaySession {
  private socket: WecomSocket | null = null;
  private closed = false;
  private failures = 0;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private handshakeTimer: ReturnType<typeof setTimeout> | null = null;
  private pending = new Map<string, PendingCall>();
  private lastPingAt = 0;

  constructor(
    private readonly creds: WecomCredentials,
    private readonly handlers: WecomGatewayHandlers,
    private readonly opts: WecomTransportOpts = {},
  ) {}

  /** 建立连接（幂等）。异常不抛出：连接失败走重连循环，致命错误才经 onError 上报。 */
  start(): void {
    if (this.closed) return;
    this.openSocket();
  }

  close(): void {
    this.closed = true;
    this.clearTimers();
    for (const [reqId, call] of this.pending) {
      clearTimeout(call.timer);
      this.pending.delete(reqId);
      call.resolve();
    }
    this.socket?.close();
    this.socket = null;
  }

  /** 是否处于已订阅状态。 */
  get ready(): boolean {
    return this.socket !== null && this.handshakeTimer === null;
  }

  /**
   * 发送一帧并等待应答回包；无对等回包的平台帧（如心跳）也会在超时前由 pong 提前解除。
   * 会话关闭时立即以可恢复错误失败。
   */
  private call(text: string, reqId: string): Promise<void> {
    if (this.socket === null || this.socket.readyState !== 1 /* OPEN */) {
      return Promise.reject(new MessagingChannelError("WeCom gateway is not connected", true));
    }
    return new Promise<void>((resolve, reject) => {
      const timeout = this.opts.callTimeoutMs ?? WECOM_CALL_TIMEOUT_MS;
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new MessagingChannelError(`WeCom gateway call ${reqId} timed out`, true));
      }, timeout);
      this.pending.set(reqId, {
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (err: unknown) => {
          clearTimeout(timer);
          reject(err instanceof Error ? err : new MessagingChannelError(String(err), true));
        },
        timer,
      });
      this.socket!.send(text);
    });
  }

  /** 发一帧但不等待回包（用于 best-effort 的主动推送）。 */
  sendBestEffort(text: string): void {
    if (this.socket !== null && this.socket.readyState === 1) this.socket.send(text);
  }

  /** 一条回复（默认整段一次收尾）。 */
  respond(seg: WecomRespondSegment): Promise<void> {
    const frame = encodeRespond(seg);
    return this.call(frame.text, frame.reqId);
  }

  /** 一条主动推送（等待回包）。 */
  sendText(chatId: string, content: string): Promise<void> {
    const frame = encodeSendText(chatId, content);
    return this.call(frame.text, frame.reqId);
  }

  private openSocket(): void {
    const url = this.creds.wsUrl?.trim() || WECOM_DEFAULT_WS_URL;
    const create =
      this.opts.createSocket ??
      ((u: string): WecomSocket => new WebSocket(u) as unknown as WecomSocket);
    let socket: WecomSocket;
    try {
      socket = create(url);
    } catch (err) {
      this.scheduleReconnect(err);
      return;
    }
    this.socket = socket;
    const handshakeTimeout = this.opts.handshakeTimeoutMs ?? WECOM_HANDSHAKE_TIMEOUT_MS;
    this.handshakeTimer = setTimeout(() => {
      // 打开后迟迟没有订阅回包：黑洞连接，直接关掉走重连。
      socket.close();
    }, handshakeTimeout);

    socket.addEventListener("message", (evt) => this.onFrame(String(evt.data)));
    socket.addEventListener("error", () => {
      // error 之后必有 close；重连决策统一在 close 处理。
    });
    socket.addEventListener("close", (evt) => {
      if (this.socket === socket) this.socket = null;
      this.clearTimers();
      const fatal = !wecomCloseRecovers(evt.code);
      if (this.closed) return;
      if (fatal) {
        this.handlers.onError?.(
          new MessagingConnectionClosedError(
            `WeCom gateway closed with code ${evt.code}`,
            evt.code,
            false,
          ),
        );
        return;
      }
      this.scheduleReconnect(null);
    });

    const sub = encodeSubscribe(this.creds);
    this.call(sub.text, sub.reqId)
      .then(() => {
        if (this.closed) return;
        this.clearTimers();
        this.failures = 0;
        this.startHeartbeat();
        this.handlers.onReady?.();
      })
      .catch((err) => {
        if (this.closed) return;
        // 订阅回包的 errcode≠0（凭证被拒）不可重试；其余按连接故障重连。
        if (err instanceof MessagingChannelError && err.recovers === false) {
          this.handlers.onError?.(err);
          return;
        }
        this.scheduleReconnect(err);
      });
  }

  private onFrame(text: string): void {
    // 任何入站帧都说明连接活着，刷新心跳陈旧判定。
    this.lastPingAt = Date.now();
    const frame = parseWecomFrame(text);
    switch (frame.kind) {
      case "message":
        this.handlers.onMessage(frame.body);
        return;
      case "event":
        this.handlers.onEvent?.(frame.event, frame.body);
        return;
      case "pong": {
        const call = this.pending.get(frame.reqId);
        if (call !== undefined) {
          this.pending.delete(frame.reqId);
          clearTimeout(call.timer);
          call.resolve();
        }
        return;
      }
      case "response": {
        const call = this.pending.get(frame.reqId);
        if (call !== undefined) {
          this.pending.delete(frame.reqId);
          clearTimeout(call.timer);
          if (frame.errcode === 0) {
            call.resolve();
          } else {
            // 平台应答里携带的拒绝：凭证/权限类不可恢复（订阅回包的 errcode 即此路径）。
            call.reject(
              new MessagingChannelError(
                `WeCom gateway rejected ${frame.reqId}: ${frame.errmsg} (errcode ${frame.errcode})`,
                false,
              ),
            );
          }
          return;
        }
        if (frame.errcode !== 0) {
          this.handlers.onError?.(
            new MessagingChannelError(
              `WeCom gateway rejected ${frame.reqId}: ${frame.errmsg} (errcode ${frame.errcode})`,
              false,
            ),
          );
        }
        return;
      }
      default:
        return;
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.lastPingAt = Date.now();
    const interval = this.opts.heartbeatMs ?? WECOM_HEARTBEAT_MS;
    this.heartbeatTimer = setInterval(() => {
      if (this.socket === null || this.socket.readyState !== 1) return;
      const ping = encodePing();
      this.socket.send(ping.text);
      // 心跳发出后超过两个周期没有任何帧到达即判超时（onFrame 会刷新）。
      const staleMs = interval * 2;
      if (Date.now() - this.lastPingAt > staleMs) {
        this.socket.close();
      }
    }, interval);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  private clearTimers(): void {
    this.stopHeartbeat();
    if (this.handshakeTimer !== null) clearTimeout(this.handshakeTimer);
    this.handshakeTimer = null;
  }

  private scheduleReconnect(err: unknown): void {
    if (this.closed) return;
    this.failures += 1;
    if (err !== null && !(err instanceof Error)) {
      this.handlers.onError?.(err);
    }
    const backoff = this.opts.retryMs ?? ((n) => Math.min(1000 * 2 ** (n - 1), 60_000));
    const delay = backoff(this.failures);
    setTimeout(() => {
      if (!this.closed) this.openSocket();
    }, delay);
  }
}
