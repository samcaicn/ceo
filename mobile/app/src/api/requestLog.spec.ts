import { beforeEach, describe, expect, it, vi } from "vitest";

import { uniStub } from "@/test/helpers";

import {
  clearRequestLog,
  finishRequestLog,
  formatRequestLog,
  getRequestLog,
  setRequestLogEnabled,
  startRequestLog,
  subscribeRequestLog,
} from "@/api/requestLog";

describe("requestLog", () => {
  beforeEach(() => {
    setRequestLogEnabled(false);
    clearRequestLog();
  });

  it("按开始/结束记录方法、路径、状态、耗时与错误", () => {
    setRequestLogEnabled(true);
    const seq = startRequestLog("POST", "/auth/bind");
    finishRequestLog(seq, 200, 32);

    const [entry] = getRequestLog();
    expect(entry).toMatchObject({
      seq: 1,
      method: "POST",
      path: "/auth/bind",
      status: 200,
      durationMs: 32,
      error: null,
    });
    expect(formatRequestLog()).toContain("POST /auth/bind 200 32ms");
  });

  it("网络失败记为无响应，并保留统一错误文案", () => {
    setRequestLogEnabled(true);
    const seq = startRequestLog("GET", "/mobile/bootstrap");
    finishRequestLog(seq, null, 15, "网络异常，请稍后重试");

    expect(getRequestLog()[0]).toMatchObject({ status: null, durationMs: 15 });
    expect(formatRequestLog()).toContain("无响应");
    expect(formatRequestLog()).toContain("网络异常");
  });

  it("未启用时不产生记录，启用后清空旧缓冲", () => {
    expect(startRequestLog("GET", "/mobile/bootstrap")).toBe(-1);
    expect(getRequestLog()).toHaveLength(0);

    setRequestLogEnabled(true);
    expect(getRequestLog()).toHaveLength(0);
  });

  it("跨冷启动恢复最近记录，并过滤损坏条目", async () => {
    vi.resetModules();
    uniStub().storage.set(
      "ceobuddy.dev.request-log",
      JSON.stringify([
        {
          seq: 7,
          method: "GET",
          path: "/mobile/bootstrap",
          status: 200,
          durationMs: 5,
          error: null,
        },
        { bad: true },
      ]),
    );

    // @ts-expect-error Vite 查询串只用于测试冷启动模块实例。
    const cold = await import("./requestLog?cold");
    expect(cold.getRequestLog()).toHaveLength(1);
    expect(cold.getRequestLog()[0]).toMatchObject({ seq: 7, path: "/mobile/bootstrap" });

    cold.clearRequestLog();
    expect(uniStub().storage.get("ceobuddy.dev.request-log")).not.toBeTruthy();
  });

  it("环形缓冲最多保留最近 200 条，并通知订阅者", () => {
    setRequestLogEnabled(true);
    let notified = 0;
    const unsubscribe = subscribeRequestLog(() => {
      notified += 1;
    });

    for (let i = 0; i < 205; i += 1) {
      const itemSeq = startRequestLog("GET", `/item/${i}`);
      finishRequestLog(itemSeq, 200, 1);
    }
    expect(getRequestLog()).toHaveLength(200);
    expect(getRequestLog().at(-1)?.path).toBe("/item/204");
    expect(notified).toBeGreaterThan(0);

    clearRequestLog();
    expect(getRequestLog()).toHaveLength(0);
    unsubscribe();
  });
});
