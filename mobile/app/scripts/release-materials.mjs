#!/usr/bin/env node
/**
 * Builds a hot-update manifest for the app's updater (`src/update/updater.ts`):
 *
 *   pnpm release:materials --dir dist/build/h5 --version 1.0.1 \
 *     --base-url https://cdn.example.cn/ceobuddy/1.0.1 --out dist/update-1.0.1 \
 *     --exclude functions --exclude wrangler.toml
 *
 * Produces:
 *   <out>/version.json          { version, minVersion?, force?, changelog?, assets[{url,sha256}] }
 *   <out>/<source tree>         byte-for-byte mirror of --dir (index.html + assets/**), so the
 *                               absolute asset URLs land where index.html already points
 *
 * `--exclude <prefix>` drops deployment-only files that happen to sit in the build tree
 * (the Cloudflare Pages function / wrangler.toml emitted next to the H5 bundle) — they are
 * not app payload and must not be downloaded as update assets.
 *
 * Host <out> on any static store (CDN / object storage / GitHub Pages). The app derives its
 * manifest URL from the version by default (src/update/feed.ts); VITE_UPDATE_MANIFEST
 * remains an explicit override. The updater downloads each asset, verifies the sha256, backs
 * up the previous payload and applies the new one.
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

/** Repeatable path prefixes to keep out of the payload (deployment files in the build tree). */
const excludes = [];
for (let i = process.argv.indexOf("--exclude"); i !== -1; i = process.argv.indexOf("--exclude", i + 1)) {
  const value = String(process.argv[i + 1] ?? "").replace(/\/+$/, "");
  if (value && !value.startsWith("--")) excludes.push(value);
}
const isExcluded = (rel) => excludes.some((prefix) => rel === prefix || rel.startsWith(`${prefix}/`));

if (!sourceDir || !version || !baseUrl) {
  console.error("用法: pnpm release:materials --dir <目录> --version <版本> --base-url <URL前缀> [--out <目录>] [--min-version] [--force] [--changelog] [--exclude <前缀>]");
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

const allFiles = (await walk(sourceDir)).sort();
const files = allFiles.filter((file) => !isExcluded(relative(sourceDir, file).split(sep).join("/")));
if (files.length === 0) {
  console.error(`目录为空或全部被 --exclude 过滤: ${sourceDir}`);
  process.exit(2);
}
if (files.length !== allFiles.length) {
  console.log(`已排除 ${allFiles.length - files.length} 个非应用负载文件（${excludes.join(", ")}）`);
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
