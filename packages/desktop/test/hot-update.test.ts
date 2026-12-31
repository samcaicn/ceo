/**
 * Tests for the hot update loader. Everything runs against injected fetch and temp dirs:
 * manifest shape, Ed25519 verification (a real throwaway keypair), the zero-dependency
 * tar.gz reader (including traversal refusal), staging -> current promotion with a kept
 * previous round, and the checker's outcome matrix.
 *
 * 签名口径与 Worker 的内联一致：对「去掉 sig 字段的清单原文」的 SHA-256 摘要签/验，
 * CI 侧签发时输入即该原文。
 */
import { createHash, generateKeyPairSync, sign as edSign } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyHotArchive,
  compareSemver,
  extractTarGz,
  hotOverlayWebDist,
  parseHotManifest,
  readHotState,
  runHotUpdateCheck,
  verifyHotManifest,
  type HotFetch,
  type HotManifest,
} from "../src/hot-update.js";

// ---------------------------------------------------------------------------
// fixtures
// ---------------------------------------------------------------------------

const keys = generateKeyPairSync("ed25519");
const PUBLIC_KEY = keys.publicKey.export({ format: "der", type: "spki" }).toString("base64");

function signPayload(payload: string): string {
  const digest = createHash("sha256").update(payload, "utf8").digest();
  return edSign(null, digest, keys.privateKey).toString("base64");
}

function manifestObject(
  version: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    version,
    minHost: "0.2.0",
    web: {
      url: "https://cdn.test/web-dist.tar.gz",
      sha256: WEB_SHA,
      size: WEB_DIST.length,
    },
    plugins: [],
    ...overrides,
  };
}

/** 签好的清单文本（sig 内联在最后），与 Worker 代理下发的形态一致。 */
function signedManifest(
  version: string,
  overrides: Record<string, unknown> = {},
  signerKeys = keys,
): string {
  const obj = manifestObject(version, overrides);
  const payload = JSON.stringify(obj);
  const digest = createHash("sha256").update(payload, "utf8").digest();
  const sig = edSign(null, digest, signerKeys.privateKey).toString("base64");
  return JSON.stringify({ ...obj, sig });
}

function tarHeader(name: string, data: Buffer, type = "0"): Buffer {
  const block = Buffer.alloc(512);
  block.write(name.slice(0, 100), 0, "utf8");
  block.write("0000644\0", 100, "utf8");
  block.write("0000000\0", 108, "utf8");
  block.write("0000000\0", 116, "utf8");
  block.write(data.length.toString(8).padStart(11, "0") + "\0", 124, "utf8");
  block.write("00000000000\0", 136, "utf8");
  block.write("        ", 148, "utf8");
  block.write(type, 156, "utf8");
  block.write("ustar\0", 257, "utf8");
  block.write("00", 263, "utf8");
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "utf8");
  return block;
}

function makeTarGz(entries: Array<{ name: string; data: Buffer; type?: string }>): Buffer {
  const parts: Buffer[] = [];
  for (const entry of entries) {
    parts.push(tarHeader(entry.name, entry.data, entry.type ?? "0"));
    if (entry.data.length > 0) {
      parts.push(entry.data);
      parts.push(Buffer.alloc((512 - (entry.data.length % 512)) % 512));
    }
  }
  parts.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(parts));
}

const WEB_DIST = makeTarGz([
  { name: "web-dist/", data: Buffer.alloc(0), type: "5" },
  {
    name: "web-dist/index.html",
    data: Buffer.from("<title>CEOBuddy hot</title>"),
  },
  { name: "web-dist/assets/app.js", data: Buffer.from("console.log(1)") },
]);
const WEB_SHA = createHash("sha256").update(WEB_DIST).digest("hex");

/** fetch that serves the given manifest text and archive; records requested urls. */
function servingFetch(manifestText: string, archive: Buffer): HotFetch & { urls: string[] } {
  const urls: string[] = [];
  const fn = (async (url: string) => {
    urls.push(url);
    if (url.endsWith(".json")) {
      return {
        ok: true,
        status: 200,
        text: async () => manifestText,
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    }
    return {
      ok: true,
      status: 200,
      text: async () => "",
      arrayBuffer: async () =>
        archive.buffer.slice(
          archive.byteOffset,
          archive.byteOffset + archive.byteLength,
        ) as ArrayBuffer,
    };
  }) as HotFetch & { urls: string[] };
  Object.defineProperty(fn, "urls", { value: urls });
  return fn;
}

let tmpDirs: string[] = [];
function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ceobuddy-hot-test-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
  tmpDirs = [];
});

// ---------------------------------------------------------------------------
// manifest / 签名
// ---------------------------------------------------------------------------

describe("parseHotManifest", () => {
  it("accepts a well-formed manifest", () => {
    const parsed = parseHotManifest(signedManifest("1.4.1"));
    expect(parsed?.version).toBe("1.4.1");
    expect(parsed?.web.sha256).toBe(WEB_SHA);
  });

  it("rejects bad semver, missing sha256, non-loopback http url and malformed plugins", () => {
    expect(parseHotManifest(signedManifest("hot"))).toBeNull();
    expect(
      parseHotManifest(signedManifest("1.4.1", { web: { url: "https://x", sha256: "zz" } })),
    ).toBeNull();
    expect(
      parseHotManifest(signedManifest("1.4.1", { web: { url: "http://x", sha256: WEB_SHA } })),
    ).toBeNull();
    expect(
      parseHotManifest(signedManifest("1.4.1", { plugins: [{ id: "agent-sag" }] })),
    ).toBeNull();
    expect(parseHotManifest("not json")).toBeNull();
  });

  it("accepts loopback http asset urls (CI/local fixture), never other plain http", () => {
    const parsed = parseHotManifest(
      signedManifest("1.4.1", {
        web: { url: "http://127.0.0.1:8791/webdist-1.4.1.tgz", sha256: WEB_SHA },
      }),
    );
    expect(parsed?.web.url).toBe("http://127.0.0.1:8791/webdist-1.4.1.tgz");
    expect(
      parseHotManifest(
        signedManifest("1.4.1", {
          web: { url: "http://localhost:9000/a.tgz", sha256: WEB_SHA },
        }),
      ),
    ).not.toBeNull();
    expect(
      parseHotManifest(
        signedManifest("1.4.1", {
          web: { url: "http://192.168.1.2/a.tgz", sha256: WEB_SHA },
        }),
      ),
    ).toBeNull();
  });
});

describe("verifyHotManifest", () => {
  it("verifies the digest over the manifest without its sig field", () => {
    const text = signedManifest("1.4.1");
    const sig = (JSON.parse(text) as { sig: string }).sig;
    expect(verifyHotManifest(text, sig, PUBLIC_KEY)).toBe(true);
  });

  it("fails closed on tampered fields, wrong/missing signature and bad key", () => {
    const text = signedManifest("1.4.1");
    const sig = (JSON.parse(text) as { sig: string }).sig;
    expect(verifyHotManifest(text.replace("1.4.1", "9.9.9"), sig, PUBLIC_KEY)).toBe(false);
    expect(verifyHotManifest(text, undefined, PUBLIC_KEY)).toBe(false);
    expect(verifyHotManifest(text, sig, "not-base64-key")).toBe(false);
    const other = generateKeyPairSync("ed25519");
    const forged = signedManifest("1.4.1", {}, other);
    const forgedSig = (JSON.parse(forged) as { sig: string }).sig;
    expect(verifyHotManifest(forged, forgedSig, PUBLIC_KEY)).toBe(false);
  });
});

describe("compareSemver", () => {
  it("orders core versions and ignores pre-release suffixes", () => {
    expect(compareSemver("1.4.1", "1.4.0")).toBeGreaterThan(0);
    expect(compareSemver("v1.4.0", "1.4.0")).toBe(0);
    expect(compareSemver("0.2.23", "0.2.9")).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// tar.gz 读取
// ---------------------------------------------------------------------------

describe("extractTarGz", () => {
  it("writes files under destDir", () => {
    const dest = path.join(tmpDir(), "out");
    const written = extractTarGz(new Uint8Array(WEB_DIST), dest);
    expect(written).toContain("web-dist/index.html");
    expect(fs.readFileSync(path.join(dest, "web-dist/index.html"), "utf8")).toContain("hot");
  });

  it("refuses paths escaping the destination", () => {
    const evil = makeTarGz([{ name: "../evil.txt", data: Buffer.from("x") }]);
    expect(() => extractTarGz(new Uint8Array(evil), path.join(tmpDir(), "out"))).toThrow(/escapes/);
  });

  it("rejects non-gzip payloads", () => {
    expect(() =>
      extractTarGz(new Uint8Array(Buffer.from("nope")), path.join(tmpDir(), "out")),
    ).toThrow(/gzip/);
  });
});

// ---------------------------------------------------------------------------
// 落盘与挂载点
// ---------------------------------------------------------------------------

describe("applyHotArchive", () => {
  const manifest = parseHotManifest(signedManifest("1.4.1")) as HotManifest;

  it("promotes to current, writes state and exposes the overlay dir", () => {
    const userData = tmpDir();
    const result = applyHotArchive(
      userData,
      manifest,
      new Uint8Array(WEB_DIST),
      () => new Date("2026-12-28T00:00:00Z"),
    );
    expect(result.webDist).toBe(path.join(userData, "hot", "current", "web-dist"));
    expect(readHotState(userData)?.version).toBe("1.4.1");
    expect(hotOverlayWebDist(userData)).toBe(result.webDist);
  });

  it("keeps one previous round on the second apply", () => {
    const userData = tmpDir();
    applyHotArchive(userData, manifest, new Uint8Array(WEB_DIST));
    const v2 = parseHotManifest(signedManifest("1.4.2")) as HotManifest;
    applyHotArchive(userData, v2, new Uint8Array(WEB_DIST));
    expect(fs.existsSync(path.join(userData, "hot", "previous", "web-dist", "index.html"))).toBe(
      true,
    );
    expect(readHotState(userData)?.version).toBe("1.4.2");
  });

  it("leaves no current dir when the package has no web-dist entry page", () => {
    const userData = tmpDir();
    const bare = makeTarGz([{ name: "README.md", data: Buffer.from("x") }]);
    expect(() => applyHotArchive(userData, manifest, new Uint8Array(bare))).toThrow(/web-dist/);
    expect(fs.existsSync(path.join(userData, "hot", "current"))).toBe(false);
    expect(hotOverlayWebDist(userData)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 检查器
// ---------------------------------------------------------------------------

describe("runHotUpdateCheck", () => {
  const base = {
    channel: "stable" as const,
    feedBase: "https://update.test",
    publicKey: PUBLIC_KEY,
    hostVersion: "0.2.23",
  };

  it("reports unavailable when the feed errors or is unreachable", async () => {
    const r = await runHotUpdateCheck({
      ...base,
      userDataDir: tmpDir(),
      fetchFn: async () => ({
        ok: false,
        status: 404,
        text: async () => "",
        arrayBuffer: async () => new ArrayBuffer(0),
      }),
    });
    expect(r.kind).toBe("unavailable");
    const threw = await runHotUpdateCheck({
      ...base,
      userDataDir: tmpDir(),
      fetchFn: async () => {
        throw new Error("offline");
      },
    });
    expect(threw.kind).toBe("unavailable");
  });

  it("rejects an invalid manifest and a bad signature before any download", async () => {
    const bad = await runHotUpdateCheck({
      ...base,
      userDataDir: tmpDir(),
      fetchFn: async () => ({
        ok: true,
        status: 200,
        text: async () => "{oops",
        arrayBuffer: async () => new ArrayBuffer(0),
      }),
    });
    expect(bad.kind).toBe("invalid-manifest");

    const other = generateKeyPairSync("ed25519");
    const forged = signedManifest("1.4.1", {}, other);
    const mismatch = await runHotUpdateCheck({
      ...base,
      userDataDir: tmpDir(),
      fetchFn: servingFetch(forged, WEB_DIST),
    });
    expect(mismatch.kind).toBe("signature-mismatch");
  });

  it("stays put when the manifest version is not newer than the host", async () => {
    const r = await runHotUpdateCheck({
      ...base,
      userDataDir: tmpDir(),
      fetchFn: servingFetch(signedManifest("0.2.23"), WEB_DIST),
    });
    expect(r.kind).toBe("up-to-date");
  });

  it("gates on minHost before downloading", async () => {
    const r = await runHotUpdateCheck({
      ...base,
      userDataDir: tmpDir(),
      fetchFn: servingFetch(signedManifest("1.4.1", { minHost: "99.0.0" }), WEB_DIST),
    });
    expect(r).toEqual({ kind: "host-too-old", minHost: "99.0.0" });
  });

  it("downloads, verifies, applies and reports applied", async () => {
    const userData = tmpDir();
    const r = await runHotUpdateCheck({
      ...base,
      userDataDir: userData,
      fetchFn: servingFetch(signedManifest("1.4.1"), WEB_DIST),
      now: () => new Date("2026-12-28T00:00:00Z"),
    });
    expect(r.kind).toBe("applied");
    if (r.kind === "applied") expect(readHotState(userData)?.version).toBe("1.4.1");
  });

  it("refuses a checksum mismatch and does not touch state", async () => {
    const userData = tmpDir();
    const badArchive = Buffer.concat([WEB_DIST, Buffer.from("x")]);
    const r = await runHotUpdateCheck({
      ...base,
      userDataDir: userData,
      fetchFn: servingFetch(signedManifest("1.4.1"), badArchive),
    });
    expect(r.kind).toBe("checksum-mismatch");
    expect(readHotState(userData)).toBeNull();
  });

  it("does not re-download a version already applied", async () => {
    const userData = tmpDir();
    const fetchFn = servingFetch(signedManifest("1.4.1"), WEB_DIST);
    await runHotUpdateCheck({ ...base, userDataDir: userData, fetchFn });
    const again = await runHotUpdateCheck({
      ...base,
      userDataDir: userData,
      fetchFn,
    });
    expect(again.kind).toBe("already-applied");
  });
});
