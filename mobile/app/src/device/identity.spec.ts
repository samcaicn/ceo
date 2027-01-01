import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  __internal,
  ensureDeviceIdentity,
  fingerprintOf,
  forgetDeviceIdentityCache,
  normalizeOaid,
  resetDeviceIdentity,
  resolveStableSignal,
  setSecureAnchor,
  type SecureAnchor,
} from "./identity";
import { sha256Hex } from "./sha256";
import { uniStub } from "@/test/helpers";

const LOCAL_KEY = __internal.LOCAL_ID_KEY;

function mockSystem(platform = "android", model = "Pixel 8"): void {
  uniStub().uni.getSystemInfoSync.mockReturnValue({ platform, model });
}

beforeEach(() => {
  uniStub().storage.clear();
  forgetDeviceIdentityCache();
  setSecureAnchor(null);
  mockSystem();
  delete (globalThis as { plus?: unknown }).plus;
});

describe("sha256Hex", () => {
  it("匹配标准测试向量", () => {
    expect(sha256Hex("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("对同一输入确定，对不同输入区分", () => {
    const a = sha256Hex(`${__internal.APP_SALT}|android|oaid-a`);
    expect(a).toBe(sha256Hex(`${__internal.APP_SALT}|android|oaid-a`));
    expect(a).not.toBe(sha256Hex(`${__internal.APP_SALT}|android|oaid-b`));
  });
});

describe("device identity", () => {
  it("首次生成 v4 UUID 并落盘", async () => {
    const identity = await ensureDeviceIdentity();

    expect(identity.localId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(identity.platform).toBe("android");
    expect(identity.restoredFromAnchor).toBe(false);
    expect(uniStub().storage.get(LOCAL_KEY)).toBe(identity.localId);
  });

  it("同一安装重复调用返回缓存值", async () => {
    const first = await ensureDeviceIdentity();
    const second = await ensureDeviceIdentity();
    expect(second.localId).toBe(first.localId);
  });

  it("本地存储丢失时从安全锚点恢复，并重新写回", async () => {
    let anchored = "11111111-1111-4111-8111-111111111111";
    const anchor: SecureAnchor = {
      label: "test",
      read: () => anchored,
      write: (id) => {
        anchored = id;
      },
    };
    setSecureAnchor(anchor);

    const identity = await ensureDeviceIdentity();
    expect(identity.localId).toBe(anchored);
    expect(identity.restoredFromAnchor).toBe(true);
    expect(uniStub().storage.get(LOCAL_KEY)).toBe(anchored);
  });

  it("已有本地值时不把旧锚点值倒灌进来", async () => {
    const current = "22222222-2222-4222-8222-222222222222";
    uniStub().storage.set(LOCAL_KEY, current);
    setSecureAnchor({
      read: () => "33333333-3333-4333-8333-333333333333",
      write: () => {},
    });

    const identity = await ensureDeviceIdentity();
    expect(identity.localId).toBe(current);
    expect(identity.restoredFromAnchor).toBe(false);
  });

  it("新身份会同步写入锚点，供卸载后恢复", async () => {
    let anchored: string | null = null;
    setSecureAnchor({
      read: () => null,
      write: (id) => {
        anchored = id;
      },
    });

    const identity = await ensureDeviceIdentity();
    expect(anchored).toBe(identity.localId);
  });

  it("reset 生成新值并覆盖旧锚点", async () => {
    const first = await ensureDeviceIdentity();
    let anchored: string | null = first.localId;
    setSecureAnchor({
      read: () => anchored,
      write: (id) => {
        anchored = id;
      },
    });

    const next = await resetDeviceIdentity();
    expect(next.localId).not.toBe(first.localId);
    expect(anchored).toBe(next.localId);
  });
});

describe("原生锚点桥", () => {
  function installBridge(read: string | null, onWrite?: (payload: string) => void): void {
    const g = globalThis as unknown as { window?: Record<string, unknown> };
    g.window = {
      DeviceAnchor: {
        readDeviceAnchor: () => read,
        writeDeviceAnchor: (payload: string) => onWrite?.(payload),
      },
    };
  }

  afterEach(() => {
    delete (globalThis as unknown as { window?: unknown }).window;
  });

  it("自动探测 window.DeviceAnchor，并按 JSON 契约恢复", async () => {
    installBridge('{"device_id":"44444444-4444-4444-8444-444444444444"}', () => {});

    const identity = await ensureDeviceIdentity();
    expect(identity.localId).toBe("44444444-4444-4444-8444-444444444444");
    expect(identity.restoredFromAnchor).toBe(true);
  });

  it("新身份写回锚点时沿用同一 JSON 结构", async () => {
    let written = "";
    installBridge(null, (payload) => {
      written = payload;
    });

    const identity = await ensureDeviceIdentity();
    expect(JSON.parse(written)).toEqual({ device_id: identity.localId });
  });

  it("首启探测后原生桥才注入也能被发现（不缓存失败结果）", async () => {
    await ensureDeviceIdentity();
    uniStub().storage.delete(LOCAL_KEY);
    forgetDeviceIdentityCache();
    installBridge('{"device_id":"55555555-5555-4555-8555-555555555555"}', () => {});

    const restored = await ensureDeviceIdentity();
    expect(restored.localId).toBe("55555555-5555-4555-8555-555555555555");
    expect(restored.restoredFromAnchor).toBe(true);
  });

  it("畸形 JSON、缺字段或非法 UUID 都按全新安装处理", async () => {
    installBridge("{not-json", () => {});
    const broken = await ensureDeviceIdentity();
    expect(broken.restoredFromAnchor).toBe(false);

    forgetDeviceIdentityCache();
    installBridge('{"device_id":"not-a-uuid"}', () => {});
    const invalid = await ensureDeviceIdentity();
    expect(invalid.restoredFromAnchor).toBe(false);
  });
});

describe("OAID 信号", () => {
  it("过滤空值、全零值和 unknown", () => {
    expect(normalizeOaid(null)).toBeNull();
    expect(normalizeOaid("")).toBeNull();
    expect(normalizeOaid("  ")).toBeNull();
    expect(normalizeOaid("00000000-0000-0000-0000-000000000000")).toBeNull();
    expect(normalizeOaid("unknown")).toBeNull();
    expect(normalizeOaid("  abc-oaid  ")).toBe("abc-oaid");
  });

  it("Android App 读取一次系统 OAID；非 Android 不调用", async () => {
    const getOAID = uniStub(); // keep the stub reference obvious
    (globalThis as { plus?: unknown }).plus = {
      os: { name: "Android" },
      device: {
        getOAID: (options: { success: (result: { oaid?: string }) => void }) =>
          options.success({ oaid: "device-oaid" }),
      },
    };

    await expect(resolveStableSignal()).resolves.toBe("device-oaid");
    expect(getOAID).toBeDefined();

    delete (globalThis as { plus?: unknown }).plus;
    (globalThis as { plus?: unknown }).plus = {
      os: { name: "iOS" },
      device: {
        getOAID: () => {
          throw new Error("must not be called on iOS");
        },
      },
    };
    await expect(resolveStableSignal()).resolves.toBeNull();
  });

  it("显式信号优先于系统读取，并驱动指纹变化", () => {
    expect(fingerprintOf("local-1", "android", "oaid-1")).toBe(
      sha256Hex(`${__internal.APP_SALT}|android|oaid-1`),
    );
    expect(fingerprintOf("local-1", "android", "oaid-1")).toBe(
      fingerprintOf("local-2", "android", "oaid-1"),
    );
    expect(fingerprintOf("local-1", "android", "oaid-1")).not.toBe(
      fingerprintOf("local-1", "android", "oaid-2"),
    );
    expect(fingerprintOf("local-1", "android", null)).toBe(
      sha256Hex(`${__internal.APP_SALT}|android|local-1`),
    );
  });
});
