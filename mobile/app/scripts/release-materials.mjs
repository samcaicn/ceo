#!/usr/bin/env node
/**
 * Builds a hot-update manifest for the app's updater (`src/update/updater.ts`):
 *
 *   pnpm release:materials --dir dist/build/h5 --version 1.0.1 \
 *     --base-url https://cdn.example.cn/ceobuddy/1.0.1 --out dist/update-1.0.1
 *
 * Produces:
 *   <out>/version.json          { version, minVersion?, force?, changelog?, assets[{url,sha256}] }
 *   <out>/<source tree>         byte-for-byte mirror of --dir (index.html + assets/**), so the
 *                               absolute asset URLs land where index.html already points
 *
 * Host <out> on any static store (CDN / object storage / GitHub Pages), then point the app at
 * it with VITE_UPDATE_MANIFEST=<public URL>/version.json. The updater downloads each asset,
 * verifies the sha256, backs up the previous payload and applies the new one.
 */
import { createHash } from "node:crypto";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index !== -1 ? process.argv[index + 1] : fallback;
}

const sourceDir = resolve(arg("dir", ""));
const version = arg("version", "").trim();
const baseUrl = arg("base-url", "").replace(/\/$/, "");
const outDir = resolve(arg("out", `dist/update-${version}`));
const minVersion = arg("min-version", "");
const force = arg("force", "") === "true";
const changelog = arg("changelog", "");

if (!sourceDir || !version || !baseUrl) {
  console.error("用法: pnpm release:materials --dir <目录> --version <版本> --base-url <URL前缀> [--out <目录>] [--min-version] [--force] [--changelog]");
  process.exit(2);
}

async function walk(dir) {
  const found = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await walk(full)));
    else found.push(full);
  }
  return found;
}

const files = (await walk(sourceDir)).sort();
if (files.length === 0) {
  console.error(`目录为空: ${sourceDir}`);
  process.exit(2);
}

// Clean first: a second run with new hashes must not leave the previous build's files behind
// (stale entries would still download-and-verify but never get requested).
await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

const assets = [];
for (const file of files) {
  // Mirror the source tree exactly (index.html + assets/**), because the manifest URLs are
  // absolute and must land where index.html already points: <host>/assets/<file>.
  const rel = relative(sourceDir, file).split(sep).join("/");
  const bytes = await readFile(file);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  await cp(file, join(outDir, rel), { recursive: true });
  assets.push({ url: `${baseUrl}/${rel}`, sha256 });
}

const manifest = { version, ...(minVersion ? { minVersion } : {}), ...(force ? { force } : {}), ...(changelog ? { changelog } : {}), assets };
await writeFile(join(outDir, "version.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

console.log(`已生成 ${assets.length} 个素材的清单：`);
console.log(`  ${resolve(join(outDir, "version.json"))}`);
console.log("发布步骤：");
console.log(`  1. 把 ${resolve(outDir)} 整体传到静态托管（保持 assets/ 相对结构）`);
console.log(`  2. 确认 ${baseUrl}/version.json 可匿名访问`);
console.log("  3. 端上配 VITE_UPDATE_MANIFEST 指向该 URL，或对照该清单验收已有实现");
