# ceoSaas 移动端接口需求 v1（交付开发）

> 用途：把 CEOBuddy 移动版（PR #1）已实现的端上调用，逐条转成后端可排期的字段级契约。
> 端上实现已完成并自带**伪后端 + 冒烟脚本**：`mobile/app/scripts/saas-mock.mjs`、
> `mobile/app/scripts/smoke-saas.mjs`。后端交付后，验收只需一条命令：
>
> ```
> pnpm smoke:saas https://ceobuddy-mobile.pages.dev/mobile/api
> ```
>
> 全部通过即视为联调就绪；不通过时按冒烟输出定位到具体接口。
> 端上对应代码：`mobile/app/src/api/client.ts`（请求层）、`src/types/index.ts`（类型）、
> `src/store/session.ts`（调用时序）。

---

## 1. 通用约定

| 项 | 约定 |
|---|---|
| Base URL | **原生客户端**：`https://ceosaas-admin.pages.dev/mobile/api`（管理后台 Pages Function → Service Binding MOBILE → ceosaas-mobile-api，代理侧重写为后端 `/api` 前缀；补丁见 `mobile/native/patches/`）。**H5（1.3.0，待退役）**：沿用 `https://ceobuddy-mobile.pages.dev/mobile/api`，本地联调可用 `VITE_API_BASE` 覆盖；旧 `/api` 入口仅作过渡别名。两端共用同一套上游接口与鉴权语义 |
| 鉴权 | `Authorization: Bearer <token>`；token 由 R2/R3 签发，移动端落盘 `ceobuddy.token` |
| 设备头 | 可选 `X-Device-Id` / `X-Device-Token`，**必须成对出现**；设备令牌 TTL 30 天，由 R0 签发 |
| 匿名只读 | **仅** `GET /mobile/bootstrap` 允许无 token（游客浏览大厅/详情用公开视图）；其余接口一律要求 token |
| 错误格式 | 统一 JSON `{ "message": string, ... }`；HTTP 状态语义：400 参数、401 登录过期、403 无权限、404 资源不存在、500 服务端 |
| 401 行为 | 端上收到 401 会**清空本地 token**并提示「登录已过期」，引导回「我的」重新绑定 |
| 金额单位 | 分（`*_fen`），整数 |
| 时间/编码 | ISO 8601；UTF-8 JSON |

---

## 2. 接口清单

### R0 · 设备指纹注册与校验（一机一码）

- **用途**：启动时静默登记设备，云端按指纹幂等返回同一 `device_id`，供绑定/SSO 写死「一机一码」与防共享账号。
- **方法/路径**：`POST /devices/register`
- **请求体**：

```json
{
  "fingerprint": "sha256(app-salt|platform|stable-signal)，端上生成，≤4096",
  "platform": "android | ios | harmony | devtools | unknown",
  "model": "Pixel 8（可选，≤64）",
  "device_id": "dev_xxx（仅本地已有凭证时回传）"
}
```

- **响应 200**：

```json
{ "device_id": "dev_xxx", "device_token": "mbd1.xxx", "created": false }
```

- **幂等**：同一 `fingerprint` 始终返回同一 `device_id`（`created=false`）；每次调用可重签 `device_token`（无状态实现），端上保存最新值并在后续请求成对携带 `X-Device-Id` / `X-Device-Token`。
- **冲突**：`device_id` 与 `fingerprint` 不匹配返回 `409 {"message":"设备标识冲突"}`；端上会清掉本地 id/token 后**不带 device_id** 重签，由指纹恢复原记录。
- **绑定关联**：`/auth/bind`、`/auth/sso` 收到合法 `X-Device-*` 时把 `did` 写入会话令牌；缺失时不强制（兼容老端）。
- **隐私**：云端只存 `sha256(fingerprint)`；端上不上传 IMEI/MAC/OAID 原文。
- **联调观察项**：生产 `https://ceobuddy-mobile.pages.dev/mobile/api/devices/register` 曾出现单次 200 后连续 20s 超时；请服务端排查 worker 冷启动/限流策略，并明确 429 时返回 `Retry-After`，不要长挂起。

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
  "wallet": { "remaining_msgs": 1200, "limit_msgs": 20000, "used_msgs": 18800 }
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
- **约定**：TTL **7 天**（2027-01-01 改版后产品口径，渠道分享场景；此前文档写的 10 分钟作废）；同一账号可重复生成。
- **备注**：端上一键复制，只做系统剪贴板，不含链接（消息零 URL 铁律同样约束 App 文案）。

### R5 · 输入邀请码加入组织

- **方法/路径**：`POST /organizations/join`
- **请求体**：`{ "code": "12345678" }`
- **响应 200**：`{ "organizations": [{ "id": "org-x", "name": "受邀组织", "status": "pending" }] }`
- **约定**：语义与设计文档 §5.2 一致——先自动加入、后审批；`status` 回传申请态。候选组织结构与审批流返回形态待确认（§7-Q2）。

### R5B · 切换当前组织

- **方法/路径**：`POST /organizations/switch`
- **请求体**：`{ "tenant_id": "org-x" }`
- **响应 200**：`{ "current_org_id": "org-x", "organizations": [{ "id": "org-a", "name": "醇香酒业", "role": "owner", "status": "active" }] }`
- **约定**：服务端写 `members.current_tenant_id`；端上不留第二份归属（旧版本地 ORG_KEY 已废弃）。H5 与原生同口径。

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

### R9 · 崩溃堆栈上报（诊断，best-effort）

- **用途**：release 诊断包把未捕获异常堆栈上报云端，服务端 D1 可直接查真机崩溃，不必用户复制粘贴。
- **方法/路径**：`POST /mobile/api/crash-reports`
- **鉴权**：不需要 token；可选 `X-Device-Id` / `X-Device-Token`（成对）。
- **请求体**：`{ trace, version_name, version_code, android_release, android_sdk, manufacturer, model }`；响应 `{ ok: true }`。
- **存储**：新表 `mobile_crash_reports`；字段级定义、路由片段与验收命令见 `mobile/native/patches/PR说明-ceosaas-mobile-crash-report.md`（迁移补丁 `ceosaas-mobile-crash-report-v1.patch`）。
- **端上行为**：仅在 `BuildConfig.CRASH_CAPTURE`（诊断包）开启时上报；任何失败静默，不阻断启动。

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
pnpm smoke:saas http://127.0.0.1:8787/mobile/api       # 契约自测（10 步全绿）
pnpm smoke:saas https://ceobuddy-mobile.pages.dev/mobile/api  # 后端交付验收（同一套断言）
```

冒烟覆盖：匿名 bootstrap → **匿名设备注册（幂等）** → 绑定拿 token → 带 token bootstrap → **无 token 写操作必须 401** → 生成分享码（8 位数字）→ 邀请码加入 → 能力开关 → 预下单 → 订单查询。任一失败即非零退出并打印差异。

## 5. 优先级建议

- **P0（联调必需）**：R1、R2、R6、R4/R5（构成大厅可用 + 绑定 + 开通 + 分享闭环）
- **P1**：R3、R7、R8（SSO 与支付沙盒）
- **P0（设备指纹专项）**：R0 的幂等、409 恢复、`X-Device-*` 校验与 bind/SSO 的 `did` 关联必须完成真机回归（含卸载重装）。
- **P2**：设备数据删除/换机解绑等合规与运营能力（见 §7-Q5）。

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
| Q5a | 云侧设备身份方案已定为 R0（指纹幂等注册 + `X-Device-*` + 会话 `did`）。仍需确认：同一账号可绑定几台设备？换机/解绑接口是什么？ | 一机一码策略与账号迁移 |
| Q5b | iOS 跨安装一致性是否必须？Apple 不保证 Keychain 在删除 App 后保留，端上不采集 IDFA/IDFV；如必须，需评估 DeviceCheck/App Attest 或服务端账号恢复 | iOS 设备指纹承诺 |
| Q5c | 用户注销/删除数据时，设备记录与会话令牌的清理口径与接口；OAID 合规披露 | 隐私合规 |
| Q5d | `device_token` 是每次注册重签（现状，端上兼容），还是未过期时复用？需写入契约避免验收歧义 | R0 验收断言 |
| Q5e | `/devices/register` 限流与超时表现（生产观察到 20s 挂起），SLO 与 429/`Retry-After` 语义 | 弱网体验与联调稳定性 |
| Q6 | 限流策略（bootstrap 频率、binding_codes 频率） | 端上重试与体验 |

---

*文档版本 v1.3 · 2027-01-01 · R1 钱包字段改条数口径（remaining_msgs/limit_msgs/used_msgs）、R4 TTL 改 7 天、新增 R5B 切换组织；配套整理页《移动版v1与H5改版需求整理_v1.md》*
