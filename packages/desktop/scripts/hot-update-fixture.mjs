#!/usr/bin/env node
/**
 * Hot update fixture for CI (P2): 生成/托管一份可签名的热更夹具。
 *
 * 两个模式：
 *   1) `hot-update-fixture.mjs --out <dir> [--version 0.2.27] [--min-host 0.2.0]`
 *      生成 Ed25519 密钥、web-dist 压缩包、签名后的清单、公钥与 latest.yml 占位，
 *      stdout 打印 `PUBLIC_KEY_B64=<...>`（供 CI 注入 PENGUIN_HOT_PUBLIC_KEY）。
 *   2) `hot-update-fixture.mjs --serve --root <dir> --port <n> [--reuse]`
 *      复用 `--out` 生成的资产起本地 HTTP 服务：/healthz、/hot/stable.json（按实际端口
 *      现场签名）、/webdist-<version>.tgz、/update/latest.yml。模拟 Worker 的最小面。
 *
 * 签发口径与客户端一致：签名覆盖「剔除 sig 后的清单原文」的 SHA-256（manifestSignedPayload）。
 */
import { createHash, generateKeyPairSync, sign as edSign } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { parseArgs } from "node:util";
import zlib from "node:zlib";

function parseOptions(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      out: { type: "string" },
      serve: { type: "boolean", default: false },
      reuse: { type: "boolean", default: false },
      root: { type: "string" },
      port: { type: "string", default: "8791" },
      version: { type: "string", default: "0.2.27" },
      "min-host": { type: "string", default: "0.2.0" },
      host: { type: "string", default: "127.0.0.1" },
      marker: { type: "string", default: "<title>CEOBuddy hot CI</title>" },
    },
  });
  return values;
}

function tarHeader(name, data) {
  const block = Buffer.alloc(512);
  block.write(name.slice(0, 100), 0, "utf8");
  block.write("0000644\0", 100, "ascii");
  block.write("0000000\0", 108, "ascii");
  block.write("0000000\0", 116, "ascii");
  block.write(`${data.length.toString(8).padStart(11, "0")}\0`, 124, "ascii");
  block.write("00000000000\0", 136, "ascii");
  block.write("0", 156, "ascii");
  block.write("ustar\0", 257, "ascii");
  block.write("00", 263, "ascii");
  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += i >= 148 && i < 156 ? 32 : block[i];
  block.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "ascii");
  return block;
}

function makeTarGz(entries) {
  const parts = [];
  for (const entry of entries) {
    parts.push(tarHeader(entry.name, entry.data));
    parts.push(entry.data);
    const pad = (512 - (entry.data.length % 512)) % 512;
    if (pad > 0) parts.push(Buffer.alloc(pad));
  }
  parts.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(parts));
}

function loadOrCreateKeys(dir, reuse) {
  fs.mkdirSync(dir, { recursive: true });
  const privateKeyPath = path.join(dir, "private-key.pem");
  if (reuse && fs.existsSync(privateKeyPath)) {
    return {
      privateKey: fs.readFileSync(privateKeyPath, "utf8"),
      publicKeyB64: fs.readFileSync(path.join(dir, "public-key.txt"), "utf8").trim(),
    };
  }
  const keys = generateKeyPairSync("ed25519");
  fs.writeFileSync(privateKeyPath, keys.privateKey.export({ format: "pem", type: "pkcs8" }));
  const publicKeyB64 = keys.publicKey.export({ format: "der", type: "spki" }).toString("base64");
  fs.writeFileSync(path.join(dir, "public-key.txt"), `${publicKeyB64}\n`);
  return { privateKey: keys.privateKey, publicKeyB64 };
}

function manifestFor({ version, minHost, feedBase, archive, privateKey }) {
  const digest = createHash("sha256").update(archive).digest("hex");
  const obj = {
    version,
    minHost,
    web: { url: `${feedBase}/webdist-${version}.tgz`, sha256: digest, size: archive.length },
  };
  const payload = JSON.stringify(obj);
  const sig = edSign(null, createHash("sha256").update(payload, "utf8").digest(), privateKey);
  return `${JSON.stringify({ ...obj, sig: sig.toString("base64") })}\n`;
}

function writeOutputs(dir, values, keys, archive) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "webdist.tgz"), archive);
  fs.writeFileSync(path.join(dir, "marker.txt"), values.marker);
  fs.writeFileSync(
    path.join(dir, "meta.json"),
    `${JSON.stringify({ version: values.version, minHost: values["min-host"], hostVersion: "0.2.26" }, null, 2)}\n`,
  );
  fs.writeFileSync(path.join(dir, "latest.yml"), latestYml(values.version));
}

function latestYml(version) {
  const fakeSha = "AAAA";
  return [
    `version: ${version}`,
    "files:",
    `  - url: ceobuddy-desktop-${version}-win-x64.exe`,
    `    sha512: ${fakeSha}`,
    "    size: 1",
    `path: ceobuddy-desktop-${version}-win-x64.exe`,
    `sha512: ${fakeSha}`,
    "releaseDate: '2026-12-28T00:00:00.000Z'",
    "",
  ].join("\n");
}

async function serve(dir, values) {
  const metaPath = path.join(dir, "meta.json");
  const meta = fs.existsSync(metaPath)
    ? JSON.parse(fs.readFileSync(metaPath, "utf8"))
    : { version: values.version, minHost: values["min-host"] };
  const keys = loadOrCreateKeys(dir, values.reuse);
  const archivePath = path.join(dir, "webdist.tgz");
  if (!fs.existsSync(archivePath)) {
    const marker = fs.existsSync(path.join(dir, "marker.txt"))
      ? fs.readFileSync(path.join(dir, "marker.txt"), "utf8")
      : values.marker;
    writeOutputs(
      dir,
      { ...values, ...meta },
      keys,
      makeTarGz([{ name: "web-dist/index.html", data: Buffer.from(marker, "utf8") }]),
    );
  }
  const archive = fs.readFileSync(archivePath);
  const port = Number(values.port);
  const feedBase = `http://${values.host}:${port}`;
  const manifestText = manifestFor({
    version: meta.version,
    minHost: meta.minHost,
    feedBase,
    archive,
    privateKey: keys.privateKey,
  });

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", feedBase);
    const noStore = { "cache-control": "no-store" };
    if (url.pathname === "/healthz") {
      res.writeHead(200, { "content-type": "text/plain", ...noStore });
      res.end("ok");
      return;
    }
    if (url.pathname === "/hot/stable.json") {
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", ...noStore });
      res.end(manifestText);
      return;
    }
    if (url.pathname === `/webdist-${meta.version}.tgz`) {
      res.writeHead(200, { "content-type": "application/octet-stream", ...noStore });
      res.end(archive);
      return;
    }
    if (url.pathname === "/update/latest.yml") {
      res.writeHead(200, { "content-type": "text/yaml", ...noStore });
      res.end(latestYml());
      return;
    }
    res.writeHead(404, { "content-type": "text/plain", ...noStore });
    res.end("not found");
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, values.host, resolve);
  });
  process.stdout.write(
    `PORT=${port}\nPUBLIC_KEY_B64=${keys.publicKeyB64}\nVERSION=${meta.version}\n`,
  );
  process.on("SIGTERM", () => server.close(() => process.exit(0)));
  process.on("SIGINT", () => server.close(() => process.exit(0)));
}

async function main() {
  const values = parseOptions(process.argv.slice(2));
  if (!values.out && !values.root) {
    throw new Error("--out <dir> (generate) or --root <dir> --serve (serve) is required");
  }
  const dir = values.out ?? values.root;
  if (!dir) throw new Error("missing directory");
  if (values.serve) {
    await serve(dir, values);
    return;
  }
  const keys = loadOrCreateKeys(dir, false);
  const archive = makeTarGz([
    { name: "web-dist/index.html", data: Buffer.from(values.marker, "utf8") },
    {
      name: "web-dist/assets/app.js",
      data: Buffer.from(`console.log(${JSON.stringify(values.marker)})`),
    },
  ]);
  writeOutputs(dir, values, keys, archive);
  process.stdout.write(`PUBLIC_KEY_B64=${keys.publicKeyB64}\nVERSION=${values.version}\n`);
}

main().catch((err) => {
  process.stderr.write(`hot-update-fixture: ${(err && err.message) || err}\n`);
  process.exit(1);
});
