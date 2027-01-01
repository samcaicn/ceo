import { beforeEach, describe, expect, it } from "vitest";

import type { BootstrapPayload, Capability } from "@/types";
import { useSessionStore } from "@/store/session";
import { forgetDeviceIdentityCache, setSecureAnchor } from "@/device/identity";
import {
  lastRequest,
  primeDeviceCredentials,
  resetUniStub,
  routeRequests,
  uniStub,
} from "@/test/helpers";

const store = useSessionStore();

function payload(overrides?: Partial<BootstrapPayload>): BootstrapPayload {
  return {
    organizations: [
      { id: "org-a", name: "醇香酒业", role: "owner", status: "active" },
      { id: "org-b", name: "第二组织", role: "member", status: "active" },
    ],
    currentOrgId: "org-a",
    capabilities: [
      { id: "marketing", name: "营销能力", category: "增长", description: "选题到复盘" },
      { id: "service", name: "客服能力", category: "服务", description: "接待到工单" },
    ],
    wallet: { remaining_msgs: 1000, limit_msgs: 2000, used_msgs: 1000 },
    ...overrides,
  };
}

function capability(id: string, enabled?: boolean): Capability {
  return { id, name: `能力 ${id}`, category: "增长", description: "说明", enabled };
}

beforeEach(() => {
  resetUniStub();
  forgetDeviceIdentityCache();
  setSecureAnchor(null);
  primeDeviceCredentials();
  const state = store.state;
  state.bootstrapped = false;
  state.offline = false;
  state.token = "";
  state.phone = "";
  state.organizations = [];
  state.currentOrgId = "";
  state.capabilities = [];
  state.wallet = { remaining_msgs: 0, limit_msgs: 0, used_msgs: 0 };
  state.fingerprintEnabled = false;
});

describe("bootstrap", () => {
  it("远端成功时应用组织与钱包", async () => {
    const remote = payload({
      wallet: { remaining_msgs: 1200, limit_msgs: 20000, used_msgs: 18800 },
    });
    routeRequests([{ url: "/mobile/bootstrap", data: remote }]);

    await store.bootstrap();

    expect(store.state.offline).toBe(false);
    expect(store.state.bootstrapped).toBe(true);
    expect(store.state.currentOrgId).toBe("org-a");
    expect(store.state.organizations.map((org) => org.id)).toEqual(["org-a", "org-b"]);
    expect(store.state.wallet.remaining_msgs).toBe(1200);
    expect(store.state.capabilities.map((item) => item.id)).toEqual(["marketing", "service"]);
  });

  it("读取本地 token、手机号与指纹开关", async () => {
    const stub = uniStub();
    stub.storage.set("ceobuddy.token", "saved-token");
    stub.storage.set("ceobuddy.phone", "13800000000");
    stub.storage.set("ceobuddy.fingerprint.enabled", true);
    routeRequests([{ url: "/mobile/bootstrap", data: payload() }]);

    await store.bootstrap();

    expect(store.state.token).toBe("saved-token");
    expect(store.state.phone).toBe("13800000000");
    expect(store.state.fingerprintEnabled).toBe(true);
  });

  it("远端不可达时回落到演示目录，且仍可浏览", async () => {
    routeRequests([{ url: "/mobile/bootstrap", fail: true }]);

    await store.bootstrap();

    expect(store.state.bootstrapped).toBe(true);
    expect(store.state.offline).toBe(true);
    expect(store.state.capabilities.length).toBeGreaterThan(0);
    expect(store.state.capabilities.map((item) => item.id)).toContain("marketing");
  });

  it("当前组织与能力开通一律以云端为准，本地不做第二份归属", async () => {
    uniStub().storage.set("ceobuddy.org.id", "org-b");
    uniStub().storage.set("ceobuddy.demo.enabled", ["service"]);
    const remote = payload({
      capabilities: [capability("marketing", false), capability("service", false)],
    });
    routeRequests([{ url: "/mobile/bootstrap", data: remote }]);

    await store.bootstrap();

    expect(store.state.currentOrgId).toBe("org-a");
    expect(store.state.capabilities.find((item) => item.id === "service")?.enabled).toBe(false);
  });

  it("并发的 bootstrap 共享同一次请求", async () => {
    routeRequests([{ url: "/mobile/bootstrap", data: payload() }]);
    await Promise.all([store.bootstrap(), store.bootstrap(), store.bootstrap()]);
    expect(uniStub().uni.request).toHaveBeenCalledTimes(1);
  });

  it("离线时优先展示上次成功的数据，而不是演示目录", async () => {
    const remote = payload({
      wallet: { remaining_msgs: 1200, limit_msgs: 20000, used_msgs: 18800 },
    });
    routeRequests([{ url: "/mobile/bootstrap", data: remote }]);
    await store.bootstrap();

    const req = uniStub().uni.request;
    req.mockReset();
    req.mockImplementation((options) => options.fail?.());
    await store.bootstrap();

    expect(store.state.offline).toBe(true);
    expect(store.state.wallet.remaining_msgs).toBe(1200);
    expect(store.state.capabilities.map((item) => item.id)).toEqual(["marketing", "service"]);
  });
});

describe("switchOrganization", () => {
  beforeEach(async () => {
    routeRequests([{ url: "/mobile/bootstrap", data: payload() }]);
    await store.bootstrap();
  });

  it("切换成功后以服务端返回为准，并提示", async () => {
    routeRequests([
      {
        url: "/organizations/switch",
        data: { current_org_id: "org-b", organizations: [{ id: "org-b", name: "第二组织" }] },
      },
    ]);

    const before = uniStub().uni.request.mock.calls.length;

    await expect(store.switchOrganization("org-b")).resolves.toBe(true);

    expect(store.state.currentOrgId).toBe("org-b");
    expect(uniStub().uni.request.mock.calls.length).toBe(before + 1);
    expect(lastRequest().method).toBe("POST");
    expect(lastRequest().url).toContain("/organizations/switch");
    expect(lastRequest().data).toEqual({ tenant_id: "org-b" });
    expect(uniStub().uni.showToast).toHaveBeenCalledWith({ title: "已切换组织", icon: "none" });
  });

  it("未知组织不发请求、不改状态", async () => {
    const before = uniStub().uni.request.mock.calls.length;

    await expect(store.switchOrganization("org-nope")).resolves.toBe(false);

    expect(store.state.currentOrgId).toBe("org-a");
    expect(uniStub().uni.request.mock.calls.length).toBe(before);
  });

  it("服务端拒绝时保持原组织并提示原因", async () => {
    routeRequests([
      { url: "/organizations/switch", status: 403, data: { message: "无权切换到该组织" } },
    ]);

    await expect(store.switchOrganization("org-b")).resolves.toBe(false);

    expect(store.state.currentOrgId).toBe("org-a");
    expect(uniStub().uni.showToast).toHaveBeenCalledWith({
      title: "无权切换到该组织",
      icon: "none",
    });
  });
});

describe("toggleCapability", () => {
  it("未登录时拒绝且不发起请求", async () => {
    const item = capability("marketing", false);

    const result = await store.toggleCapability(item, true);

    expect(result).toBe(false);
    expect(item.enabled).toBe(false);
    expect(uniStub().uni.request).not.toHaveBeenCalled();
    expect(uniStub().uni.showToast).toHaveBeenCalledWith(
      expect.objectContaining({ title: expect.stringContaining("绑定身份") }),
    );
  });

  it("开通成功后更新本地开关并提示（不写本地覆盖标记）", async () => {
    store.state.token = "tok-1";
    const item = capability("marketing", false);
    routeRequests([{ url: "/tenant_capabilities", data: { ok: true } }]);

    const result = await store.toggleCapability(item, true);

    expect(result).toBe(true);
    expect(item.enabled).toBe(true);
    expect(lastRequest().method).toBe("POST");
    expect(lastRequest().data).toEqual({ capability_id: "marketing", enabled: true });
    expect(uniStub().storage.has("ceobuddy.demo.enabled")).toBe(false);
    expect(uniStub().uni.showToast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "已开通" }),
    );
  });

  it("关闭成功时同步本地开关", async () => {
    store.state.token = "tok-1";
    const item = capability("marketing", true);
    routeRequests([{ url: "/tenant_capabilities", data: { ok: true } }]);

    const result = await store.toggleCapability(item, false);

    expect(result).toBe(true);
    expect(item.enabled).toBe(false);
    expect(lastRequest().data).toEqual({ capability_id: "marketing", enabled: false });
    expect(uniStub().uni.showToast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "已关闭" }),
    );
  });

  it("失败时回滚状态并提示服务端原因", async () => {
    store.state.token = "tok-1";
    const item = capability("marketing", true);
    routeRequests([{ url: "/tenant_capabilities", status: 400, data: { message: "额度不足" } }]);

    const result = await store.toggleCapability(item, false);

    expect(result).toBe(false);
    expect(item.enabled).toBe(true);
    expect(uniStub().uni.showToast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "额度不足" }),
    );
  });
});

describe("bindWithPhone / signOut", () => {
  it("绑定成功后写入 token 与手机号并重新拉取数据", async () => {
    routeRequests([
      { url: "/auth/bind", data: { token: "fresh-token" } },
      { url: "/mobile/bootstrap", data: payload() },
    ]);

    await store.bindWithPhone("13800000000", "123456");

    expect(uniStub().storage.get("ceobuddy.token")).toBe("fresh-token");
    expect(uniStub().storage.get("ceobuddy.phone")).toBe("13800000000");
    expect(store.state.token).toBe("fresh-token");
    expect(store.state.phone).toBe("13800000000");
    expect(store.state.bootstrapped).toBe(true);
    // Binding pulled fresh cloud data, so the hall must stop showing the offline banner.
    expect(store.state.offline).toBe(false);
    expect(uniStub().uni.showToast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "绑定成功" }),
    );
  });

  it("退出后清除登录态与指纹开关，能力大厅仍可浏览", () => {
    store.state.token = "tok-1";
    store.state.phone = "13800000000";
    store.state.fingerprintEnabled = true;
    uniStub().storage.set("ceobuddy.token", "tok-1");
    uniStub().storage.set("ceobuddy.fingerprint.enabled", true);

    store.signOut();

    expect(uniStub().storage.get("ceobuddy.token")).toBeUndefined();
    expect(uniStub().storage.get("ceobuddy.fingerprint.enabled")).toBe(false);
    expect(store.state.token).toBe("");
    expect(store.state.phone).toBe("");
    expect(store.state.fingerprintEnabled).toBe(false);
    expect(uniStub().uni.showToast).toHaveBeenCalledWith(
      expect.objectContaining({ title: expect.stringContaining("已退出") }),
    );
  });
});

describe("unlockWithBiometrics", () => {
  it("设备无生物识别模式时不发起验证，返回 false", async () => {
    uniStub().uni.checkIsSupportSoterAuthentication.mockImplementation((options) =>
      options.success?.({ supportMode: [] }),
    );

    await expect(store.unlockWithBiometrics()).resolves.toBe(false);
    expect(uniStub().uni.startSoterAuthentication).not.toHaveBeenCalled();
  });

  it("支持指纹时按支持的模式发起验证", async () => {
    uniStub().uni.checkIsSupportSoterAuthentication.mockImplementation((options) =>
      options.success?.({ supportMode: ["finger"] }),
    );
    uniStub().uni.startSoterAuthentication.mockImplementation((options) => {
      expect(options.requestAuthModes).toEqual(["finger"]);
      expect(options.challenge).toBe("ceobuddy");
      options.success?.();
    });

    await expect(store.unlockWithBiometrics()).resolves.toBe(true);
  });

  it("检测或验证失败都返回 false，不谎报成功", async () => {
    uniStub().uni.checkIsSupportSoterAuthentication.mockImplementation((options) =>
      options.fail?.(),
    );
    await expect(store.unlockWithBiometrics()).resolves.toBe(false);

    uniStub().uni.checkIsSupportSoterAuthentication.mockReset();
    uniStub().uni.checkIsSupportSoterAuthentication.mockImplementation((options) =>
      options.success?.({ supportMode: ["finger"] }),
    );
    uniStub().uni.startSoterAuthentication.mockImplementation((options) => options.fail?.());
    await expect(store.unlockWithBiometrics()).resolves.toBe(false);
  });
});
