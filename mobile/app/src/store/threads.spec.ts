import { beforeEach, describe, expect, it } from "vitest";

import { clearThread, loadThread, normalizeMessages, saveThread, THREAD_LIMIT } from "./threads";
import { resetUniStub } from "@/test/helpers";

describe("normalizeMessages", () => {
  it("丢弃坏条目并按 id 去重", () => {
    const raw = [
      { id: 1, role: "user", text: "hi" },
      { id: 1, role: "user", text: "dup" },
      { id: 2, role: "system", text: "bad role" },
      { id: 3, role: "assistant" },
      null,
    ];
    expect(normalizeMessages(raw)).toEqual([
      { id: 1, role: "user", text: "hi" },
      { id: 3, role: "assistant", text: "" },
    ]);
  });

  it("只保留最近 limit 条", () => {
    const raw = Array.from({ length: THREAD_LIMIT + 5 }, (_, i) => ({
      id: i + 1,
      role: "user" as const,
      text: `m${i + 1}`,
    }));
    const out = normalizeMessages(raw);
    expect(out).toHaveLength(THREAD_LIMIT);
    expect(out[0].text).toBe("m6");
  });
});

describe("线程持久化", () => {
  beforeEach(() => {
    resetUniStub();
  });

  it("按能力分别存取，互不影响", () => {
    saveThread("cap-a", [{ id: 1, role: "user", text: "a" }]);
    saveThread("cap-b", [{ id: 2, role: "assistant", text: "b" }]);

    expect(loadThread("cap-a")).toEqual([{ id: 1, role: "user", text: "a" }]);
    expect(loadThread("cap-b")).toEqual([{ id: 2, role: "assistant", text: "b" }]);
  });

  it("清空单个线程不影响其它线程", () => {
    saveThread("cap-a", [{ id: 1, role: "user", text: "a" }]);
    saveThread("cap-b", [{ id: 2, role: "user", text: "b" }]);

    clearThread("cap-a");

    expect(loadThread("cap-a")).toEqual([]);
    expect(loadThread("cap-b")).toHaveLength(1);
  });

  it("无 id / 损坏内容降级为空，不抛错", () => {
    expect(loadThread("")).toEqual([]);
    uni.setStorageSync("ceobuddy.chat.cap-c", "broken");
    expect(loadThread("cap-c")).toEqual([]);
  });
});
