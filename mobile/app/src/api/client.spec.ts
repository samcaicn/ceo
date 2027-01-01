import { beforeEach, describe, expect, it } from "vitest";

import * as client from "@/api/client";
import { clearRequestLog, getRequestLog, setRequestLogEnabled } from "@/api/requestLog";
import { forgetDeviceIdentityCache, setSecureAnchor } from "@/device/identity";
import {
  lastRequest,
  primeDeviceCredentials,
  resetUniStub,
  routeRequests,
  uniStub,
} from "@/test/helpers";
import type { RequestOptionsLike } from "@/test/helpers";

describe("client storage", () => {
  beforeEach(resetUniStub);

  it("未写入时返回空值", () => {
    const stub = uniStub();
    expect(client.storage.getToken()).toBe("");
    expect(client.storage.getPhone()).toBe("");
    expect(client.storage.isFingerprintEnabled()).toBe(false);
    expect(stub.storage.size).toBe(0);
  });

  it("读写 token 与手机号", () => {
    client.storage.setToken("tok-1");
    client.storage.setPhone("13800000000");

    expect(client.storage.getToken()).toBe("tok-1");
    expect(client.storage.getPhone()).toBe("13800000000");
    expect(uniStub().storage.get("ceobuddy.token")).toBe("tok-1");
  });

  it("clearToken 移除而不留空串", () => {
    client.storage.setToken("tok-1");
    client.storage.clearToken();
    expect(client.storage.getToken()).toBe("");
    expect(uniStub().storage.has("ceobuddy.token")).toBe(false);
  });

  it("指纹开关只认 true", () => {
    client.storage.setFingerprintEnabled(true);
    expect(client.storage.isFingerprintEnabled()).toBe(true);
    client.storage.setFingerprintEnabled(false);
    expect(client.storage.isFingerprintEnabled()).toBe(false);
  });
});

describe("client request", () => {
  beforeEach(() => {
    resetUniStub();
    primeDeviceCredentials();
  });

  it("拼接基础地址、默认 GET，并携带 token", async () => {
    client.storage.setToken("tok-1");
    routeRequests([{ url: "/mobile/bootstrap", data: { ok: true } }]);

    await expect(client.request("/mobile/bootstrap")).resolves.toEqual({ ok: true });

    const sent = lastRequest();
    expect(sent.url).toBe(`${client.API_BASE}/mobile/bootstrap`);
    expect(sent.method).toBe("GET");
    expect(sent.header?.Authorization).toBe("Bearer tok-1");
  });

  it("无 token 时不发送 Authorization 头", async () => {
    routeRequests([{ url: "/mobile/bootstrap", data: {} }]);
    await client.request("/mobile/bootstrap");
    expect(lastRequest().header?.Authorization).toBeUndefined();
  });

  it("POST 携带请求体", async () => {
    routeRequests([{ url: "/auth/bind", data: { token: "t" } }]);
    await client.bindPhone("13800000000", "123456");
    expect(lastRequest().method).toBe("POST");
    expect(lastRequest().data).toEqual({ phone: "13800000000", code: "123456" });
  });

  it("401 清空 token 并给出统一文案", async () => {
    client.storage.setToken("stale");
    routeRequests([{ url: "/tenant_capabilities", status: 401, data: {} }]);

    await expect(client.enableCapability("marketing", true)).rejects.toThrow("登录已过期");
    expect(client.storage.getToken()).toBe("");
  });

  it("401 优先展示服务端原文", async () => {
    client.storage.setToken("stale");
    routeRequests([
      { url: "/tenant_capabilities", status: 401, data: { message: "登录已过期，请重新绑定" } },
    ]);

    await expect(client.enableCapability("marketing", true)).rejects.toThrow(
      "登录已过期，请重新绑定",
    );
    expect(client.storage.getToken()).toBe("");
  });

  it("其他错误状态优先采用服务端 message", async () => {
    routeRequests([{ url: "/tenant_capabilities", status: 400, data: { message: "额度不足" } }]);
    await expect(client.enableCapability("marketing", true)).rejects.toThrow("额度不足");
  });

  it("网络失败（无响应）归一化为网络异常", async () => {
    routeRequests([{ url: "/mobile/bootstrap", fail: true }]);
    await expect(client.fetchBootstrap()).rejects.toThrow("网络异常");
  });

  it("开发采集开启时自动记录请求结果（不含凭据）", async () => {
    setRequestLogEnabled(true);
    clearRequestLog();
    routeRequests([
      { url: "/tenant_capabilities", status: 401, data: { message: "登录已过期，请重新绑定" } },
    ]);
    client.storage.setToken("secret-token");

    await expect(client.enableCapability("marketing", true)).rejects.toThrow("登录已过期");

    const [entry] = getRequestLog();
    expect(entry).toMatchObject({
      method: "POST",
      path: "/tenant_capabilities",
      status: 401,
      error: "登录已过期，请重新绑定",
    });
    clearRequestLog();
  });

  it("传输失败时按 retry 自动重试，重试成功则正常返回", async () => {
    let attempts = 0;
    uniStub().uni.request.mockImplementation((options: RequestOptionsLike) => {
      attempts += 1;
      if (attempts === 1) {
        options.fail?.();
        return;
      }
      options.success?.({ statusCode: 200, data: { ok: true } });
    });

    await expect(client.request("/mobile/bootstrap", { retry: 1 })).resolves.toEqual({ ok: true });
    expect(attempts).toBe(2);
  });

  it("重试耗尽仍失败时归一化，且不对 HTTP 错误重试", async () => {
    const stub = uniStub();
    stub.uni.request.mockImplementation((options: RequestOptionsLike) => options.fail?.());
    await expect(client.request("/mobile/bootstrap", { retry: 2 })).rejects.toThrow("网络异常");
    expect(stub.uni.request).toHaveBeenCalledTimes(3);

    stub.uni.request.mockReset();
    stub.uni.request.mockImplementation((options: RequestOptionsLike) =>
      options.success?.({ statusCode: 500, data: { message: "服务器开小差" } }),
    );
    await expect(client.request("/mobile/bootstrap", { retry: 2 })).rejects.toThrow("服务器开小差");
    expect(stub.uni.request).toHaveBeenCalledTimes(1);
  });

  it("并发同一路径 GET 合并为一次请求", async () => {
    routeRequests([{ url: "/mobile/bootstrap", data: { ok: true } }]);
    const [a, b] = await Promise.all([
      client.request("/mobile/bootstrap"),
      client.request("/mobile/bootstrap"),
    ]);
    expect(a).toEqual({ ok: true });
    expect(b).toEqual({ ok: true });
    expect(uniStub().uni.request).toHaveBeenCalledTimes(1);
  });

  it("完成后再次请求会重新发出", async () => {
    routeRequests([{ url: "/mobile/bootstrap", data: { ok: true } }]);
    await client.request("/mobile/bootstrap");
    await client.request("/mobile/bootstrap");
    expect(uniStub().uni.request).toHaveBeenCalledTimes(2);
  });

  it("POST 不做并发合并", async () => {
    routeRequests([{ url: "/auth/bind", data: { token: "t" } }]);
    await Promise.all([client.bindPhone("13800000000", "1"), client.bindPhone("13800000000", "2")]);
    expect(uniStub().uni.request).toHaveBeenCalledTimes(2);
  });

  it("生成分享码：POST /binding_codes 并返回云端铸的码", async () => {
    routeRequests([{ url: "/binding_codes", data: { code: "12345678" } }]);

    await expect(client.generateBindingCode()).resolves.toEqual({ code: "12345678" });
    expect(lastRequest().method).toBe("POST");
    expect(lastRequest().url).toBe(`${client.API_BASE}/binding_codes`);
  });

  it("邀请码加入组织：POST /organizations/join 携带 code", async () => {
    routeRequests([
      {
        url: "/organizations/join",
        data: { organizations: [{ id: "org-x", name: "新组织", status: "active" }] },
      },
    ]);

    const result = await client.joinByCode("12345678");

    expect(result.organizations[0].name).toBe("新组织");
    expect(lastRequest().method).toBe("POST");
    expect(lastRequest().data).toEqual({ code: "12345678" });
  });

  it("切换组织：POST /organizations/switch 携带 tenant_id", async () => {
    routeRequests([
      {
        url: "/organizations/switch",
        data: { current_org_id: "org-b", organizations: [{ id: "org-b", name: "第二组织" }] },
      },
    ]);

    await expect(client.switchOrganization("org-b")).resolves.toMatchObject({
      current_org_id: "org-b",
    });
    expect(lastRequest().method).toBe("POST");
    expect(lastRequest().url).toBe(`${client.API_BASE}/organizations/switch`);
    expect(lastRequest().data).toEqual({ tenant_id: "org-b" });
  });

  it("SSO 绑定必带手机号（云端按手机号归一身份）", async () => {
    routeRequests([{ url: "/auth/sso", data: { token: "tok-sso" } }]);

    await client.bindSso("wechat", "13800000000");

    expect(lastRequest().method).toBe("POST");
    expect(lastRequest().data).toEqual({ provider: "wechat", phone: "13800000000" });
  });
});

describe("设备身份注册（R0）", () => {
  beforeEach(() => {
    resetUniStub();
    forgetDeviceIdentityCache();
    setSecureAnchor(null);
    uniStub().uni.getSystemInfoSync.mockReturnValue({ platform: "android", model: "Pixel 8" });
  });

  it("设备凭证未写入时为空，注册时间戳为 0", () => {
    expect(client.storage.getDeviceId()).toBe("");
    expect(client.storage.getDeviceToken()).toBe("");
    expect(client.storage.getDeviceRegisteredAt()).toBe(0);
  });

  it("启动注册：POST /devices/register，云端 device_id/token 落盘", async () => {
    routeRequests([
      {
        url: "/devices/register",
        data: { device_id: "dev_cloud", device_token: "mbd1.x", created: true },
      },
    ]);

    const result = await client.ensureDeviceRegistration();

    expect(result).toEqual({ deviceId: "dev_cloud", deviceToken: "mbd1.x", created: true });
    expect(client.storage.getDeviceId()).toBe("dev_cloud");
    expect(client.storage.getDeviceToken()).toBe("mbd1.x");
    expect(client.storage.getDeviceRegisteredAt()).toBeGreaterThan(0);

    const sent = lastRequest();
    expect(sent.method).toBe("POST");
    expect(sent.url).toBe(`${client.API_BASE}/devices/register`);
    expect(typeof (sent.data as Record<string, unknown>).fingerprint).toBe("string");
    expect((sent.data as Record<string, unknown>).platform).toBe("android");
    expect((sent.data as Record<string, unknown>).model).toBe("Pixel 8");
    // 注册请求本身不带设备头；此时还没有凭证。
    expect(sent.header?.["X-Device-Id"]).toBeUndefined();
  });

  it("7 天内已有凭证时复用，不重复注册", async () => {
    client.storage.setDeviceId("dev_cached");
    client.storage.setDeviceToken("mbd1.cached");
    client.storage.setDeviceRegisteredAt(Date.now());

    await expect(client.ensureDeviceRegistration()).resolves.toEqual({
      deviceId: "dev_cached",
      deviceToken: "mbd1.cached",
      created: false,
    });
    expect(uniStub().uni.request).not.toHaveBeenCalled();
  });

  it("已绑定会话的请求携带同一设备头", async () => {
    client.storage.setDeviceId("dev_auth");
    client.storage.setDeviceToken("mbd1.auth");
    client.storage.setDeviceRegisteredAt(Date.now());
    client.storage.setToken("tok-auth");
    routeRequests([{ url: "/tenant_capabilities", data: { ok: true } }]);

    await client.enableCapability("marketing", true);

    expect(lastRequest().header?.Authorization).toBe("Bearer tok-auth");
    expect(lastRequest().header?.["X-Device-Id"]).toBe("dev_auth");
    expect(lastRequest().header?.["X-Device-Token"]).toBe("mbd1.auth");
  });

  it("绑定请求即使无 token 也先注册并携带设备头", async () => {
    routeRequests([
      {
        url: "/devices/register",
        data: { device_id: "dev_bind", device_token: "mbd1.bind", created: true },
      },
      { url: "/auth/bind", data: { token: "tok-new" } },
    ]);

    await client.bindPhone("13800000000", "123456");

    const sent = lastRequest();
    expect(sent.url).toBe(`${client.API_BASE}/auth/bind`);
    expect(sent.header?.Authorization).toBeUndefined();
    expect(sent.header?.["X-Device-Id"]).toBe("dev_bind");
    expect(sent.header?.["X-Device-Token"]).toBe("mbd1.bind");
  });

  it("409 冲突：清掉旧 id 后按指纹重新签到，恢复云端原设备", async () => {
    client.storage.setDeviceId("dev_stale");
    client.storage.setDeviceToken("mbd1.stale");
    let calls = 0;
    const bodies: Array<Record<string, unknown>> = [];
    uniStub().uni.request.mockImplementation((options: RequestOptionsLike) => {
      calls += 1;
      const data = options.data as Record<string, unknown>;
      bodies.push(data);
      if (calls === 1) {
        options.success?.({ statusCode: 409, data: { message: "设备标识冲突" } });
        return;
      }
      options.success?.({
        statusCode: 200,
        data: { device_id: "dev_original", device_token: "mbd1.recovered", created: false },
      });
    });

    await expect(client.ensureDeviceRegistration(true)).resolves.toMatchObject({
      deviceId: "dev_original",
      created: false,
    });

    expect(calls).toBe(2);
    expect(bodies[0]).toMatchObject({ device_id: "dev_stale" });
    expect(bodies[1]).not.toHaveProperty("device_id");
    expect(client.storage.getDeviceId()).toBe("dev_original");
  });
});
