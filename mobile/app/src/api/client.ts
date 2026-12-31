import type { BootstrapPayload, PayChannel, RechargeResult } from "@/types";

/**
 * Thin client for the ceoSaas user surface (`/app/v1/*`). The app never touches the
 * machine/RPC/admin planes (design document §4.1), and every business rule lives in the
 * cloud: this file only moves bytes and keeps a token.
 */

// ceoSaas user surface. Default is the production Cloudflare Pages deployment of
// ceosaas-mobile-api (verified reachable); VITE_API_BASE overrides it for staging.
const DEFAULT_BASE = "https://ceosaas-mobile-api.pages.dev/app/v1";
export const API_BASE = (import.meta.env.VITE_API_BASE ?? DEFAULT_BASE).replace(/\/$/, "");

const TOKEN_KEY = "ceobuddy.token";
const PHONE_KEY = "ceobuddy.phone";
const ORG_KEY = "ceobuddy.org.id";
const FINGERPRINT_KEY = "ceobuddy.fingerprint.enabled";
const DEMO_ENABLED_KEY = "ceobuddy.demo.enabled";

export const storage = {
  getToken: (): string => uni.getStorageSync(TOKEN_KEY) ?? "",
  setToken: (token: string) => uni.setStorageSync(TOKEN_KEY, token),
  clearToken: () => uni.removeStorageSync(TOKEN_KEY),
  getPhone: (): string => uni.getStorageSync(PHONE_KEY) ?? "",
  setPhone: (phone: string) => uni.setStorageSync(PHONE_KEY, phone),
  getOrgId: (): string => uni.getStorageSync(ORG_KEY) ?? "",
  setOrgId: (id: string) => uni.setStorageSync(ORG_KEY, id),
  isFingerprintEnabled: (): boolean => uni.getStorageSync(FINGERPRINT_KEY) === true,
  setFingerprintEnabled: (on: boolean) => uni.setStorageSync(FINGERPRINT_KEY, on),
  getDemoEnabled: (): string[] => (uni.getStorageSync(DEMO_ENABLED_KEY) as string[]) ?? [],
  setDemoEnabled: (ids: string[]) => uni.setStorageSync(DEMO_ENABLED_KEY, ids),
};

export class AuthRequiredError extends Error {
  constructor() {
    super("该操作需要先绑定身份");
    this.name = "AuthRequiredError";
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

function sendOnce<T>(path: string, options: RequestOptions, token: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    uni.request({
      url: `${API_BASE}${path}`,
      method: options.method ?? "GET",
      data: options.data,
      timeout: 15000,
      header: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      success: (res) => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(res.data as T);
          return;
        }
        if (res.statusCode === 401) {
          // The server states why the session ended ("登录已过期，请重新绑定"); keep its
          // wording when present and fall back to ours otherwise.
          const message = (res.data as { message?: unknown } | undefined)?.message;
          storage.clearToken();
          reject(
            new Error(typeof message === "string" ? message : "登录已过期，请到「我的」重新绑定"),
          );
          return;
        }
        const payload = res.data as { message?: string } | undefined;
        reject(new Error(payload?.message || `请求失败（${res.statusCode}）`));
      },
      fail: () => reject(new NetworkError()),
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

/** SSO one-tap. `provider` is whatever the cloud's SSO directory names. */
export function bindSso(provider: string): Promise<BindResult> {
  return request<BindResult>("/auth/sso", { method: "POST", data: { provider } });
}

/** The cloud mints an 8-digit code the owner can share; the recipient redeems it via `joinByCode`. */
export function generateBindingCode(): Promise<{ code: string }> {
  return request("/binding_codes", { method: "POST" });
}

/** Redeem someone else's 8-digit code from 「我的」's invite-code card. */
export function joinByCode(
  code: string,
): Promise<{ organizations: { id: string; name: string; status: string }[] }> {
  return request("/organizations/join", { method: "POST", data: { code } });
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
  return request(`/pay/orders/${orderNo}`);
}
