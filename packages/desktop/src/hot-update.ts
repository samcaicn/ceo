/**
 * Hot update loader (P2, harness desktop).
 *
 * 小版本免重装：客户端静默向 CEOBuddy 更新服务要 `/hot/<channel>.json`（方案 §3/§5.3），
 * Ed25519 验签后把 web-dist 覆盖包落盘到 userData/hot/，下次启动由 main.ts 的
 * webDist 选择逻辑优先挂载 `hot/current/web-dist`。宿主（Electron/内核）变更不进热更，
 * 因此清单只允许 patch/minor 且带 `minHost` 门禁。
 *
 * 纯逻辑与 IO 分离：下载用注入的 fetchFn、时间用注入的 now，单测不起网络不落盘。
 * tar.gz 读取为零依赖最小实现（ustar + node:zlib），与内核 `update/zip.ts` 同一思路。
 */
import { createHash, createPublicKey, verify as edVerify } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

/** 热更清单里的一个资源（web-dist 或插件包；插件留二期，仅校验形状）。 */
export interface HotAsset {
  url: string;
  sha256: string;
  size?: number;
}

export interface HotManifest {
  version: string;
  /** 应用该热更所需的最低宿主版本；缺省视为任何版本可应用。 */
  minHost?: string;
  web: HotAsset;
  plugins?: HotAsset[];
  /** 同发行 `.sig` 资产的内联签名（Worker 代理时塞进来；本地直读时可为空）。 */
  sig?: string;
  [key: string]: unknown;
}

export type HotFetch = (
  url: string,
  init?: { headers?: Record<string, string> },
) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

export interface HotUpdateOptions {
  channel: "stable" | "beta";
  /** 更新服务 origin，例如 https://ceobuddy-update.pages.dev。 */
  feedBase: string;
  /** Ed25519 公钥（DER SPKI，base64）。验签失败即拒装。 */
  publicKey: string;
  userDataDir: string;
  hostVersion: string;
  fetchFn: HotFetch;
  log?: (message: string) => void;
  now?: () => Date;
  /** 只做检查与暂存；默认 true 会完成落盘切换（下次启动生效）。 */
  apply?: boolean;
}

export type HotUpdateOutcome =
  | { kind: "applied"; version: string; webDist: string }
  | { kind: "already-applied"; version: string }
  | { kind: "up-to-date" }
  | { kind: "host-too-old"; minHost: string }
  | { kind: "unavailable"; reason: string }
  | { kind: "invalid-manifest"; reason: string }
  | { kind: "signature-mismatch" }
  | { kind: "checksum-mismatch" };

// ---------------------------------------------------------------------------
// manifest 解析与验签
// ---------------------------------------------------------------------------

/** 宽松 semver：`X.Y.Z` 或带 `-pre` 后缀；热更版本号取 core 部分比较。 */
export function parseSemverCore(text: string): number[] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(text.trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemverCore(a);
  const pb = parseSemverCore(b);
  if (pa === null || pb === null) return 0;
  for (let i = 0; i < 3; i += 1) {
    const left = pa[i] ?? 0;
    const right = pb[i] ?? 0;
    if (left !== right) return left - right;
  }
  return 0;
}

function isSha256Hex(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/i.test(value);
}

/** 清单资源地址：生产必须是 https；仅允许本机回环 http（CI/本地夹具用），签名仍覆盖该字段。 */
function isAssetUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.startsWith("https://")) return true;
  return /^http:\/\/(127\.0\.0\.1|\[::1\]|localhost)(:\d+)?\//i.test(value);
}

function isAsset(value: unknown): value is HotAsset {
  if (value === null || typeof value !== "object") return false;
  const a = value as Record<string, unknown>;
  return (
    isAssetUrl(a.url) &&
    isSha256Hex(a.sha256) &&
    (a.size === undefined || typeof a.size === "number")
  );
}

/** 结构校验：不接受形状不对的清单（宁可不更新，也不半路炸）。 */
export function parseHotManifest(text: string): HotManifest | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (parseSemverCore(typeof obj.version === "string" ? obj.version : "") === null) return null;
  if (!isAsset(obj.web)) return null;
  if (obj.minHost !== undefined && typeof obj.minHost !== "string") return null;
  if (obj.sig !== undefined && typeof obj.sig !== "string") return null;
  if (obj.plugins !== undefined) {
    if (!Array.isArray(obj.plugins) || !obj.plugins.every(isAsset)) return null;
  }
  return obj as HotManifest;
}

/**
 * 被签名规范化：Worker 会把 `.sig` 内联进清单 JSON，而签名必须覆盖「没有 sig 的清单原文」。
 * 解析后剔除 `sig` 再序列化（键序保持原样），即 CI 侧签发时的输入。
 */
export function manifestSignedPayload(manifestText: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(manifestText);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const clone: Record<string, unknown> = {
    ...(parsed as Record<string, unknown>),
  };
  delete clone.sig;
  return JSON.stringify(clone);
}

/**
 * 对「去 sig 清单原文的 SHA-256 摘要」做 Ed25519 验签（算法参数 null：ed25519 自带哈希，
 * 与内核 `update/client.ts` 的 verifyDigest 同一姿势）。无 sig 或坏公钥一律 false（失败闭合）。
 */
export function verifyHotManifest(
  manifestText: string,
  sig: string | undefined,
  publicKeyB64: string,
): boolean {
  if (!sig || !publicKeyB64) return false;
  const payload = manifestSignedPayload(manifestText);
  if (payload === null) return false;
  try {
    const key = createPublicKey({
      key: Buffer.from(publicKeyB64, "base64"),
      format: "der",
      type: "spki",
    });
    const digest = createHash("sha256").update(payload, "utf8").digest();
    return edVerify(null, digest, key, Buffer.from(sig.trim(), "base64"));
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// 状态目录与覆盖挂载点
// ---------------------------------------------------------------------------

export interface HotState {
  version: string;
  webSha256: string;
  appliedAt: string;
}

function hotRoot(userDataDir: string): string {
  return path.join(userDataDir, "hot");
}

export function readHotState(userDataDir: string): HotState | null {
  try {
    const text = fs.readFileSync(path.join(hotRoot(userDataDir), "hot-state.json"), "utf8");
    const parsed = JSON.parse(text) as Partial<HotState>;
    if (
      typeof parsed.version === "string" &&
      isSha256Hex(parsed.webSha256) &&
      typeof parsed.appliedAt === "string"
    ) {
      return {
        version: parsed.version,
        webSha256: parsed.webSha256,
        appliedAt: parsed.appliedAt,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function writeHotState(userDataDir: string, state: HotState): void {
  const root = hotRoot(userDataDir);
  fs.mkdirSync(root, { recursive: true });
  const file = path.join(root, "hot-state.json");
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, file);
}

/**
 * 本次启动应挂载的外部 web-dist：`hot/current/web-dist` 存在且状态文件在位才认。
 * main.ts 在计算 webDist 时优先用它；显式 `PENGUIN_WEB_DIST` 仍然优先于此。
 */
export function hotOverlayWebDist(userDataDir: string): string | null {
  if (readHotState(userDataDir) === null) return null;
  const dir = path.join(hotRoot(userDataDir), "current", "web-dist");
  return fs.existsSync(path.join(dir, "index.html")) ? dir : null;
}

// ---------------------------------------------------------------------------
// tar.gz 解压（零依赖最小 ustar 读取器）
// ---------------------------------------------------------------------------

function readString(block: Uint8Array, start: number, len: number): string {
  const slice = block.subarray(start, start + len);
  const nul = slice.indexOf(0);
  return new TextDecoder().decode(nul === -1 ? slice : slice.subarray(0, nul));
}

function parseOctal(block: Uint8Array, start: number, len: number): number {
  const text = readString(block, start, len).trim();
  if (!/^[0-7]+$/.test(text)) return 0;
  return parseInt(text, 8);
}

/** 头部校验和：chksum 字段按空格和后重算，挡住半截包/手改包。 */
function headerChecksumOk(block: Uint8Array): boolean {
  const stored = parseOctal(block, 148, 8);
  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += i >= 148 && i < 156 ? 32 : (block[i] ?? 0);
  return sum === stored;
}

/**
 * 解 tar.gz 到 destDir。防穿越：拒绝绝对路径与任何 `..` 段；只写普通文件与目录。
 * 返回写出的相对路径列表。整包 sha256 已由调用方在解压前校验。
 */
export function extractTarGz(archive: Uint8Array, destDir: string): string[] {
  let raw: Uint8Array;
  try {
    raw = zlib.gunzipSync(archive);
  } catch {
    throw new Error("hot package is not valid gzip data");
  }
  fs.mkdirSync(destDir, { recursive: true });
  const written: string[] = [];
  let offset = 0;
  while (offset + 512 <= raw.length) {
    const header = raw.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    if (!headerChecksumOk(header)) throw new Error("hot package has a corrupt tar header");
    const name = readString(header, 0, 100);
    const prefix = readString(header, 345, 155);
    const size = parseOctal(header, 124, 12);
    const type = String.fromCharCode(header[156] ?? 0);
    const fullName = prefix ? `${prefix}/${name}` : name;
    const rel = path.normalize(fullName).replace(/\\/g, "/");
    if (rel.startsWith("/") || rel.split("/").some((seg) => seg === "..")) {
      throw new Error(`hot package escapes its directory: ${fullName}`);
    }
    const dataStart = offset + 512;
    const data = raw.subarray(dataStart, dataStart + size);
    const target = path.join(destDir, rel);
    if (type === "5") {
      fs.mkdirSync(target, { recursive: true });
    } else if (type === "0" || type === "\0" || type === "") {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, data);
      written.push(rel);
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  return written;
}

// ---------------------------------------------------------------------------
// 落盘：staging -> current（保留 previous 一轮）
// ---------------------------------------------------------------------------

export interface ApplyResult {
  webDist: string;
}

/** 校验并切换：解压到 staging，确认入口页在位后原子替换 current，旧 current 留在 previous。 */
export function applyHotArchive(
  userDataDir: string,
  manifest: HotManifest,
  archive: Uint8Array,
  now: () => Date = () => new Date(),
): ApplyResult {
  const root = hotRoot(userDataDir);
  const staging = path.join(root, "staging");
  const current = path.join(root, "current");
  const previous = path.join(root, "previous");
  fs.rmSync(staging, { recursive: true, force: true });
  const written = extractTarGz(archive, staging);
  const entry = path.join(staging, "web-dist", "index.html");
  if (!written.includes("web-dist/index.html") || !fs.existsSync(entry)) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw new Error("hot package has no web-dist/index.html");
  }
  fs.rmSync(previous, { recursive: true, force: true });
  if (fs.existsSync(current)) fs.renameSync(current, previous);
  fs.renameSync(staging, current);
  writeHotState(userDataDir, {
    version: manifest.version,
    webSha256: manifest.web.sha256,
    appliedAt: now().toISOString(),
  });
  return { webDist: path.join(current, "web-dist") };
}

// ---------------------------------------------------------------------------
// 检查器
// ---------------------------------------------------------------------------

export async function runHotUpdateCheck(opts: HotUpdateOptions): Promise<HotUpdateOutcome> {
  const { fetchFn, log } = opts;
  const base = opts.feedBase.replace(/\/+$/, "");
  let manifestText: string;
  try {
    const res = await fetchFn(`${base}/hot/${opts.channel}.json`);
    if (!res.ok) {
      return {
        kind: "unavailable",
        reason: `hot feed responded ${res.status}`,
      };
    }
    manifestText = await res.text();
  } catch (err) {
    return { kind: "unavailable", reason: (err as Error).message };
  }

  const manifest = parseHotManifest(manifestText);
  if (manifest === null) return { kind: "invalid-manifest", reason: "shape or semver invalid" };
  // Worker 会把同发行的 `<manifest>.sig` 内联进来；内联缺失时就地拒装（失败闭合）。
  if (!verifyHotManifest(manifestText, manifest.sig, opts.publicKey)) {
    return { kind: "signature-mismatch" };
  }
  if (compareSemver(manifest.version, opts.hostVersion) <= 0) return { kind: "up-to-date" };
  if (manifest.minHost !== undefined && compareSemver(opts.hostVersion, manifest.minHost) < 0) {
    return { kind: "host-too-old", minHost: manifest.minHost };
  }
  const state = readHotState(opts.userDataDir);
  if (state?.version === manifest.version)
    return { kind: "already-applied", version: state.version };

  let archive: Uint8Array;
  try {
    const res = await fetchFn(manifest.web.url);
    if (!res.ok)
      return {
        kind: "unavailable",
        reason: `web-dist responded ${res.status}`,
      };
    archive = new Uint8Array(await res.arrayBuffer());
  } catch (err) {
    return { kind: "unavailable", reason: (err as Error).message };
  }
  const actual = createHash("sha256").update(archive).digest("hex");
  if (actual.toLowerCase() !== manifest.web.sha256.toLowerCase()) {
    return { kind: "checksum-mismatch" };
  }
  if (opts.apply === false) return { kind: "already-applied", version: manifest.version };
  try {
    const applied = applyHotArchive(opts.userDataDir, manifest, archive, opts.now);
    log?.(`hot update ${manifest.version} staged (${applied.webDist})`);
    return {
      kind: "applied",
      version: manifest.version,
      webDist: applied.webDist,
    };
  } catch (err) {
    return { kind: "invalid-manifest", reason: (err as Error).message };
  }
}
