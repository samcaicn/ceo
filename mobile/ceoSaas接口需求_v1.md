# ceoSaas 移动端接口需求 v1（交付开发）

> 用途：把 CEOBuddy 移动版（PR #1）已实现的端上调用，逐条转成后端可排期的字段级契约。
> 端上实现已完成并自带**伪后端 + 冒烟脚本**：`mobile/app/scripts/saas-mock.mjs`、
> `mobile/app/scripts/smoke-saas.mjs`。后端交付后，验收只需一条命令：
>
> ```
> pnpm smoke:saas https://ceobuddy-mobile.pages.dev/api
> ```
>
> 全部通过即视为联调就绪；不通过时按冒烟输出定位到具体接口。
> 端上对应代码：`mobile/app/src/api/client.ts`（请求层）、`src/types/index.ts`（类型）、
> `src/store/session.ts`（调用时序）。

---

## 1. 通用约定

| 项 | 约定 |
|---|---|
| Base URL | `https://ceobuddy-mobile.pages.dev/api`（唯一生产入口，移动端同域 Pages Function → Service Binding）；本地联调可用 `VITE_API_BASE` 覆盖 |
| 鉴权 | `Authorization: Bearer <token>`；token 由 R2/R3 签发，移动端落盘 `ceobuddy.token` |
| 匿名只读 | **仅** `GET /mobile/bootstrap` 允许无 token（游客浏览大厅/详情用公开视图）；其余接口一律要求 token |
| 错误格式 | 统一 JSON `{ "message": string, ... }`；HTTP 状态语义：400 参数、401 登录过期、403 无权限、404 资源不存在、500 服务端 |
| 401 行为 | 端上收到 401 会**清空本地 token**并提示「登录已过期」，引导回「我的」重新绑定 |
| 金额单位 | 分（`*_fen`），整数 |
| 时间/编码 | ISO 8601；UTF-8 JSON |

---

## 2. 接口清单

### R1 · 拉取启动数据（大厅首屏）

- **用途**：启动时拉组织、能力目录、钱包；未登录时为公开只读视图。
- **方法/路径**：`GET /mobile/bootstrap`
- **请求头**：可选 `Authorization`
- **响应 200**（字段与端上 `BootstrapPayload` 一一对应）：

```json
{
  "organizations": [{ "id": "org-a", "name": "醇香酒业", "role": "owner", "status": "active" }],
  "currentOrgId": "org-a",
  "capabilities": [
    {
      "id": "marketing",
      "name": "营销能力",
      "category": "增长",
      "description": "选题 → 提纲 → 初稿 → 校验 → 发布 → 复盘",
      "media_json": {
        "cover": "https://cdn/.../cover.jpg",
        "highlights": ["热点选题库", "多平台改写"],
        "boundary": "投放预算须走审批",
        "demoScript": { "question": "…", "answer": "…", "resultCard": { "title": "✓ …", "detail": "…" } }
      },
      "enabled": true,
      "requiredRole": "owner"
    }
  ],
  "wallet": { "balanceFen": 8800, "todayRemainingFen": 1200 }
}
```

- **media_json 说明**（对应设计文档 §9-B1）：`cover` / `demoGif` / `demoVideo` 为可选素材 URL；缺省字段端上不渲染对应位置（反黑盒规则）。`demoScript.question/answer` 必填，`resultCard` 可选。
- **status 取值**：`active | applying`（镜像 memberships/join_requests）。
- **错误**：5xx 时端上回落演示目录（`api/mock.ts`），不阻塞浏览。

### R2 · 手机号 + 短信码绑定

- **用途**：「我的」绑定身份，换 token。
- **方法/路径**：`POST /auth/bind`
- **请求体**：`{ "phone": "13800000000", "code": "123456" }`
- **响应 200**：`{ "token": "<string>" }`
- **错误**：400 `{ "message": "手机号或验证码不正确" }`；端上 toast 原样展示 message。

### R3 · SSO 一键登录

- **方法/路径**：`POST /auth/sso`
- **请求体**：`{ "provider": "wechat" }`（provider 命名待确认，见 §7-Q3）
- **响应 200**：`{ "token": "<string>", "provider": "wechat" }`

### R4 · 生成我的分享码（8 位数字）

- **用途**：「我的」页「我的分享码」，云端铸码（端上不派生）。
- **方法/路径**：`POST /binding_codes`
- **鉴权**：必需
- **响应 200**：`{ "code": "12345678" }`（8 位纯数字）
- **约定**：TTL 10 分钟（复用现行 binding_codes）；同一账号可重复生成。
- **备注**：端上一键复制，只做系统剪贴板，不含链接（消息零 URL 铁律同样约束 App 文案）。

### R5 · 输入邀请码加入组织

- **方法/路径**：`POST /organizations/join`
- **请求体**：`{ "code": "12345678" }`
- **响应 200**：`{ "organizations": [{ "id": "org-x", "name": "受邀组织", "status": "pending" }] }`
- **约定**：语义与设计文档 §5.2 一致——先自动加入、后审批；`status` 回传申请态。候选组织结构与审批流返回形态待确认（§7-Q2）。

### R6 · 开通 / 关闭能力

- **方法/路径**：`POST /tenant_capabilities`
- **请求体**：`{ "capability_id": "marketing", "enabled": true }`
- **响应 200**：`{ "ok": true }`
- **错误**：400 `{ "message": "额度不足" }`（端上开通失败会**回滚乐观更新**并 toast message）。

### R7 · 支付预下单

- **方法/路径**：`POST /pay/recharge`
- **请求体**：`{ "amount_fen": 3000, "channel": "wxpay" }`（channel ∈ `wxpay | alipay`）
- **响应 200**：`{ "order_no": "MO...", "code_url": "<渠道原生参数>" }`
- **约定**：`code_url` 的载荷形状按渠道（微信 orderInfo / 支付宝 tradeNO），端上透传给 SDK（§7-Q4）；真实商户凭证不下发端上。

### R8 · 查询订单支付结果

- **方法/路径**：`GET /pay/orders/{order_no}`
- **响应 200**：`{ "paid": true }`
- **约定**：服务端回调为准；端上以 2s 间隔轮询、最多 30 次兜底，超时提示「以服务端回调为准」。

---

## 3. 页面 → 接口映射（端上使用点）

| 页面 | 动作 | 接口 |
|---|---|---|
| 大厅 / 详情 | 启动、切换组织 | R1 |
| 我的 · 绑定身份 | 手机号+验证码 / SSO | R2 / R3 |
| 我的 · 加入组织 | 输入 8 位码 | R5 |
| 我的 · 我的分享码 | 生成 | R4 |
| 大厅 / 详情 | 开通开关 | R6 |
| 我的 · 钱包 | 充值预下单 → 原生支付 → 轮询 | R7 → SDK → R8 |

## 4. 验收方式

```bash
pnpm mock:saas                    # 起本地伪后端 :8787
pnpm smoke:saas http://127.0.0.1:8787/api       # 契约自测（10 步全绿）
pnpm smoke:saas https://ceobuddy-mobile.pages.dev/api  # 后端交付验收（同一套断言）
```

冒烟覆盖：匿名 bootstrap → **匿名设备注册（幂等）** → 绑定拿 token → 带 token bootstrap → **无 token 写操作必须 401** → 生成分享码（8 位数字）→ 邀请码加入 → 能力开关 → 预下单 → 订单查询。任一失败即非零退出并打印差异。

## 5. 优先级建议

- **P0（联调必需）**：R1、R2、R6、R4/R5（构成大厅可用 + 绑定 + 开通 + 分享闭环）
- **P1**：R3、R7、R8（SSO 与支付沙盒）
- **P2**：设备身份相关（若做云侧「一机一码」，见 §7-Q5）

## 6. 测试环境需求（交付前提）

- 测试环境 Base URL 可达、可匿名访问 R1；
- 一个可收短信码的测试手机号（或测试环境固定验证码）；
- 支付沙盒（微信/支付宝）与一笔可回调的测试单。

## 7. 待确认项（Open Questions）

| # | 问题 | 影响 |
|---|---|---|
| Q1 | 测试环境地址、账号/邀请码发放方式 | 阻塞全部联调 |
| Q2 | `/organizations/join` 返回结构是否对齐现行 `complete.ts` 的 candidateOrgs/审批语义；`status=pending` 取值 | R5 字段形态 |
| Q3 | SSO provider 在目录中的准确命名 | R3 入参 |
| Q4 | `code_url` 各渠道字段名（微信 orderInfo / 支付宝 tradeNO）与回调地址配置 | R7/R8 支付打通 |
| Q5 | 「一机一码」若指**云侧设备身份**（防共享账号）：是否新增设备登记/比对接口？当前端上指纹仅为本地门禁，不上传生物特征 | 新功能，需产品+后端共同定义 |
| Q6 | 限流策略（bootstrap 频率、binding_codes 频率） | 端上重试与体验 |

---

*文档版本 v1 · 2026-12-31 · 配套代码：PR #1（`feat/mobile-app`）*
