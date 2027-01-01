import { vi } from "vitest";

/** The subset of the `uni` global the app actually calls, as installed by `./setup.ts`. */
export type MockFn = ReturnType<typeof vi.fn>;

export interface RequestOptionsLike {
  url?: string;
  method?: string;
  data?: unknown;
  header?: Record<string, string>;
  success?: (res: { statusCode: number; data?: unknown }) => void;
  fail?: () => void;
}

interface UniStub {
  storage: Map<string, unknown>;
  uni: {
    request: MockFn;
    showToast: MockFn;
    showActionSheet: MockFn;
    showModal: MockFn;
    navigateTo: MockFn;
    reLaunch: MockFn;
    stopPullDownRefresh: MockFn;
    checkIsSupportSoterAuthentication: MockFn;
    startSoterAuthentication: MockFn;
    requestPayment: MockFn;
    setClipboardData: MockFn;
    getSystemInfoSync: MockFn;
  };
}

export function uniStub(): UniStub {
  return (globalThis as unknown as { __uniTest: UniStub }).__uniTest;
}

const UNI_METHODS = [
  "request",
  "showToast",
  "showActionSheet",
  "showModal",
  "navigateTo",
  "reLaunch",
  "stopPullDownRefresh",
  "checkIsSupportSoterAuthentication",
  "startSoterAuthentication",
  "requestPayment",
  "setClipboardData",
  "getSystemInfoSync",
] as const;

/** Clear stored values and call history between tests. */
export function resetUniStub(): void {
  const stub = uniStub();
  stub.storage.clear();
  for (const name of UNI_METHODS) stub.uni[name].mockReset();
}

export interface RouteRule {
  /** Matched against the end of the request URL, so the base address can change freely. */
  url: string;
  status?: number;
  data?: unknown;
  fail?: boolean;
}

/** Route `uni.request` by URL suffix; unmatched URLs fail the way a dead network would. */
export function routeRequests(rules: RouteRule[]): void {
  uniStub().uni.request.mockImplementation((options: RequestOptionsLike) => {
    const hit = rules.find((rule) => options.url?.endsWith(rule.url));
    if (!hit || hit.fail) {
      options.fail?.();
      return;
    }
    options.success?.({ statusCode: hit.status ?? 200, data: hit.data });
  });
}

/** Mark the install as having a fresh cloud device credential so request tests exercise the
 * real endpoint without an intervening `/devices/register` flight. */
export function primeDeviceCredentials(id = "dev_test", token = "mbd1.test"): void {
  const stub = uniStub();
  stub.storage.set("ceobuddy.device.id", id);
  stub.storage.set("ceobuddy.device.token", token);
  stub.storage.set("ceobuddy.device.registered-at", Date.now());
}

export function lastRequest(): RequestOptionsLike {
  const calls = uniStub().uni.request.mock.calls;
  return calls[calls.length - 1][0] as RequestOptionsLike;
}
