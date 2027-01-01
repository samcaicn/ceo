import { beforeEach, describe, expect, it } from "vitest";

import {
  clearRecent,
  loadFavorites,
  loadRecent,
  normalizeIdList,
  normalizeRecent,
  RECENT_LIMIT,
  saveFavorites,
  saveRecent,
  toggleId,
  touchRecent,
} from "./library";
import { resetUniStub } from "@/test/helpers";

describe("normalizeIdList", () => {
  it("丢弃非字符串与空串并去重", () => {
    expect(normalizeIdList(["a", 1, "", "a", null, "b"])).toEqual(["a", "b"]);
  });

  it("非数组一律返回空列表", () => {
    expect(normalizeIdList(undefined)).toEqual([]);
    expect(normalizeIdList("a")).toEqual([]);
  });
});

describe("toggleId", () => {
  it("新增时置于最前，再次点击移除", () => {
    expect(toggleId(["b"], "a")).toEqual(["a", "b"]);
    expect(toggleId(["a", "b"], "a")).toEqual(["b"]);
  });
});

describe("recent", () => {
  const entry = (id: string, at: number, name = id) => ({ id, name, at });

  it("normalizeRecent 过滤坏条目、按 id 去重并截断", () => {
    const raw = [entry("a", 3), { id: 7 }, entry("a", 2), entry("b", 1), "junk"];
    expect(normalizeRecent(raw, 8)).toEqual([entry("a", 3), entry("b", 1)]);
  });

  it("touchRecent 把已有能力提到最前且不留重复", () => {
    const list = [entry("a", 1), entry("b", 2)];
    expect(touchRecent(list, { id: "a", name: "A" }, 9)).toEqual([
      { id: "a", name: "A", at: 9 },
      entry("b", 2),
    ]);
  });

  it("超过上限时丢掉最旧的一条", () => {
    const list = Array.from({ length: RECENT_LIMIT }, (_, i) => entry(`c${i}`, i));
    const next = touchRecent(list, { id: "new" }, 99);
    // 列表按“最近打开”排序，挤掉的是队尾最旧的一条（c7）。
    expect(next.map((item) => item.id)).toEqual([
      "new",
      ...Array.from({ length: RECENT_LIMIT - 1 }, (_, i) => `c${i}`),
    ]);
  });

  it("空 id 不写列表", () => {
    expect(touchRecent([], { id: "" })).toEqual([]);
  });
});

describe("持久化", () => {
  beforeEach(() => {
    resetUniStub();
  });

  it("收藏与最近使用各自独立落盘并可读回", () => {
    saveFavorites(["x", "y"]);
    saveRecent([{ id: "x", name: "X", at: 5 }]);

    expect(loadFavorites()).toEqual(["x", "y"]);
    expect(loadRecent()).toEqual([{ id: "x", name: "X", at: 5 }]);
  });

  it("清空最近使用不影响收藏", () => {
    saveFavorites(["x"]);
    saveRecent([{ id: "x", name: "X", at: 5 }]);

    clearRecent();

    expect(loadRecent()).toEqual([]);
    expect(loadFavorites()).toEqual(["x"]);
  });

  it("损坏的存储内容降级为空，不抛错", () => {
    uni.setStorageSync("ceobuddy.favorites", "{not json");
    uni.setStorageSync("ceobuddy.recent", 42);

    expect(loadFavorites()).toEqual([]);
    expect(loadRecent()).toEqual([]);
  });
});
