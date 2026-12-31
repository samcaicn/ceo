/**
 * CEOBuddy 下游追加：`@zleap-ai/sag` 的 native 二进制按桌面包目标平台裁剪。
 * 该包发布时含五个平台/架构（约 199 MB），运行时只加载 `native/${process.platform}-${process.arch}`，
 * 其余平台纯属死重；app 根与 plugins/ 前缀下各有一份副本，两处都必须裁到且只裁到目标平台。
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { createRequire } from "node:module";

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const { pruneSagNative } = require("../build/plugin-deps.cjs") as {
  pruneSagNative: (
    appDir: string,
    targetEnv: { platform: string; arch: string; libc?: string | null },
    log?: (line: string) => void,
  ) => Promise<void>;
};

const PLATFORMS = ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "win32-x64"] as const;

const tempDirs: string[] = [];
afterAll(async () => {
  await Promise.all(tempDirs.map((d) => fsp.rm(d, { recursive: true, force: true })));
});

async function makeFakeSagRoot(): Promise<string> {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "sag-prune-"));
  tempDirs.push(root);
  return root;
}

async function seedNative(root: string): Promise<void> {
  for (const target of PLATFORMS) {
    const dir = path.join(root, target);
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(path.join(dir, target.includes("win32") ? "sag.exe" : "sag"), "binary");
  }
}

function listNative(root: string): string[] {
  return fs.existsSync(root) ? fs.readdirSync(root).sort() : [];
}

describe("pruneSagNative", () => {
  it("keeps only the bundle target in both copies (app root + plugins prefix)", async () => {
    const appDir = await makeFakeSagRoot();
    const roots = [
      path.join(appDir, "node_modules", "@zleap-ai", "sag", "native"),
      path.join(appDir, "plugins", "node_modules", "@zleap-ai", "sag", "native"),
    ];
    for (const root of roots) {
      await fsp.mkdir(root, { recursive: true });
      await seedNative(root);
    }
    const lines: string[] = [];
    await pruneSagNative(appDir, { platform: "win32", arch: "x64" }, (l) => lines.push(l));
    for (const root of roots) {
      expect(listNative(root)).toEqual(["win32-x64"]);
    }
    expect(lines.join("\n")).toContain("kept win32-x64");
    expect(lines.join("\n")).toContain(
      "removed [darwin-arm64, darwin-x64, linux-arm64, linux-x64]",
    );
  });

  it("supports macOS arm64 and leaves a single-platform package untouched when already matching", async () => {
    const appDir = await makeFakeSagRoot();
    const root = path.join(appDir, "node_modules", "@zleap-ai", "sag", "native");
    await fsp.mkdir(path.join(root, "darwin-arm64"), { recursive: true });
    await fsp.writeFile(path.join(root, "darwin-arm64", "sag"), "binary");
    await pruneSagNative(appDir, { platform: "darwin", arch: "arm64" });
    expect(listNative(root)).toEqual(["darwin-arm64"]);
  });

  it("fails closed when the target binary is absent (refuses to prune to empty)", async () => {
    const appDir = await makeFakeSagRoot();
    const root = path.join(appDir, "node_modules", "@zleap-ai", "sag", "native");
    await fsp.mkdir(root, { recursive: true });
    await seedNative(root);
    await fsp.rm(path.join(root, "win32-x64"), { recursive: true, force: true });
    await expect(pruneSagNative(appDir, { platform: "win32", arch: "x64" })).rejects.toThrow(
      /missing target win32-x64/,
    );
  });

  it("silently skips when the package is not shipped (no sag native dirs)", async () => {
    const appDir = await makeFakeSagRoot();
    await pruneSagNative(appDir, { platform: "linux", arch: "x64" });
    expect(fs.readdirSync(appDir)).toEqual([]);
  });
});
