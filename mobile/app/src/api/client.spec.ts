import { beforeEach, describe, expect, it } from "vitest";

import * as client from "@/api/client";
import { lastRequest, resetUniStub, routeRequests, uniStub } from "@/test/helpers";
import type { RequestOptionsLike } from "@/test/helpers";

describe("client storage", () => {
  beforeEach(resetUniStub);

  it("未写入时返回空值", () => {
    const stub = uniStub();
    expect(client.storage.getToken()).toBe("");
    expect(client.storage.getPhone()).toBe("");
    expect(client.storage.getOrgId()).toBe("");
    expect(client.storage.isFingerprintEnabled()).toBe(false);
    expect(client.storage.getDemoEnabled()).toEqual([]);
    expect(stub.storage.size).toBe(0);
  });

  it("读写 token、手机号与组织", () => {
    client.storage.setToken("tok-1");
    client.storage.setPhone("13800000000");
    client.storage.setOrgId("org-a");

    expect(client.storage.getToken()).toBe("tok-1");
    expect(client.storage.getPhone()).toBe("13800000000");
    expect(client.storage.getOrgId()).toBe("org-a");
    expect(uniStub().storage.get("ceobuddy.token")).toBe("tok-1");
  });

  it("clearToken 移除而不留空串", () => {
    client.storage.setToken("tok-1");
    client.storage.clearToken();
    expect(client.storage.getToken()).toBe("");
    expect(uniStub().storage.has("ceobuddy.token")).toBe(false);
  });

  it("指纹开关只认 true，并维护演示开启列表", () => {
    client.storage.setFingerprintEnabled(true);
    expect(client.storage.isFingerprintEnabled()).toBe(true);
    client.storage.setFingerprintEnabled(false);
    expect(client.storage.isFingerprintEnabled()).toBe(false);

    client.storage.setDemoEnabled(["marketing", "service"]);
    expect(client.storage.getDemoEnabled()).toEqual(["marketing", "service"]);
  });
});

describe("client request", () => {
  beforeEach(resetUniStub);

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

    await expect(client.enableCapability("marketing", true)).rejects.toThrow("登录已过期，请重新绑定");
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
});
