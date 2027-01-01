import { afterEach, describe, expect, it, vi } from "vitest";
import { runUpdateCheck } from "./index";

const STATE_KEY = "ceobuddy.update.state";

interface UniTestGlobal {
  __uniTest: {
    storage: Map<string, unknown>;
  };
}

function seedApplied(version: string) {
  (globalThis as unknown as UniTestGlobal).__uniTest.storage.set(STATE_KEY, {
    applied: { version, assets: {} },
    backup: null,
    rejected: null,
  });
}

function jsonResponse(body: unknown) {
  return {
    ok: true,
    arrayBuffer: async () =>
      new TextEncoder().encode(JSON.stringify(body)).buffer as ArrayBuffer,
    headers: { get: () => null },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  (globalThis as unknown as UniTestGlobal).__uniTest.storage.clear();
});

describe("runUpdateCheck（我的页「检查更新」/启动检查共用）", () => {
  it("没有热更记录时，按运行版本取清单", async () => {
    const fetchMock = vi.fn(async (_url: string) => jsonResponse({ version: "1.4.3", assets: [] }));
    vi.stubGlobal("fetch", fetchMock);

    const outcome = await runUpdateCheck("1.4.2");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe(
      "https://ceobuddy-updates.pages.dev/ceobuddy/1.4.2/version.json",
    );
    expect(outcome?.status).toBe("updated");
    expect(outcome?.version).toBe("1.4.3");
  });

  it("已应用 1.4.3 后，改取 1.4.3 清单并判为最新，不重复下载/重复提示", async () => {
    seedApplied("1.4.3");
    const fetchMock = vi.fn(async (_url: string) => jsonResponse({ version: "1.4.3", assets: [] }));
    vi.stubGlobal("fetch", fetchMock);

    // 壳里编译的 __APP_VERSION__ 仍是旧值（资源热更不换它），这正是重复提示的来源。
    const outcome = await runUpdateCheck("1.4.2");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe(
      "https://ceobuddy-updates.pages.dev/ceobuddy/1.4.3/version.json",
    );
    expect(outcome?.status).toBe("current");
    expect(outcome?.version).toBe("1.4.3");
  });
});
