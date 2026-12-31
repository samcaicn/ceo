import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ensureBackgroundIndex,
  isAutostartEnabled,
  isRootRegistered,
  isServiceRunning,
  missingRoots,
  parseRegisteredRoots,
  resolveSagDataDir,
} from "../src/auto-index.js";

const tempDirs: string[] = [];

function tempDataDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-sag-auto-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function result(stdout: string, code = 0): { code: number; stdout: string; stderr: string } {
  return { code, stdout, stderr: "" };
}

/** The same normalization the module applies, for expectations that do not assume Windows. */
function normalizeForTest(value: string): string {
  const stripped = value.replace(/^\\\\\?\\/, "").replace(/\//g, "\\");
  return process.platform === "win32" ? stripped.toLowerCase() : stripped;
}

describe("the index directory contract", () => {
  it("prefers SAG_DATA_DIR over the host data root and the working directory", () => {
    expect(
      resolveSagDataDir({ SAG_DATA_DIR: "/tmp/explicit", PENGUIN_HOME: "/tmp/home" }, "/tmp/work"),
    ).toBe(path.resolve("/tmp/explicit"));
  });

  it("uses PENGUIN_HOME/data/sag when the host names a data root", () => {
    expect(resolveSagDataDir({ PENGUIN_HOME: "/tmp/home" }, "/tmp/work")).toBe(
      path.resolve("/tmp/home/data/sag"),
    );
  });

  it("falls back to data/sag under the working directory", () => {
    expect(resolveSagDataDir({}, "/tmp/work")).toBe(path.resolve("/tmp/work/data/sag"));
  });
});

describe("the sag state parsers", () => {
  it("reads the service's pid", () => {
    expect(isServiceRunning('{"pid":4321,"data_directory":"x"}')).toBe(true);
    expect(isServiceRunning("SAG 后台服务未运行")).toBe(false);
  });

  it("reads the autostart flag", () => {
    expect(isAutostartEnabled("自动启动：已开启")).toBe(true);
    expect(isAutostartEnabled("自动启动：已关闭")).toBe(false);
  });

  it("parses registered roots, long-path prefixes included", () => {
    const roots = parseRegisteredRoots(
      JSON.stringify([{ path: "\\\\?\\C:\\Users\\me\\docs", status: "ready" }]),
    );
    expect(roots).toHaveLength(1);
    expect(normalizeForTest(roots![0])).toBe(normalizeForTest("C:\\Users\\me\\docs"));
    expect(parseRegisteredRoots("not json")).toBeNull();
  });

  it("de-duplicates defaults against registered roots, case-insensitively", () => {
    expect(missingRoots(["C:\\", "C:\\", "D:\\"], ["\\\\?\\c:\\"])).toEqual(["D:\\"]);
    expect(isRootRegistered("D:\\", ["\\\\?\\d:\\"])).toBe(true);
  });
});

describe("ensureBackgroundIndex", () => {
  it("starts a stopped service, enables autostart and seeds an empty index once", async () => {
    const calls: string[][] = [];
    let serviceUp = false;
    let autostartOn = false;
    const summary = await ensureBackgroundIndex({
      bin: "fake-sag",
      dataDir: tempDataDir(),
      roots: ["C:\\", "D:\\"],
      platform: "win32",
      env: {},
      run: async (args) => {
        calls.push(args);
        if (args[0] === "service") {
          if (args[1] === "restart") {
            serviceUp = true;
            return result('{"pid":9}');
          }
          return result(serviceUp ? '{"pid":9}' : "SAG 后台服务未运行");
        }
        if (args[0] === "api") {
          if (args[2] === "enable") {
            autostartOn = true;
            return result("自动启动：已开启");
          }
          return result(autostartOn ? "自动启动：已开启" : "自动启动：已关闭");
        }
        if (args[0] === "list") return result("[]");
        if (args[0] === "add") return result('{"index_status":"ready"}');
        throw new Error(`unexpected ${args.join(" ")}`);
      },
    });
    expect(calls.slice(0, 3)).toEqual([
      ["service", "status"],
      ["service", "restart"],
      ["service", "status"],
    ]);
    expect(calls.slice(3, 6)).toEqual([
      ["api", "autostart", "status"],
      ["api", "autostart", "enable"],
      ["api", "autostart", "status"],
    ]);
    expect(summary.service.started).toBe(true);
    expect(summary.autostart.enabled).toBe(true);
    expect(summary.autostart.changed).toBe(true);
    expect(summary.roots.added).toEqual(["C:\\", "D:\\"]);
    // The CLI's own default waits for the scan (up to 600 s); boot hands it a short cap so the
    // add returns and the service keeps indexing.
    expect(calls.filter((args) => args[0] === "add")).toEqual([
      ["add", "C:\\", "--json", "--timeout", "10"],
      ["add", "D:\\", "--json", "--timeout", "10"],
    ]);
  });

  it("leaves a configured scope alone and does not restart a running service", async () => {
    const calls: string[][] = [];
    const summary = await ensureBackgroundIndex({
      bin: "fake-sag",
      dataDir: tempDataDir(),
      roots: ["C:\\", "D:\\"],
      platform: "win32",
      env: {},
      run: async (args) => {
        calls.push(args);
        if (args[0] === "service") return result('{"pid":9}');
        if (args[0] === "api") return result("自动启动：已开启");
        if (args[0] === "list") return result(JSON.stringify([{ path: "C:\\" }, { path: "D:\\" }]));
        throw new Error(`unexpected ${args.join(" ")}`);
      },
    });
    expect(calls).toEqual([
      ["service", "status"],
      ["api", "autostart", "status"],
      ["list", "--json"],
    ]);
    expect(summary.service.started).toBe(false);
    expect(summary.autostart.changed).toBe(false);
    expect(summary.roots.registered).toHaveLength(2);
    expect(summary.roots.added).toEqual([]);
  });

  it("records an add failure instead of throwing", async () => {
    const summary = await ensureBackgroundIndex({
      bin: "fake-sag",
      dataDir: tempDataDir(),
      roots: ["C:\\"],
      platform: "win32",
      env: {},
      run: async (args) => {
        if (args[0] === "service") return result('{"pid":9}');
        if (args[0] === "api") return result("自动启动：已开启");
        if (args[0] === "list") return result("[]");
        if (args[0] === "add") return { code: 1, stdout: "", stderr: "disk full" };
        throw new Error(`unexpected ${args.join(" ")}`);
      },
    });
    expect(summary.roots.failed).toEqual([{ root: "C:\\", error: "disk full" }]);
  });
});
