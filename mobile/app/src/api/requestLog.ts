/**
 * 开发阶段接口请求采集器（不进生产运行时）。
 *
 * 目的：在真机/模拟器联调时自动记录 App 实际发出的每个接口请求，供开发定位「谁、何时、
 * 打了哪个路径、返回什么」。采集只保留方法、路径、状态、耗时与错误文案；**不记录请求体、
 * 鉴权头、设备令牌或任何 token**，避免把凭据带进日志。
 *
 * 启用策略：
 *   - `pnpm dev` / `uni` 开发服务：`import.meta.env.DEV` 自动开启；
 *   - `VITE_REQUEST_LOG=1` 可强制开启，`=0` 强制关闭；
 *   - 生产构建默认关闭（页面也不展示入口）。
 *
 * 环形缓冲最多保留最近 200 条；`formatRequestLog()` 输出可复制的文本，便于贴到 issue / 需求单。
 */

export interface RequestLogEntry {
  /** 单调序号，便于按发生顺序对照。 */
  seq: number;
  /** ISO 8601 起始时间。 */
  startedAt: string;
  method: string;
  path: string;
  status: number | null;
  durationMs: number | null;
  error: string | null;
}

const MAX_ENTRIES = 200;
const STORAGE_KEY = "ceobuddy.dev.request-log";
const entries: RequestLogEntry[] = [];
const listeners = new Set<(entries: readonly RequestLogEntry[]) => void>();
let seq = 0;
let enabled = false;

function isEntry(value: unknown): value is RequestLogEntry {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<RequestLogEntry>;
  return (
    typeof item.seq === "number" &&
    typeof item.method === "string" &&
    typeof item.path === "string" &&
    (item.status === null || typeof item.status === "number") &&
    (item.durationMs === null || typeof item.durationMs === "number") &&
    (item.error === null || typeof item.error === "string")
  );
}

/** 冷启动恢复最近 200 条：监测跨进程存活，不因重启而丢线索。 */
function loadPersisted(): void {
  try {
    if (typeof uni === "undefined" || typeof uni.getStorageSync !== "function") return;
    const raw = uni.getStorageSync(STORAGE_KEY);
    if (typeof raw !== "string" || !raw) return;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    for (const value of parsed.filter(isEntry).slice(-MAX_ENTRIES)) {
      entries.push(value);
      if (value.seq > seq) seq = value.seq;
    }
  } catch {
    // 损坏的本地日志直接丢弃，不能让它挡住采集器启动。
  }
}

function persist(): void {
  try {
    if (typeof uni === "undefined") return;
    if (!entries.length) {
      if (typeof uni.removeStorageSync === "function") uni.removeStorageSync(STORAGE_KEY);
      return;
    }
    if (typeof uni.setStorageSync === "function") {
      uni.setStorageSync(STORAGE_KEY, JSON.stringify(entries.slice(-MAX_ENTRIES)));
    }
  } catch {
    // 存储满/不可用时保留内存环形缓冲，监测不中断。
  }
}

function defaultEnabled(): boolean {
  const flag = (import.meta.env.VITE_REQUEST_LOG ?? "").trim();
  if (flag === "1") return true;
  if (flag === "0") return false;
  return Boolean(import.meta.env.DEV);
}

function emit(): void {
  persist();
  const snapshot = getRequestLog();
  for (const listener of listeners) listener(snapshot);
}

export function setRequestLogEnabled(on: boolean): void {
  enabled = on;
  if (!on) {
    entries.length = 0;
    seq = 0;
    emit();
  }
}

export function isRequestLogEnabled(): boolean {
  return enabled;
}

/** 记录一次请求开始；未启用时返回 -1，调用方无需分支。 */
export function startRequestLog(method: string, path: string): number {
  if (!enabled) return -1;
  seq += 1;
  const entry: RequestLogEntry = {
    seq,
    startedAt: new Date().toISOString(),
    method,
    path,
    status: null,
    durationMs: null,
    error: null,
  };
  entries.push(entry);
  if (entries.length > MAX_ENTRIES) entries.shift();
  return seq;
}

/** 回填结果；网络层无响应时 status 传 null。 */
export function finishRequestLog(
  seq: number,
  status: number | null,
  durationMs: number | null,
  error: string | null = null,
): void {
  if (seq < 0) return;
  const entry = entries.find((item) => item.seq === seq);
  if (!entry) return;
  entry.status = status;
  entry.durationMs = durationMs;
  entry.error = error;
  emit();
}

export function getRequestLog(): readonly RequestLogEntry[] {
  // 副本：调用方排序/切片不会影响环形缓冲。
  return [...entries];
}

export function clearRequestLog(): void {
  entries.length = 0;
  emit();
}

export function subscribeRequestLog(
  listener: (entries: readonly RequestLogEntry[]) => void,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 纯文本报告：一行一条，足够贴进需求单/缺陷单。 */
export function formatRequestLog(list: readonly RequestLogEntry[] = getRequestLog()): string {
  if (!list.length) return "暂无接口请求";
  return list
    .map((item) => {
      const cost = item.durationMs == null ? "-" : `${item.durationMs}ms`;
      const status = item.status ?? "无响应";
      const error = item.error ? ` · ${item.error}` : "";
      return `#${item.seq} ${item.method} ${item.path} ${status} ${cost}${error}`;
    })
    .join("\n");
}

enabled = defaultEnabled();
if (enabled) loadPersisted();
