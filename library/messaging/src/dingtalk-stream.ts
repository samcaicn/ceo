/**
 * 钉钉「Stream 模式」长连接：注册连接凭证（HTTP）+ WebSocket 会话循环（ACK/探活/断连重建）。
 *
 * 官方协议（open.dingtalk.com/document/direction/stream-mode-protocol-access-description）：
 * `POST /v1.0/gateway/connections/open` 用 clientId/clientSecret 换 `{endpoint, ticket}`
 * （ticket 90 秒有效、一次性）；随后按 `GET /connect?ticket=…`（Host=endpoint）建立
 * WebSocket，握手即鉴权。平台下行三类帧：CALLBACK（机器人回调，topic
 * `/v1.0/im/bot/messages/get`）、EVENT（事件，本渠道不消费）、SYSTEM（ping 探活需原样
 * 回 opaque；disconnect 表示服务端即将断开，需要重新注册+建连，旧 ticket 不可复用）。
 * 每个下行帧都必须回 ACK（`{code:200, headers:{messageId}, data}`），否则平台会重推。
 *
 * transport 可注入（register 换 ticket、createSocket 建连），与 wecom-gateway 同一形态：
 * 单测用 fake 驱动注册失败、ACK 回包、ping、disconnect 重建，不开真实网络。
 */
import { userAgent } from "@prismshadow/penguin-core";
import { WebSocket } from "undici";
import {
  MessagingChannelError,
  MessagingConnectionClosedError,
  httpStatusRecovers,
} from "./connector.js";

/** 钉钉开放平台 API 根（注册凭证与 OpenAPI 出站共用）。 */
export const DINGTALK_API_BASE = "https://api.dingtalk.com";

/** 机器人回调 topic——注册 subscriptions 里唯一的 CALLBACK 项。 */
export const DINGTALK_BOT_TOPIC = "/v1.0/im/bot/messages/get";

/** 注册连接凭证的请求超时。 */
export const DINGTALK_REGISTER_TIMEOUT_MS = 15_000;

/** 打开后等待握手（open 事件）的期限：握手即鉴权，迟迟不 open 即黑洞连接。 */
export const DINGTALK_HANDSHAKE_TIMEOUT_MS = 30_000;

/**
 * 静默看门狗：Stream 服务端靠 ping 探活，正常连接也一直有下行帧；超过这个期限没有任何
 * 帧即视为半开管道，主动断掉走重连（默认 5 分钟，远宽于任何正常静默）。
 */
export const DINGTALK_SILENCE_TIMEOUT_MS = 5 * 60_000;

/** 一次注册换到的连接凭据。 */
export interface DingtalkConnectionTicket {
  /** Stream 服务端地址（可能是裸 host，也可能带 scheme）。 */
  endpoint: string;
  /** 一次性身份票据（90 秒有效）。 */
  ticket: string;
}

export interface DingtalkCredentials {
  appKey: string;
  appSecret: string;
}

/** 本模块用到的 WebSocket 切片，测试可注入 fake。 */
export interface DingtalkSocket {
  readonly readyState: number;
  addEventListener(type: "open", fn: () => void): void;
  addEventListener(type: "message", fn: (evt: { data: unknown }) => void): void;
  addEventListener(type: "error", fn: () => void): void;
  addEventListener(type: "close", fn: (evt: { code: number }) => void): void;
  send(data: string): void;
  close(): void;
}

export interface DingtalkTransportOpts {
  /** 测试钩子：换连接凭据（默认调用官方 connections/open）。 */
  register?: (creds: DingtalkCredentials) => Promise<DingtalkConnectionTicket>;
  /** 测试钩子：建连（默认 undici 的 WebSocket）。 */
  createSocket?: (url: string) => DingtalkSocket;
  /** 测试钩子：重连退避（默认 1s 翻倍、60s 封顶）。 */
  retryMs?: (failures: number) => number;
  /** 测试钩子：握手期限。 */
  handshakeTimeoutMs?: number;
  /** 测试钩子：静默期限。 */
  silenceTimeoutMs?: number;
}

interface RegisterResponse {
  endpoint?: string;
  ticket?: string;
}

/**
 * 注册连接凭证（生产实现）：clientId/clientSecret + 机器人回调订阅。`fetchImpl` 是
 * 测试注入点——单测据此断言请求体形状而不出网。
 */
export async function openDingtalkConnection(
  creds: DingtalkCredentials,
  timeoutMs: number = DINGTALK_REGISTER_TIMEOUT_MS,
  fetchImpl: typeof fetch = fetch,
): Promise<DingtalkConnectionTicket> {
  let res: Response;
  try {
    res = await fetchImpl(`${DINGTALK_API_BASE}/v1.0/gateway/connections/open`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        "user-agent": userAgent(),
      },
      body: JSON.stringify({
        clientId: creds.appKey,
        clientSecret: creds.appSecret,
        subscriptions: [
          { type: "EVENT", topic: "*" },
          { type: "CALLBACK", topic: DINGTALK_BOT_TOPIC },
        ],
        ua: userAgent(),
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    // 注册从未完成：下一次可能成功，可恢复。
    throw new MessagingChannelError(
      `DingTalk connection registration failed: ${fetchErrorText(err)}`,
      true,
    );
  }
  const body = (await res.json().catch(() => null)) as RegisterResponse | null;
  if (
    body === null ||
    typeof body.endpoint !== "string" ||
    body.endpoint === "" ||
    typeof body.ticket !== "string" ||
    body.ticket === ""
  ) {
    // 平台应答里的拒绝（凭证错误/权限不足）不可恢复。
    throw new MessagingChannelError(
      `DingTalk connection registration failed: HTTP ${res.status}`,
      httpStatusRecovers(res.status),
    );
  }
  return { endpoint: body.endpoint, ticket: body.ticket };
}

/** 连接 URL：endpoint 裸 host 时补 wss://，路径固定 `/connect?ticket=…`。 */
export function dingtalkStreamUrl(ticket: DingtalkConnectionTicket): string {
  const base = ticket.endpoint.trim();
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(base) ? base : `wss://${base}`;
  const origin = withScheme.endsWith("/") ? withScheme.slice(0, -1) : withScheme;
  return `${origin}/connect?ticket=${encodeURIComponent(ticket.ticket)}`;
}

/** 可读失败文本；不得回显请求体（注册携带 AppSecret）。 */
function fetchErrorText(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === "TimeoutError" || err.name === "AbortError") return "request timed out";
    const cause = (err as { cause?: unknown }).cause;
    if (cause instanceof Error && cause.message !== "") return cause.message;
    return err.message;
  }
  return String(err);
}

/** 一帧下行推送，归一化到本渠道关心的四类。 */
export type DingtalkPush =
  | { kind: "callback"; messageId: string; data: Record<string, unknown> }
  | { kind: "event"; messageId: string; data: Record<string, unknown> }
  | { kind: "ping"; messageId: string; opaque: string }
  | { kind: "disconnect"; reason: string }
  | { kind: "unknown" };

interface PushHead {
  type?: string;
  headers?: { topic?: string; messageId?: string };
  data?: unknown;
}

/** 解析一个入站文本帧；无法识别（含缺 messageId 无法 ACK）时归为 unknown 而不是丢弃。 */
export function parseDingtalkPush(text: string): DingtalkPush {
  let frame: PushHead;
  try {
    frame = JSON.parse(text) as PushHead;
  } catch {
    return { kind: "unknown" };
  }
  const messageId = typeof frame.headers?.messageId === "string" ? frame.headers.messageId : "";
  if (frame.type === "SYSTEM") {
    const topic = frame.headers?.topic;
    if (topic === "ping") {
      // 探活数据格式固定 {"opaque":"…"}；原样回传。
      const opaque = dataObjectOf(frame.data).opaque;
      if (messageId === "" || typeof opaque !== "string") return { kind: "unknown" };
      return { kind: "ping", messageId, opaque };
    }
    if (topic === "disconnect") {
      const reason = dataObjectOf(frame.data).reason;
      return { kind: "disconnect", reason: typeof reason === "string" ? reason : "" };
    }
    return { kind: "unknown" };
  }
  // CALLBACK/EVENT 都需要 ACK；没有 messageId 就无法回，按 unknown 处理。
  if (messageId === "") return { kind: "unknown" };
  if (frame.type === "CALLBACK")
    return { kind: "callback", messageId, data: dataObjectOf(frame.data) };
  if (frame.type === "EVENT") return { kind: "event", messageId, data: dataObjectOf(frame.data) };
  return { kind: "unknown" };
}

function dataObjectOf(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "string") return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** ACK 帧：code 200 + 原消息 messageId；data 是各类型的业务负载。 */
export function encodeDingtalkAck(messageId: string, data: unknown): string {
  return JSON.stringify({
    code: 200,
    message: "OK",
    headers: { messageId, contentType: "application/json" },
    data: JSON.stringify(data),
  });
}

export interface DingtalkGatewayHandlers {
  /** 一条机器人回调（data 为该回调的业务 JSON，字段随 msgtype 而变）。 */
  onMessage?(data: Record<string, unknown>): void;
  /** 一个事件推送（data 为事件 JSON）；本渠道只 ACK，不据此行动。 */
  onEvent?(data: Record<string, unknown>): void;
  /** 握手完成（open）——重连后再次触发。 */
  onReady?(): void;
  onError?(err: unknown): void;
}

/**
 * 一个应用凭证的 Stream 会话：注册 → 建连 → 逐帧 ACK/分发 → 断线重连（重新注册）。
 * `close()` 结束会话（幂等）；重连成功后 `onReady` 再触发一次。
 */
export class DingtalkStreamSession {
  private socket: DingtalkSocket | null = null;
  private closed = false;
  private failures = 0;
  private handshakeTimer: ReturnType<typeof setTimeout> | null = null;
  private silenceTimer: ReturnType<typeof setInterval> | null = null;
  private lastFrameAt = 0;

  constructor(
    private readonly creds: DingtalkCredentials,
    private readonly handlers: DingtalkGatewayHandlers,
    private readonly opts: DingtalkTransportOpts = {},
  ) {}

  start(): void {
    if (this.closed) return;
    void this.connect();
  }

  close(): void {
    this.closed = true;
    this.clearTimers();
    const socket = this.socket;
    this.socket = null;
    try {
      socket?.close();
    } catch {
      // 已在关闭中的 socket 在某些路径上会抛；会话无论如何都在结束。
    }
  }

  /** 是否处于已握手状态（open 之后）。 */
  get ready(): boolean {
    return this.socket !== null && this.handshakeTimer === null;
  }

  private async connect(): Promise<void> {
    if (this.closed) return;
    const register = this.opts.register ?? ((c: DingtalkCredentials) => openDingtalkConnection(c));
    let ticket: DingtalkConnectionTicket;
    try {
      ticket = await register(this.creds);
    } catch (err) {
      this.fail(err);
      return;
    }
    if (this.closed) return;
    this.openSocket(dingtalkStreamUrl(ticket));
  }

  private openSocket(url: string): void {
    const create =
      this.opts.createSocket ??
      ((u: string): DingtalkSocket => new WebSocket(u) as unknown as DingtalkSocket);
    let socket: DingtalkSocket;
    try {
      socket = create(url);
    } catch (err) {
      this.scheduleReconnect(err);
      return;
    }
    this.socket = socket;
    const handshakeMs = this.opts.handshakeTimeoutMs ?? DINGTALK_HANDSHAKE_TIMEOUT_MS;
    this.handshakeTimer = setTimeout(() => {
      this.handshakeTimer = null;
      this.dropSocket(
        socket,
        new MessagingChannelError("DingTalk stream handshake did not complete", true),
      );
    }, handshakeMs);

    socket.addEventListener("open", () => {
      if (this.socket !== socket) return;
      this.handshakeTimer = null;
      this.lastFrameAt = Date.now();
      this.startSilenceWatchdog();
      this.failures = 0;
      this.handlers.onReady?.();
    });
    socket.addEventListener("message", (evt) => {
      if (this.socket !== socket) return;
      this.lastFrameAt = Date.now();
      this.onPush(String(evt.data), socket);
    });
    // error 之后必有 close；重连决策统一在 close 处理。
    socket.addEventListener("error", () => {});
    socket.addEventListener("close", (evt) => {
      if (this.socket !== socket) return;
      this.stopSilenceWatchdog();
      this.handshakeTimer = null;
      this.socket = null;
      if (this.closed) return;
      this.fail(
        new MessagingConnectionClosedError(
          `DingTalk stream connection closed (code ${evt.code})`,
          evt.code,
          true,
        ),
      );
    });
  }

  /** 一帧下行：先 ACK（disconnect 除外），再分发业务负载。 */
  private onPush(text: string, socket: DingtalkSocket): void {
    const push = parseDingtalkPush(text);
    switch (push.kind) {
      case "callback":
        this.ack(socket, push.messageId, { response: {} });
        this.handlers.onMessage?.(push.data);
        return;
      case "event":
        this.ack(socket, push.messageId, { status: "SUCCESS", message: "success" });
        this.handlers.onEvent?.(push.data);
        return;
      case "ping":
        // 探活的响应数据必须与推送完全一致（opaque 原样回传）。
        this.ack(socket, push.messageId, { opaque: push.opaque });
        return;
      case "disconnect":
        // 服务端即将断开（连接过期/负载均衡）：不需要响应，重新注册+建连。
        this.draining = true;
        this.detachSocket(
          socket,
          new MessagingChannelError("DingTalk stream asked to reconnect", true),
        );
        return;
      default:
        return;
    }
  }

  private draining = false;

  private ack(socket: DingtalkSocket, messageId: string, data: unknown): void {
    try {
      if (socket.readyState === 1 /* OPEN */) socket.send(encodeDingtalkAck(messageId, data));
    } catch {
      // 发送进一个刚好死掉的 socket：与即将到来的 close 是同一个故障，无需额外上报。
    }
  }

  private startSilenceWatchdog(): void {
    this.stopSilenceWatchdog();
    const timeout = this.opts.silenceTimeoutMs ?? DINGTALK_SILENCE_TIMEOUT_MS;
    this.silenceTimer = setInterval(
      () => {
        if (Date.now() - this.lastFrameAt > timeout) {
          const socket = this.socket;
          if (socket !== null) {
            this.dropSocket(socket, new MessagingChannelError("DingTalk stream went silent", true));
          }
        }
      },
      Math.min(timeout, 30_000),
    );
  }

  private stopSilenceWatchdog(): void {
    if (this.silenceTimer !== null) clearInterval(this.silenceTimer);
    this.silenceTimer = null;
  }

  /**
   * 放弃一个 socket 并进入退避：先摘绑再关，使随后可能到达的 close 成为无操作
   * （所有监听都以 `this.socket === socket` 为闸）。disconnect 帧走这里但不计为故障。
   */
  private detachSocket(socket: DingtalkSocket, err: Error): void {
    if (this.socket !== socket) return;
    this.stopSilenceWatchdog();
    this.handshakeTimer = null;
    this.socket = null;
    try {
      socket.close();
    } catch {
      // 同 close()。
    }
    this.fail(err, this.draining);
  }

  private dropSocket(socket: DingtalkSocket, err: Error): void {
    this.draining = false;
    this.detachSocket(socket, err);
  }

  private clearTimers(): void {
    this.stopSilenceWatchdog();
    if (this.handshakeTimer !== null) clearTimeout(this.handshakeTimer);
    this.handshakeTimer = null;
  }

  private fail(err: unknown, quiet = false): void {
    if (this.closed) return;
    this.failures += 1;
    if (!quiet && err instanceof Error) this.handlers.onError?.(err);
    else if (!quiet) this.handlers.onError?.(new MessagingChannelError(String(err), true));
    const backoff = this.opts.retryMs ?? ((n) => Math.min(1000 * 2 ** (n - 1), 60_000));
    setTimeout(() => {
      if (!this.closed) void this.connect();
    }, backoff(this.failures));
  }

  private scheduleReconnect(err: unknown): void {
    this.fail(err);
  }
}
