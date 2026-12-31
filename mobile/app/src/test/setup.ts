import { vi } from "vitest";

/**
 * The `uni` global this app calls (storage, toast, navigation, SoterAuthentication, payment)
 * does not exist outside a compiled platform. Tests install this in-memory stand-in and can
 * inspect it through `__uniTest`.
 */
const storage = new Map<string, unknown>();

const uni = {
  request: vi.fn(),
  showToast: vi.fn(),
  showActionSheet: vi.fn(),
  showModal: vi.fn(),
  navigateTo: vi.fn(),
  reLaunch: vi.fn(),
  stopPullDownRefresh: vi.fn(),
  checkIsSupportSoterAuthentication: vi.fn(),
  startSoterAuthentication: vi.fn(),
  requestPayment: vi.fn(),
  setClipboardData: vi.fn(),
  getSystemInfoSync: vi.fn(() => ({ platform: "devtools", model: "" })),
  getStorageSync: (key: string) => storage.get(key),
  setStorageSync: (key: string, value: unknown) => void storage.set(key, value),
  removeStorageSync: (key: string) => void storage.delete(key),
};

(globalThis as Record<string, unknown>).uni = uni;
(globalThis as Record<string, unknown>).__uniTest = { storage, uni };
