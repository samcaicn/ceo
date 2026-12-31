/**
 * Hot update loader end-to-end (P2): the real module against a real HTTP server and a real
 * userData directory.
 *
 * 单测（hot-update.test.ts）用注入 fetch 覆盖分支；这里跑真实链路：本机 HTTP 提供
 * `/hot/stable.json` 与 tar.gz，runHotUpdateCheck 完成「取清单 → 验签 → 下载 → 校验 →
 * staging 晋级 → 下次启动挂载」全流程，并验证再次启动不会再装、升级后 previous 保留旧版本。
 * 双平台运行（ubuntu/windows）以覆盖 Windows 的 rename/rm 与路径语义。
 */
import { createHash, generateKeyPairSync, sign as edSign, type KeyObject } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";
import {
  hotOverlayWebDist,
  readHotState,
  runHotUpdateCheck,
  type HotFetch,
} from "../src/hot-update.js";

const HOST_VERSION = "0.2.26";

interface Round {
  archive: Buffer;
  manifestText: string;
}

const servers: Array<() => Promise<void>> = [];
const tempDirs: string[] = [];

afterAll(async () => {
  for (const close of servers) await close();
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

function tarHeader(name: string, data: Buffer, type = "0"): Buffer {
  const block = Buffer.alloc(512);
  block.write(name.slice(0, 100), 0, "utf8");
  block.write("0000644\0", 100, "ascii");
  block.write("0000000\0", 108, "ascii");
  block.write("0000000\0", 116, "ascii");
  block.write(`${data.length.toString(8).padStart(11, "0")}\0`, 124, "ascii");
  block.write("00000000000\0", 136, "ascii");
  block.write(type, 156, "ascii");
  block.write("ustar\0", 257, "ascii");
  block.write("00", 263, "ascii");
  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += i >= 148 && i < 156 ? 32 : block[i]!;
  block.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "ascii");
  return block;
}

function makeTarGz(entries: Array<{ name: string; data: Buffer; type?: string }>): Buffer {
  const parts: Buffer[] = [];
  for (const entry of entries) {
    const data = entry.data;
    parts.push(tarHeader(entry.name, data, entry.type ?? "0"));
    parts.push(data);
    const pad = (512 - (data.length % 512)) % 512;
    if (pad > 0) parts.push(Buffer.alloc(pad));
  }
  parts.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(parts));
}

/** 发布流水线的签发口径：签名覆盖「去 sig 清单原文」的 SHA-256。 */
function signManifest(obj: Record<string, unknown>, privateKey: KeyObject): string {
  const payload = JSON.stringify(obj);
  const sig = edSign(null, createHash("sha256").update(payload, "utf8").digest(), privateKey);
  return JSON.stringify({ ...obj, sig: sig.toString("base64") });
}

function buildRound(
  version: string,
  marker: string,
  privateKey: KeyObject,
  feedBase: string,
): Round {
  const archive = makeTarGz([
    { name: "web-dist/index.html", data: Buffer.from(marker, "utf8") },
    { name: "web-dist/assets/app.js", data: Buffer.from(`console.log(${JSON.stringify(marker)})`) },
  ]);
  const digest = createHash("sha256").update(archive).digest("hex");
  const obj = {
    version,
    minHost: "0.2.0",
    web: { url: `${feedBase}/webdist-${version}.tgz`, sha256: digest, size: archive.length },
  };
  return { archive, manifestText: signManifest(obj, privateKey) };
}

interface HandlerResponse {
  status: number;
  body: Buffer;
  contentType?: string;
}

function startServer(
  handler: (url: URL) => HandlerResponse | null | Promise<HandlerResponse | null>,
): Promise<number> {
  const server = http.createServer((req, res) => {
    void (async () => {
      let response: HandlerResponse | null;
      try {
        response = await handler(new URL(req.url ?? "/", "http://127.0.0.1"));
      } catch {
        res.writeHead(500, { "content-type": "text/plain" });
        res.end("fixture error");
        return;
      }
      if (response === null) {
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("not found");
        return;
      }
      res.writeHead(response.status, {
        "content-type": response.contentType ?? "application/octet-stream",
        "cache-control": "no-store",
      });
      res.end(response.body);
    })();
  });
  return new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new Error("no server port"));
        return;
      }
      servers.push(() => new Promise<void>((done) => server.close(() => done())));
      resolve(address.port);
    });
  });
}

const fetchFn: HotFetch = (url, init) => fetch(url, init);

describe("runHotUpdateCheck (real HTTP + filesystem)", () => {
  it("applies, mounts on next launch, then keeps the previous round when upgraded", async () => {
    const keys = generateKeyPairSync("ed25519");
    const publicKeyB64 = keys.publicKey.export({ format: "der", type: "spki" }).toString("base64");
    const markers = new Map(
      Object.entries({
        "0.2.27": "<title>CEOBuddy hot A</title>",
        "0.2.28": "<title>CEOBuddy hot B</title>",
      }),
    );

    // 端口先定，再构造带绝对 url 的清单；服务端模拟 Worker 的版本推进（rollout）。
    let servedVersion = "0.2.27";
    let feedBase = "";
    const port = await startServer((url) => {
      const roundFor = (version: string): Round | null => {
        const marker = markers.get(version);
        if (marker === undefined || feedBase === "") return null;
        return buildRound(version, marker, keys.privateKey, feedBase);
      };
      if (url.pathname === "/hot/stable.json") {
        const round = roundFor(servedVersion);
        if (round === null) return null;
        return {
          status: 200,
          contentType: "application/json; charset=utf-8",
          body: Buffer.from(round.manifestText),
        };
      }
      const match = /^\/webdist-(.+)\.tgz$/.exec(url.pathname);
      if (match !== null) {
        const round = roundFor(match[1]!);
        if (round === null) return null;
        return { status: 200, body: round.archive };
      }
      return null;
    });
    feedBase = `http://127.0.0.1:${port}`;

    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "ceobuddy-hot-e2e-"));
    tempDirs.push(userData);

    const common = {
      channel: "stable" as const,
      feedBase: `http://127.0.0.1:${port}`,
      publicKey: publicKeyB64,
      userDataDir: userData,
      hostVersion: HOST_VERSION,
      fetchFn,
    };

    const first = await runHotUpdateCheck(common);
    expect(first.kind).toBe("applied");
    expect(readHotState(userData)?.version).toBe("0.2.27");
    const overlay = hotOverlayWebDist(userData);
    expect(overlay).not.toBeNull();
    expect(fs.readFileSync(path.join(overlay!, "index.html"), "utf8")).toContain("hot A");

    // 第二次：状态文件已记录该版本 → 不再下载。
    const second = await runHotUpdateCheck(common);
    expect(second.kind).toBe("already-applied");

    // 升级一轮：旧 current 让位 previous，新 current 生效。
    servedVersion = "0.2.28";
    const third = await runHotUpdateCheck(common);
    expect(third.kind).toBe("applied");
    expect(readHotState(userData)?.version).toBe("0.2.28");
    expect(
      fs.readFileSync(path.join(hotOverlayWebDist(userData)!, "index.html"), "utf8"),
    ).toContain("hot B");
    const previousIndex = path.join(userData, "hot", "previous", "web-dist", "index.html");
    expect(fs.readFileSync(previousIndex, "utf8")).toContain("hot A");
  });
});
