#!/usr/bin/env node
/**
 * Contract smoke test for the ceoSaas user surface.
 *
 *   pnpm smoke:saas https://ceobuddy-mobile.pages.dev/mobile/api   # 生产验收（统一入口）
 *   pnpm smoke:saas http://127.0.0.1:8787/api                        # 对本地伪后端全链路自测
 *   pnpm smoke:saas <base> --readonly                                 # 无账号环境：只验匿名读 + 设备注册 + 401 语义
 *
 * Uses node:http(s) on purpose: global fetch misbehaves on some Windows/undici setups,
 * and this script is the acceptance gate for a real deployment.
 */
import http from "node:http";
import https from "node:https";

const argv = process.argv.slice(2);
const readOnly = argv.includes("--readonly");
const base = (argv.find((arg) => !arg.startsWith("--")) ??
  process.env.SAAS_BASE ??
  "http://127.0.0.1:8787/api").replace(/\/$/, "");
let failed = 0;

function request(method, path, { token, body } = {}) {
  const url = new URL(`${base}${path}`);
  const payload = body === undefined ? null : JSON.stringify(body);
  const headers = { accept: "application/json" };
  if (payload) {
    headers["content-type"] = "application/json";
    headers["content-length"] = Buffer.byteLength(payload);
  }
  if (token) headers.authorization = `Bearer ${token}`;
  const transport = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = transport.request(
      { hostname: url.hostname, port: url.port, path: `${url.pathname}${url.search}`, method, headers, timeout: 20000 },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => {
          let parsed = data;
          try {
            parsed = JSON.parse(data);
          } catch {
            /* non-JSON body stays text */
          }
          resolve({ status: res.statusCode ?? 0, data: parsed });
        });
      },
    );
    req.on("timeout", () => {
      req.destroy();
      reject(new Error(`${method} ${path} timed out`));
    });
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function step(name, ok, detail = "") {
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failed += 1;
}

async function main() {
  // 1. Anonymous read-only bootstrap (no token).
  const boot = await request("GET", "/mobile/bootstrap");
  step(
    "匿名 GET /mobile/bootstrap",
    boot.status === 200 && Array.isArray(boot.data.capabilities),
    boot.status === 200 ? `${boot.data.capabilities.length} 个能力` : JSON.stringify(boot.data).slice(0, 120),
  );

  // 2. Unauthenticated mutating call must 401 with a message (the client clears its token on this).
  const denied = await request("POST", "/tenant_capabilities", {
    body: { capability_id: "marketing", enabled: true },
  });
  step(
    "无 token 的写操作 → 401 + message",
    denied.status === 401 && typeof denied.data?.message === "string",
    `status=${denied.status}`,
  );

  // 3. Anonymous device sign-in: the same fingerprint resolves to the same device_id, so an
  //    uninstall/reinstall that kept its durable anchor recovers the cloud record. Each call
  //    issues a fresh 30-day token (the service is stateless), so only the id must be stable;
  //    the client stores the newest token and replays it as X-Device-Id / X-Device-Token.
  const payload = { fingerprint: "smoke-fingerprint", platform: "devtools" };
  const device = await request("POST", "/devices/register", { body: payload });
  const deviceAgain = await request("POST", "/devices/register", { body: payload });
  const stableDevice =
    typeof device.data?.device_id === "string" &&
    typeof deviceAgain.data?.device_id === "string" &&
    deviceAgain.data.device_id === device.data.device_id &&
    typeof device.data?.device_token === "string" &&
    !!device.data.device_token &&
    typeof deviceAgain.data?.device_token === "string" &&
    !!deviceAgain.data.device_token;
  step(
    "匿名 POST /devices/register → 同指纹稳定 device_id + 新设备令牌",
    device.status === 200 && deviceAgain.status === 200 && stableDevice,
    `status=${device.status}/${deviceAgain.status} created=${String(device.data?.created)}→${String(deviceAgain.data?.created)}`,
  );

  if (readOnly) {
    console.log(failed === 0 ? `\n只读验收通过（${base}）` : `\n${failed} 项失败（${base}）`);
    process.exit(failed === 0 ? 0 : 1);
  }

  // 4+. Full chain (needs a test account: phone must receive an SMS code).
  const bind = await request("POST", "/auth/bind", { body: { phone: "13800000000", code: "123456" } });
  const token = bind.data?.token;
  step("POST /auth/bind → token", bind.status === 200 && typeof token === "string" && token.length > 0);

  const bootAuthed = await request("GET", "/mobile/bootstrap", { token });
  step("带 token GET /mobile/bootstrap", bootAuthed.status === 200 && Array.isArray(bootAuthed.data.capabilities));

  const codeRes = await request("POST", "/binding_codes", { token });
  step(
    "POST /binding_codes → 8 位数字码",
    codeRes.status === 200 && /^\d{8}$/.test(String(codeRes.data?.code ?? "")),
    JSON.stringify(codeRes.data).slice(0, 80),
  );

  const join = await request("POST", "/organizations/join", {
    token,
    body: { code: String(codeRes.data?.code ?? "12345678") },
  });
  step(
    "POST /organizations/join → organizations[]",
    join.status === 200 && Array.isArray(join.data?.organizations),
    `status=${join.status}`,
  );

  const toggle = await request("POST", "/tenant_capabilities", {
    token,
    body: { capability_id: "marketing", enabled: true },
  });
  step("POST /tenant_capabilities → ok", toggle.status === 200 && toggle.data?.ok === true);

  const pay = await request("POST", "/pay/recharge", {
    token,
    body: { amount_fen: 3000, channel: "wxpay" },
  });
  const orderNo = pay.data?.order_no;
  step(
    "POST /pay/recharge → order_no + code_url",
    pay.status === 200 && typeof orderNo === "string" && typeof pay.data?.code_url === "string",
    `status=${pay.status}`,
  );
  const order = await request("GET", `/pay/orders/${encodeURIComponent(String(orderNo ?? ""))}`, { token });
  step("GET /pay/orders/{order_no} → paid", order.status === 200 && typeof order.data?.paid === "boolean");

  console.log(failed === 0 ? `\n全部通过（${base}）` : `\n${failed} 项失败（${base}）`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(`冒烟脚本自身出错: ${error instanceof Error ? error.message : error}`);
  process.exit(2);
});
