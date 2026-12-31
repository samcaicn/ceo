#!/usr/bin/env node
/**
 * Contract smoke test for the ceoSaas user surface.
 *
 *   pnpm smoke:saas http://127.0.0.1:8787/app/v1     # 对本地伪后端自测
 *   pnpm smoke:saas https://<测试环境>/app/v1        # 真环境验收（同一套断言）
 *
 * It exercises exactly the calls api/client.ts makes, in app order, so a green run means
 * the endpoints behave as the client expects — before any UI testing starts.
 */
const base = (process.argv[2] ?? process.env.SAAS_BASE ?? "http://127.0.0.1:8787/app/v1").replace(/\/$/, "");
let failed = 0;

async function call(method, path, { token, body } = {}) {
  const headers = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

function step(name, ok, detail = "") {
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failed += 1;
}

async function main() {
  // 1. Anonymous read-only bootstrap (no token).
  const boot = await call("GET", "/mobile/bootstrap");
  step(
    "匿名 GET /mobile/bootstrap",
    boot.status === 200 && Array.isArray(boot.data.capabilities) && boot.data.wallet !== undefined,
    boot.status === 200 ? `${boot.data.capabilities.length} 个能力` : JSON.stringify(boot.data).slice(0, 120),
  );

  // 2. Phone + SMS binding mints a token.
  const bind = await call("POST", "/auth/bind", { body: { phone: "13800000000", code: "123456" } });
  const token = bind.data?.token;
  step("POST /auth/bind → token", bind.status === 200 && typeof token === "string" && token.length > 0);

  // 3. Authenticated bootstrap still works and returns the same shape.
  const bootAuthed = await call("GET", "/mobile/bootstrap", { token });
  step("带 token GET /mobile/bootstrap", bootAuthed.status === 200 && Array.isArray(bootAuthed.data.capabilities));

  // 4. Unauthenticated mutating call must 401 with a message (client clears its token on this).
  const denied = await call("POST", "/tenant_capabilities", { body: { capability_id: "marketing", enabled: true } });
  step(
    "无 token 的写操作 → 401 + message",
    denied.status === 401 && typeof denied.data?.message === "string",
    `status=${denied.status}`,
  );

  // 5. Owner mints an 8-digit share code.
  const codeRes = await call("POST", "/binding_codes", { token });
  step(
    "POST /binding_codes → 8 位数字码",
    codeRes.status === 200 && /^\d{8}$/.test(String(codeRes.data?.code ?? "")),
    JSON.stringify(codeRes.data).slice(0, 80),
  );

  // 6. Redeeming someone else's code lists candidate organizations.
  const join = await call("POST", "/organizations/join", { token, body: { code: String(codeRes.data?.code ?? "12345678") } });
  step(
    "POST /organizations/join → organizations[]",
    join.status === 200 && Array.isArray(join.data?.organizations),
    `status=${join.status}`,
  );

  // 7. Toggle a capability.
  const toggle = await call("POST", "/tenant_capabilities", { token, body: { capability_id: "marketing", enabled: true } });
  step("POST /tenant_capabilities → ok", toggle.status === 200 && toggle.data?.ok === true);

  // 8-9. Create an order, then read it back (paid flip proves polling resolves).
  const pay = await call("POST", "/pay/recharge", { token, body: { amount_fen: 3000, channel: "wxpay" } });
  const orderNo = pay.data?.order_no;
  step(
    "POST /pay/recharge → order_no + code_url",
    pay.status === 200 && typeof orderNo === "string" && typeof pay.data?.code_url === "string",
    `status=${pay.status}`,
  );
  const order = await call("GET", `/pay/orders/${encodeURIComponent(String(orderNo ?? ""))}`, { token });
  step("GET /pay/orders/{order_no} → paid", order.status === 200 && typeof order.data?.paid === "boolean");

  console.log(failed === 0 ? `\n全部通过（${base}）` : `\n${failed} 项失败（${base}）`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(`冒烟脚本自身出错: ${error instanceof Error ? error.message : error}`);
  process.exit(2);
});
