import { beforeEach, describe, expect, it } from "vitest";

import type { BootstrapPayload, Capability } from "@/types";
import { useSessionStore } from "@/store/session";
import { forgetDeviceIdentityCache, setSecureAnchor } from "@/device/identity";
import { primeDeviceCredentials, resetUniStub, routeRequests, uniStub } from "@/test/helpers";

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
    wallet: { balanceFen: 1000, todayRemainingFen: 500 },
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
  state.wallet = { balanceFen: 0, todayRemainingFen: 0 };
  state.fingerprintEnabled = false;
});

describe("bootstrap", () => {
  it("远端成功时应用组织与钱包", async () => {
    const remote = payload({ wallet: { balanceFen: 8800, todayRemainingFen: 1200 } });
    routeRequests([{ url: "/mobile/bootstrap", data: remote }]);

    await store.bootstrap();

    expect(store.state.offline).toBe(false);
    expect(store.state.bootstrapped).toBe(true);
    expect(store.state.currentOrgId).toBe("org-a");
    expect(store.state.organizations.map((org) => org.id)).toEqual(["org-a", "org-b"]);
    expect(store.state.wallet.balanceFen).toBe(8800);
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

  it("记住的组织优先于云端当前组织", async () => {
    uniStub().storage.set("ceobuddy.org.id", "org-b");
    routeRequests([{ url: "/mobile/bootstrap", data: payload() }]);

    await store.bootstrap();

    expect(store.state.currentOrgId).toBe("org-b");
  });

  it("已失效的记住组织被忽略", async () => {
    uniStub().storage.set("ceobuddy.org.id", "org-gone");
    routeRequests([{ url: "/mobile/bootstrap", data: payload() }]);

    await store.bootstrap();

    expect(store.state.currentOrgId).toBe("org-a");
  });

  it("本地演示开启标记覆盖目录默认值", async () => {
    uniStub().storage.set("ceobuddy.demo.enabled", ["service"]);
    const remote = payload({
      capabilities: [capability("marketing", false), capability("service", false)],
    });
    routeRequests([{ url: "/mobile/bootstrap", data: remote }]);

    await store.bootstrap();

    const service = store.state.capabilities.find((item) => item.id === "service");
    const marketing = store.state.capabilities.find((item) => item.id === "marketing");
    expect(service?.enabled).toBe(true);
    expect(marketing?.enabled).toBe(false);
  });

  it("并发的 bootstrap 共享同一次请求", async () => {
    routeRequests([{ url: "/mobile/bootstrap", data: payload() }]);
    await Promise.all([store.bootstrap(), store.bootstrap(), store.bootstrap()]);
    expect(uniStub().uni.request).toHaveBeenCalledTimes(1);
  });

  it("离线时优先展示上次成功的数据，而不是演示目录", async () => {
    const remote = payload({ wallet: { balanceFen: 8800, todayRemainingFen: 1200 } });
    routeRequests([{ url: "/mobile/bootstrap", data: remote }]);
    await store.bootstrap();

    const req = uniStub().uni.request;
    req.mockReset();
    req.mockImplementation((options) => options.fail?.());
    await store.bootstrap();

    expect(store.state.offline).toBe(true);
    expect(store.state.wallet.balanceFen).toBe(8800);
    expect(store.state.capabilities.map((item) => item.id)).toEqual(["marketing", "service"]);
  });
});

describe("switchOrganization", () => {
  beforeEach(async () => {
    routeRequests([{ url: "/mobile/bootstrap", data: payload() }]);
    await store.bootstrap();
  });

  it("切换后写入本地并提示", () => {
    store.switchOrganization("org-b");

    expect(store.state.currentOrgId).toBe("org-b");
    expect(uniStub().storage.get("ceobuddy.org.id")).toBe("org-b");
    expect(uniStub().uni.showToast).toHaveBeenCalledWith({ title: "已切换组织", icon: "none" });
  });

  it("未知组织直接忽略，不写本地", () => {
    store.switchOrganization("org-nope");

    expect(store.state.currentOrgId).toBe("org-a");
    expect(uniStub().storage.has("ceobuddy.org.id")).toBe(false);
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

  it("开通成功后持久化演示标记", async () => {
    store.state.token = "tok-1";
    const item = capability("marketing", false);
    routeRequests([{ url: "/tenant_capabilities", data: { ok: true } }]);

    const result = await store.toggleCapability(item, true);

    expect(result).toBe(true);
    expect(item.enabled).toBe(true);
    expect(uniStub().storage.get("ceobuddy.demo.enabled")).toEqual(["marketing"]);
    expect(uniStub().uni.showToast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "已开通" }),
    );
  });

  it("关闭时移除对应演示标记", async () => {
    store.state.token = "tok-1";
    uniStub().storage.set("ceobuddy.demo.enabled", ["marketing", "service"]);
    const item = capability("marketing", true);
    routeRequests([{ url: "/tenant_capabilities", data: { ok: true } }]);

    const result = await store.toggleCapability(item, false);

    expect(result).toBe(true);
    expect(item.enabled).toBe(false);
    expect(uniStub().storage.get("ceobuddy.demo.enabled")).toEqual(["service"]);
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
