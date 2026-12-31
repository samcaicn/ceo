import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  checkForUpdate,
  compareVersions,
  EMPTY_UPDATE_STATE,
  fromBase64,
  isAllowedUpdateUrl,
  restoreUpdate,
  toBase64,
  type UpdateManifest,
  type UpdateOutcome,
  type UpdateState,
} from "./updater";

/**
 * The suite doubles as an end-to-end rehearsal of §5.4: a real local HTTP server serves the
 * version manifest and the asset bytes, so the checks below exercise actual network fetches,
 * real SHA-256 digests and real rollback behaviour rather than mocked stand-ins.
 */

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

let server: Server;
let origin: string;
let manifest: UpdateManifest;
let coverBody: string;
let saved: UpdateState | null;
let state: UpdateState;

function serve(next: UpdateManifest, body = "cover-v1"): void {
  manifest = next;
  coverBody = body;
}

async function run(currentVersion = "1.0.0"): Promise<UpdateOutcome> {
  const outcome = await checkForUpdate({
    manifestUrl: `${origin}/manifest.json`,
    currentVersion,
    state,
    saveState: (next) => {
      saved = next;
    },
  });
  if (outcome.status === "updated" || outcome.status === "rejected") state = saved ?? state;
  return outcome;
}

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === "/manifest.json") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(manifest));
      return;
    }
    if (req.url === "/assets/cover.txt" || req.url === "/assets/small.txt") {
      res.writeHead(200, { "content-length": Buffer.byteLength(coverBody) });
      res.end(coverBody);
      return;
    }
    res.writeHead(404);
    res.end("not-found");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  coverBody = "cover-v1";
  state = { ...EMPTY_UPDATE_STATE, applied: { version: "1.0.0", assets: {} } };
  saved = null;
});

describe("compareVersions", () => {
  it("orders numeric dotted versions", () => {
    expect(compareVersions("1.10.0", "1.2.0")).toBeGreaterThan(0);
    expect(compareVersions("1.2.0", "1.10.0")).toBeLessThan(0);
    expect(compareVersions("1.2.0", "1.2.0")).toBe(0);
    expect(compareVersions("1.2", "1.2.0")).toBe(0);
    expect(compareVersions("2", "1.9.9")).toBeGreaterThan(0);
  });
});

describe("hot update over real HTTP", () => {
  it("downloads, verifies, applies and exposes the bytes", async () => {
    serve({
      version: "1.1.0",
      changelog: "新封面",
      assets: [{ url: `${origin}/assets/cover.txt`, sha256: sha("cover-v1") }],
    });
    const outcome = await run();
    expect(outcome).toMatchObject({ status: "updated", version: "1.1.0" });
    expect(saved?.applied?.version).toBe("1.1.0");
    const cached = saved?.applied?.assets[`${origin}/assets/cover.txt`] ?? "";
    expect(new TextDecoder().decode(fromBase64(cached))).toBe("cover-v1");
  });

  it("treats the same version as current and skips the asset", async () => {
    serve({
      version: "1.1.0",
      assets: [{ url: `${origin}/assets/cover.txt`, sha256: sha("cover-v1") }],
    });
    const fetchImpl = vi.fn(globalThis.fetch);
    const outcome = await checkForUpdate({
      manifestUrl: `${origin}/manifest.json`,
      currentVersion: "1.1.0",
      state,
      fetchImpl,
    });
    expect(outcome.status).toBe("current");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("rejects a tampered asset and keeps the previous state (rollback)", async () => {
    serve({
      version: "1.2.0",
      assets: [{ url: `${origin}/assets/cover.txt`, sha256: sha("a-different-body") }],
    });
    const outcome = await run();
    expect(outcome).toMatchObject({ status: "rejected", version: "1.2.0" });
    expect(saved?.applied?.version).toBe("1.0.0");
    expect(saved?.rejected).toBe("1.2.0");
    // Rollback means the device still runs the old payload, not a half-written mix.
    expect(Object.keys(saved?.applied?.assets ?? {})).toHaveLength(0);

    const again = await run();
    expect(again).toMatchObject({ status: "current", detail: "previously-rejected" });
  });

  it("retries a rejected version when the manifest forces it and the bytes are fixed", async () => {
    serve({
      version: "1.2.0",
      assets: [{ url: `${origin}/assets/cover.txt`, sha256: sha("wrong") }],
    });
    expect((await run()).status).toBe("rejected");

    serve(
      {
        version: "1.2.0",
        force: true,
        assets: [{ url: `${origin}/assets/cover.txt`, sha256: sha("cover-v2-fixed") }],
      },
      "cover-v2-fixed",
    );
    const outcome = await run();
    expect(outcome).toMatchObject({ status: "updated", version: "1.2.0" });
    expect(saved?.rejected).toBeNull();
  });

  it("survives a missing asset without touching the applied state", async () => {
    serve({
      version: "1.3.0",
      assets: [{ url: `${origin}/assets/missing.txt`, sha256: sha("x") }],
    });
    const outcome = await run();
    expect(outcome).toMatchObject({ status: "failed", version: "1.3.0" });
    expect(saved).toBeNull();
    expect(state.applied?.version).toBe("1.0.0");
  });

  it("survives an unreachable manifest", async () => {
    const outcome = await checkForUpdate({
      manifestUrl: `${origin}/nope.json`,
      currentVersion: "1.0.0",
      state,
    });
    expect(outcome).toMatchObject({ status: "failed", detail: "manifest-404" });
  });

  it("refuses a structurally invalid manifest", async () => {
    serve({ version: "", assets: [] });
    expect((await run()).detail).toBe("missing-version");
    serve({ version: "1.4.0", assets: [{ url: `${origin}/assets/cover.txt`, sha256: "zz" }] });
    expect((await run()).detail).toBe("bad-sha256");
  });

  it("skips a payload the current app is too old for", async () => {
    serve({ version: "2.0.0", minVersion: "1.5.0", assets: [] });
    expect(await run("1.4.0")).toMatchObject({ status: "current", detail: "below-min" });
    expect(await run("1.5.0")).toMatchObject({ status: "updated", version: "2.0.0" });
  });

  it("reports a digest failure instead of applying anything", async () => {
    serve({
      version: "1.5.0",
      assets: [{ url: `${origin}/assets/cover.txt`, sha256: sha("cover-v1") }],
    });
    const outcome = await checkForUpdate({
      manifestUrl: `${origin}/manifest.json`,
      currentVersion: "1.0.0",
      state,
      digest: () => Promise.reject(new Error("no crypto")),
    });
    expect(outcome).toMatchObject({ status: "failed", detail: "digest-unavailable" });
    expect(saved).toBeNull();
  });

  it("streams the asset and reports progress against content-length", async () => {
    serve({
      version: "1.1.0",
      assets: [{ url: `${origin}/assets/cover.txt`, sha256: sha("cover-v1") }],
    });
    const events: Array<[number, number]> = [];
    const outcome = await checkForUpdate({
      manifestUrl: `${origin}/manifest.json`,
      currentVersion: "1.0.0",
      state,
      saveState: () => {},
      onProgress: (loaded, total) => events.push([loaded, total]),
    });
    expect(outcome.status).toBe("updated");
    expect(events.length).toBeGreaterThan(0);
    const size = new TextEncoder().encode("cover-v1").length;
    expect(events[events.length - 1]).toEqual([size, size]);
    for (let i = 1; i < events.length; i += 1) {
      expect(events[i][0]).toBeGreaterThanOrEqual(events[i - 1][0]);
    }
  });
});

describe("weauto backup & rollback", () => {
  const assetUrl = (): string => `${origin}/assets/cover.txt`;

  it("backs up the previous payload before applying", async () => {
    const old = toBase64(new TextEncoder().encode("old-cover"));
    state = {
      applied: { version: "1.0.0", assets: { [assetUrl()]: old } },
      backup: null,
      rejected: null,
    };
    serve({ version: "1.1.0", assets: [{ url: assetUrl(), sha256: sha("cover-v1") }] });
    const outcome = await run();
    expect(outcome).toMatchObject({ status: "updated", version: "1.1.0" });
    expect(saved?.applied?.version).toBe("1.1.0");
    expect(saved?.backup?.version).toBe("1.0.0");
    expect(new TextDecoder().decode(fromBase64(saved?.backup?.assets[assetUrl()] ?? ""))).toBe(
      "old-cover",
    );
  });

  it("restores the backup and clears the rollback point", () => {
    state = {
      applied: { version: "1.2.0", assets: { a: "QQ==" } },
      backup: { version: "1.0.0", assets: { a: "Qg==" } },
      rejected: null,
    };
    let next: UpdateState | null = null;
    const outcome = restoreUpdate(state, (s) => {
      next = s;
    });
    expect(outcome).toMatchObject({ status: "rolled-back", version: "1.0.0" });
    const restored = next as unknown as UpdateState;
    expect(restored.applied?.version).toBe("1.0.0");
    expect(restored.backup).toBeNull();
  });

  it("refuses to roll back without a backup", () => {
    state = { applied: { version: "1.2.0", assets: {} }, backup: null, rejected: null };
    expect(restoreUpdate(state)).toMatchObject({ status: "failed", detail: "no-backup" });
  });

  it("can still roll back after a rejection left the payload untouched", async () => {
    const old = toBase64(new TextEncoder().encode("last-good"));
    state = {
      applied: { version: "1.0.0", assets: { [assetUrl()]: old } },
      backup: null,
      rejected: null,
    };
    serve({ version: "1.2.0", assets: [{ url: assetUrl(), sha256: sha("wrong") }] });
    expect((await run()).status).toBe("rejected");
    // the rejection left `applied` untouched, so it is a safe rollback point
    const good = saved as UpdateState;
    state = { ...good, backup: good.applied };
    let next: UpdateState | null = null;
    const outcome = restoreUpdate(state, (s) => {
      next = s;
    });
    expect(outcome.status).toBe("rolled-back");
    const restored = next as unknown as UpdateState;
    expect(new TextDecoder().decode(fromBase64(restored.applied?.assets[assetUrl()] ?? ""))).toBe(
      "last-good",
    );
  });
});

describe("transport policy and defensive limits", () => {
  it("只允许 HTTPS 与本机 loopback 调试地址", () => {
    expect(isAllowedUpdateUrl("https://cdn.example.com/a.json")).toBe(true);
    expect(isAllowedUpdateUrl("http://127.0.0.1:8787/version.json")).toBe(true);
    expect(isAllowedUpdateUrl("http://localhost/version.json")).toBe(true);
    expect(isAllowedUpdateUrl("http://cdn.example.com/a.json")).toBe(false);
    expect(isAllowedUpdateUrl("ftp://cdn.example.com/a.json")).toBe(false);
    expect(isAllowedUpdateUrl("not a url")).toBe(false);
  });

  it("拒绝非 HTTPS 的清单地址，且不发出请求", async () => {
    const fetchImpl = vi.fn(globalThis.fetch);
    const outcome = await checkForUpdate({
      manifestUrl: "http://cdn.example.com/version.json",
      currentVersion: "1.0.0",
      state,
      fetchImpl,
    });
    expect(outcome).toMatchObject({ status: "failed", detail: "unsafe-manifest-url" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("拒绝清单里的非 HTTPS 资源地址", async () => {
    serve({
      version: "1.6.0",
      assets: [{ url: "http://cdn.example.com/a.txt", sha256: sha("a") }],
    });
    const fetchImpl = vi.fn(globalThis.fetch);
    const outcome = await checkForUpdate({
      manifestUrl: `${origin}/manifest.json`,
      currentVersion: "1.0.0",
      state,
      fetchImpl,
    });
    expect(outcome).toMatchObject({ status: "failed", detail: "unsafe-asset-url" });
    expect(fetchImpl).toHaveBeenCalledTimes(1); // 只拉了清单，资源请求未发出
  });

  it("超过单资源字节上限时直接失败，不写入状态", async () => {
    serve({
      version: "1.7.0",
      assets: [{ url: `${origin}/assets/small.txt`, sha256: sha("cover-v1") }],
    });
    const outcome = await checkForUpdate({
      manifestUrl: `${origin}/manifest.json`,
      currentVersion: "1.0.0",
      state,
      maxAssetBytes: 4,
    });
    expect(outcome).toMatchObject({ status: "failed" });
    expect(outcome.detail).toContain("asset-too-large");
    expect(state.applied?.version).toBe("1.0.0");
  });
});

describe("base64 codec", () => {
  it("round-trips every byte-length remainder", () => {
    for (const text of ["", "a", "ab", "abc", "abcd", "封面渐变"]) {
      const bytes = new TextEncoder().encode(text);
      expect(new TextDecoder().decode(fromBase64(toBase64(bytes)))).toBe(text);
    }
  });
});
