#!/usr/bin/env node
/**
 * Local stand-in for the ceoSaas user surface (`/app/v1/*`), so the app can be exercised
 * end-to-end before the real API exists. It implements the contract in
 * `mobile/ceoSaas接口需求_v1.md` — nothing here is a proposal, it mirrors what the client
 * already calls (api/client.ts). Point the app at it with:
 *
 *   VITE_API_BASE=http://127.0.0.1:8787/app/v1  pnpm dev:h5
 *
 * Auth model: `/mobile/bootstrap` is anonymously readable; every other endpoint requires
 * `Authorization: Bearer <token>` minted by /auth/bind or /auth/sso, and answers 401
 * { message } otherwise (which is what makes the client clear its stored token).
 */
import http from "node:http";

const PORT = Number(process.argv[2] ?? process.env.PORT ?? 8787);
let tokenCounter = 0;
/** order_no -> paid */
const orders = new Map();

const bootstrapPayload = () => ({
  organizations: [
    { id: "org-a", name: "醇香酒业", role: "owner", status: "active" },
    { id: "org-b", name: "第二组织", role: "member", status: "active" },
  ],
  currentOrgId: "org-a",
  capabilities: [
    {
      id: "marketing",
      name: "营销能力",
      category: "增长",
      description: "选题 → 提纲 → 初稿 → 校验 → 发布 → 复盘",
      media_json: {
        highlights: ["热点选题库", "多平台改写", "发布排期", "效果复盘"],
        boundary: "投放预算须走审批",
      },
    },
    {
      id: "service",
      name: "客服能力",
      category: "服务",
      description: "7×24 接待 → 答疑 → 工单 → 回访",
    },
  ],
  wallet: { balanceFen: 8800, todayRemainingFen: 1200 },
});

function send(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(data),
  });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

function hasToken(req) {
  return (req.headers.authorization ?? "").startsWith("Bearer ");
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  const path = url.pathname.replace(/\/$/, "");
  const method = req.method ?? "GET";
  try {
    if (path === "/app/v1/mobile/bootstrap" && method === "GET") {
      // Anonymous read-only view: no token required (§9-B2 of the design doc).
      return send(res, 200, bootstrapPayload());
    }

    if (path === "/app/v1/auth/bind" && method === "POST") {
      const body = await readBody(req);
      if (!/^1\d{10}$/.test(String(body.phone ?? "")) || String(body.code ?? "").length < 4) {
        return send(res, 400, { message: "手机号或验证码不正确" });
      }
      tokenCounter += 1;
      return send(res, 200, { token: `mock-token-${tokenCounter}` });
    }

    if (path === "/app/v1/auth/sso" && method === "POST") {
      const body = await readBody(req);
      tokenCounter += 1;
      return send(res, 200, { token: `mock-sso-${tokenCounter}`, provider: body.provider ?? "wechat" });
    }

    // Everything below needs an authenticated caller.
    if (!hasToken(req)) return send(res, 401, { message: "登录已过期" });

    if (path === "/app/v1/organizations/join" && method === "POST") {
      const body = await readBody(req);
      if (!/^\d{8}$/.test(String(body.code ?? ""))) {
        return send(res, 400, { message: "邀请码无效" });
      }
      return send(res, 200, { organizations: [{ id: "org-x", name: "受邀组织", status: "pending" }] });
    }

    if (path === "/app/v1/binding_codes" && method === "POST") {
      // Cloud-minted 8-digit code (TTL handled server-side; the mock never expires it).
      return send(res, 200, { code: "12345678" });
    }

    if (path === "/app/v1/tenant_capabilities" && method === "POST") {
      return send(res, 200, { ok: true });
    }

    if (path === "/app/v1/pay/recharge" && method === "POST") {
      const body = await readBody(req);
      if (!Number.isFinite(Number(body.amount_fen)) || !body.channel) {
        return send(res, 400, { message: "参数不完整" });
      }
      const orderNo = `MO${Date.now()}`;
      orders.set(orderNo, false);
      // The cloud returns a channel-native payload; the app hands it to the SDK.
      return send(res, 200, { order_no: orderNo, code_url: `https://pay.example.cn/${orderNo}` });
    }

    const orderMatch = path.match(/^\/app\/v1\/pay\/orders\/(.+)$/);
    if (orderMatch && method === "GET") {
      const orderNo = orderMatch[1];
      if (!orders.has(orderNo)) return send(res, 404, { message: "订单不存在" });
      // Paid after the first poll: proves the client's polling fallback resolves.
      orders.set(orderNo, true);
      return send(res, 200, { paid: true });
    }

    return send(res, 404, { message: `no route: ${method} ${path}` });
  } catch (error) {
    return send(res, 500, { message: error instanceof Error ? error.message : "服务器开小差" });
  }
});

server.listen(PORT, () => {
  console.log(`ceoSaas mock listening on http://127.0.0.1:${PORT}/app/v1`);
  console.log(`端上接入：VITE_API_BASE=http://127.0.0.1:${PORT}/app/v1 pnpm dev:h5`);
});
