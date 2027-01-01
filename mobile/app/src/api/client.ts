import {
  ensureDeviceIdentity,
  fingerprintOf,
  resolveStableSignal,
  type DevicePlatform,
} from "@/device/identity";
import { finishRequestLog, startRequestLog } from "@/api/requestLog";
import type { BootstrapPayload, PayChannel, RechargeResult } from "@/types";

/**
 * Thin client for the ceoSaas user surface (`/mobile/api/*`). The app never touches the
 * machine/RPC/admin planes (design document §4.1), and every business rule lives in the
 * cloud: this file only moves bytes and keeps a token.
 */

// 唯一生产入口：移动端自建 Pages 域名的 `/mobile/api` 子路径（Pages Function 经 Service
// Binding 转发到 ceosaas-mobile-api Worker，由它把 `/mobile/api/*` 重写为上游 `/api/*`）。
// VITE_API_BASE 仅用于本地/临时联调覆盖。
const DEFAULT_BASE = "https://ceobuddy-mobile.pages.dev/mobile/api";

/** Loopback HTTP is fine for local staging; anything else must be HTTPS. */
function isLoopbackHttp(url: URL): boolean {
  return (
    url.protocol === "http:" &&
    (url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "::1")
  );
}

function resolveApiBase(raw: string): string {
  const trimmed = raw.trim().replace(/\/$/, "");
  if (!trimmed) return DEFAULT_BASE;
  try {
    const url = new URL(trimmed);
    if (url.protocol === "https:" || isLoopbackHttp(url)) return trimmed;
  } catch {
    // fall through
  }
  console.warn("[api] VITE_API_BASE 不是 HTTPS（本地 loopback 除外），已回退到默认生产地址");
  return DEFAULT_BASE;
}

export const API_BASE = resolveApiBase(import.meta.env.VITE_API_BASE ?? DEFAULT_BASE);

const TOKEN_KEY = "ceobuddy.token";
const PHONE_KEY = "ceobuddy.phone";
const FINGERPRINT_KEY = "ceobuddy.fingerprint.enabled";
const DEVICE_ID_KEY = "ceobuddy.device.id";
const DEVICE_TOKEN_KEY = "ceobuddy.device.token";
const DEVICE_REGISTERED_AT_KEY = "ceobuddy.device.registered-at";

/** Refresh cadence for the 30-day device token; 7 days leaves margin for clock skew/offline. */
const DEVICE_TOKEN_REFRESH_MS = 7 * 24 * 60 * 60 * 1000;

export const storage = {
  getToken: (): string => uni.getStorageSync(TOKEN_KEY) ?? "",
  setToken: (token: string) => uni.setStorageSync(TOKEN_KEY, token),
  clearToken: () => uni.removeStorageSync(TOKEN_KEY),
  getPhone: (): string => uni.getStorageSync(PHONE_KEY) ?? "",
  setPhone: (phone: string) => uni.setStorageSync(PHONE_KEY, phone),
  isFingerprintEnabled: (): boolean => uni.getStorageSync(FINGERPRINT_KEY) === true,
  setFingerprintEnabled: (on: boolean) => uni.setStorageSync(FINGERPRINT_KEY, on),
  getDeviceId: (): string => {
    const raw = uni.getStorageSync(DEVICE_ID_KEY);
    return typeof raw === "string" ? raw : "";
  },
  setDeviceId: (id: string) => uni.setStorageSync(DEVICE_ID_KEY, id),
  clearDeviceId: () => uni.removeStorageSync(DEVICE_ID_KEY),
  getDeviceToken: (): string => {
    const raw = uni.getStorageSync(DEVICE_TOKEN_KEY);
    return typeof raw === "string" ? raw : "";
  },
  setDeviceToken: (token: string) => uni.setStorageSync(DEVICE_TOKEN_KEY, token),
  clearDeviceToken: () => uni.removeStorageSync(DEVICE_TOKEN_KEY),
  getDeviceRegisteredAt: (): number => {
    const raw = uni.getStorageSync(DEVICE_REGISTERED_AT_KEY);
    return typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
  },
  setDeviceRegisteredAt: (at: number) => uni.setStorageSync(DEVICE_REGISTERED_AT_KEY, at),
  clearDeviceCredentials: () => {
    uni.removeStorageSync(DEVICE_ID_KEY);
    uni.removeStorageSync(DEVICE_TOKEN_KEY);
    uni.removeStorageSync(DEVICE_REGISTERED_AT_KEY);
  },
};

export class AuthRequiredError extends Error {
  constructor() {
    super("该操作需要先绑定身份");
    this.name = "AuthRequiredError";
  }
}

/** HTTP answer the caller may need to branch on (409 device conflict, 401, ...). */
export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

interface RequestOptions {
  method?: "GET" | "POST";
  data?: Record<string, unknown>;
  /** Extra attempts after a transport-level failure (no response at all). Default 0. */
  retry?: number;
}

/** Distinguishes "nothing came back" from an HTTP error status, so retries stay surgical. */
class NetworkError extends Error {
  constructor() {
    super("网络异常，请稍后重试");
    this.name = "NetworkError";
  }
}

/** Requests that must carry a registered device identity when we have one. */
const DEVICE_BOUND_PATHS = new Set(["/auth/bind", "/auth/sso"]);

function requestHeaders(path: string, token: string): Record<string, string> {
  const header: Record<string, string> = { "Content-Type": "application/json" };
  if (token) header.Authorization = `Bearer ${token}`;
  if (token || DEVICE_BOUND_PATHS.has(path)) {
    const deviceId = storage.getDeviceId();
    const deviceToken = storage.getDeviceToken();
    // The cloud treats X-Device-* as a pair; sending half would be an automatic 400.
    if (deviceId && deviceToken) {
      header["X-Device-Id"] = deviceId;
      header["X-Device-Token"] = deviceToken;
    }
  }
  return header;
}

function sendOnce<T>(path: string, options: RequestOptions, token: string): Promise<T> {
  const method = options.method ?? "GET";
  const logSeq = startRequestLog(method, path);
  const startedAt = Date.now();
  return new Promise<T>((resolve, reject) => {
    uni.request({
      url: `${API_BASE}${path}`,
      method,
      data: options.data,
      timeout: 15000,
      header: requestHeaders(path, token),
      success: (res) => {
        finishRequestLog(logSeq, res.statusCode, Date.now() - startedAt);
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(res.data as T);
          return;
        }
        if (res.statusCode === 401) {
          // The server states why the session ended ("登录已过期，请重新绑定"); keep its
          // wording when present and fall back to ours otherwise.
          const message = (res.data as { message?: unknown } | undefined)?.message;
          const text = typeof message === "string" ? message : "登录已过期，请到「我的」重新绑定";
          finishRequestLog(logSeq, 401, Date.now() - startedAt, text);
          storage.clearToken();
          reject(new ApiError(401, text));
          return;
        }
        const payload = res.data as { message?: string } | undefined;
        const message = payload?.message || `请求失败（${res.statusCode}）`;
        finishRequestLog(logSeq, res.statusCode, Date.now() - startedAt, message);
        reject(new ApiError(res.statusCode, message));
      },
      fail: () => {
        const message = "网络异常，请稍后重试";
        finishRequestLog(logSeq, null, Date.now() - startedAt, message);
        reject(new NetworkError());
      },
    });
  });
}

/** Concurrent identical GETs share one flight: launch reads the same aggregate from
 * several places at once, and there is no reason to hit the cloud twice. POSTs and finished
 * calls are never coalesced. */
const inFlight = new Map<string, Promise<unknown>>();

export function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  if ((options.method ?? "GET") !== "GET") return send<T>(path, options);
  const existing = inFlight.get(path);
  if (existing) return existing as Promise<T>;
  let flight: Promise<T>;
  flight = send<T>(path, options).finally(() => {
    if (inFlight.get(path) === flight) inFlight.delete(path);
  });
  inFlight.set(path, flight);
  return flight;
}

async function send<T>(path: string, options: RequestOptions): Promise<T> {
  const token = storage.getToken();
  // Bind/SSO needs a device credential baked into the session, and an already-bound session
  // must keep proving it. Registration is idempotent and coalesced, so this is cheap after
  // the first call. A failed registration surfaces here instead of silently degrading the
  // one-device guarantee.
  if (token || (options.method ?? "GET") !== "GET" || DEVICE_BOUND_PATHS.has(path)) {
    await ensureDeviceRegistration();
  }
  const attempts = Math.max(1, 1 + (options.retry ?? 0));
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await sendOnce<T>(path, options, token);
    } catch (error) {
      // Only a dead transport is worth retrying; HTTP statuses and auth errors are answers.
      if (!(error instanceof NetworkError) || attempt === attempts - 1) throw error;
      lastError = error;
    }
  }
  throw lastError;
}

export interface DeviceRegistration {
  deviceId: string;
  deviceToken: string;
  /** True only when the cloud created a record for this fingerprint on this call. */
  created: boolean;
}

interface DeviceRegisterResponse {
  device_id: string;
  device_token: string;
  created: boolean;
}

let deviceFlight: Promise<DeviceRegistration> | null = null;

function deviceModel(): string {
  try {
    const info = uni.getSystemInfoSync() as { model?: unknown };
    if (typeof info.model !== "string") return "";
    return info.model.trim().slice(0, 64);
  } catch {
    return "";
  }
}

/** Registration is idempotent, so one transport retry is safe and helps weak networks. */
async function postDeviceRegister(body: Record<string, unknown>): Promise<DeviceRegisterResponse> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      // Bypass request()/send() on purpose: registration itself must not recurse into the
      // "make sure we are registered" gate.
      return await sendOnce<DeviceRegisterResponse>(
        "/devices/register",
        { method: "POST", data: body },
        "",
      );
    } catch (error) {
      if (!(error instanceof NetworkError) || attempt === 1) throw error;
      lastError = error;
    }
  }
  throw lastError;
}

function saveRegistration(result: DeviceRegisterResponse): DeviceRegistration {
  storage.setDeviceId(result.device_id);
  storage.setDeviceToken(result.device_token);
  storage.setDeviceRegisteredAt(Date.now());
  return {
    deviceId: result.device_id,
    deviceToken: result.device_token,
    created: result.created,
  };
}

async function registerDeviceOnce(force: boolean): Promise<DeviceRegistration> {
  const now = Date.now();
  const storedId = storage.getDeviceId();
  const storedToken = storage.getDeviceToken();
  if (
    !force &&
    storedId &&
    storedToken &&
    now - storage.getDeviceRegisteredAt() < DEVICE_TOKEN_REFRESH_MS
  ) {
    return { deviceId: storedId, deviceToken: storedToken, created: false };
  }

  const identity = await ensureDeviceIdentity();
  const stableSignal = await resolveStableSignal();
  const fingerprint = fingerprintOf(
    identity.localId,
    identity.platform as DevicePlatform,
    stableSignal,
  );
  const body: Record<string, unknown> = { fingerprint, platform: identity.platform };
  const model = deviceModel();
  if (model) body.model = model;
  if (storedId) body.device_id = storedId;

  try {
    return saveRegistration(await postDeviceRegister(body));
  } catch (error) {
    // The local id survived but the fingerprint changed (or a stale id was restored from an
    // anchor). Re-signing without the conflicting id lets the cloud re-associate by fingerprint.
    if (error instanceof ApiError && error.status === 409 && storedId) {
      storage.clearDeviceId();
      storage.clearDeviceToken();
      const retryBody = { ...body } as Record<string, unknown>;
      delete retryBody.device_id;
      return saveRegistration(await postDeviceRegister(retryBody));
    }
    throw error;
  }
}

/**
 * Ensure this install has a cloud device credential, coalescing concurrent callers. The
 * fingerprint depends only on Android OAID when available, so a reinstall resolves to the
 * same server record even when every app-local key was wiped.
 */
export function ensureDeviceRegistration(force = false): Promise<DeviceRegistration> {
  if (deviceFlight) return deviceFlight;
  deviceFlight = registerDeviceOnce(force).finally(() => {
    deviceFlight = null;
  });
  return deviceFlight;
}

/** Fire-and-forget launch hook: never let a device-registration problem block first paint. */
export function prepareDeviceRegistration(): void {
  void ensureDeviceRegistration().catch(() => {
    // The next bind/protected request retries; guests are unaffected either way.
  });
}

/** One aggregate read at launch: organizations, enabled capabilities, summaries, wallet. */
export function fetchBootstrap(): Promise<BootstrapPayload> {
  // The launch read is the one place a single dropped connection should heal itself: a guest
  // landing on a weak network still gets the catalog instead of a spinner that never ends.
  return request<BootstrapPayload>("/mobile/bootstrap", { retry: 1 });
}

export interface BindResult {
  token: string;
}

/** Phone + SMS code. Mirrors the IM binding flow; the cloud decides what a code means. */
export function bindPhone(phone: string, code: string): Promise<BindResult> {
  return request<BindResult>("/auth/bind", { method: "POST", data: { phone, code } });
}

/** SSO one-tap. `provider` 由云端 SSO 目录命名；`phone` 必填——云端按手机号归一到同一个人，
 *  否则会造出与手机号并行的第二套身份（一个自然人一份档案）。 */
export function bindSso(provider: string, phone: string): Promise<BindResult> {
  return request<BindResult>("/auth/sso", { method: "POST", data: { provider, phone } });
}

/** The cloud mints an 8-digit code the owner can share; the recipient redeems it via `joinByCode`. */
export function generateBindingCode(): Promise<{ code: string }> {
  return request("/binding_codes", { method: "POST" });
}

/** Redeem someone else's 8-digit code from 「我的」's invite-code card. */
export function joinByCode(
  code: string,
  name?: string,
): Promise<{ organizations: { id: string; name: string; status: string }[] }> {
  return request("/organizations/join", {
    method: "POST",
    data: name ? { code, name } : { code },
  });
}

/** 切换当前组织：服务端写 members.current_tenant_id，本地不做第二份归属。 */
export function switchOrganization(tenantId: string): Promise<{
  current_org_id: string;
  organizations: { id: string; name: string; role?: string; status?: string }[];
}> {
  return request("/organizations/switch", { method: "POST", data: { tenant_id: tenantId } });
}

export function enableCapability(capabilityId: string, enabled: boolean): Promise<{ ok: boolean }> {
  return request("/tenant_capabilities", {
    method: "POST",
    data: { capability_id: capabilityId, enabled },
  });
}

export function recharge(amountFen: number, channel: PayChannel): Promise<RechargeResult> {
  return request<RechargeResult>("/pay/recharge", {
    method: "POST",
    data: { amount_fen: amountFen, channel },
  });
}

export function queryOrder(orderNo: string): Promise<{ paid: boolean }> {
  return request(`/pay/orders/${encodeURIComponent(orderNo)}`);
}
