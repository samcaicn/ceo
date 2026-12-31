# PR：ceosaas-admin Pages 增加 `/mobile/api` 转发入口（MOBILE binding）

> 补丁文件：`ceosaas-admin-mobile-api-v1.patch`
> 目标仓库：`ceoSaas`（`pages-admin` 项目）
> 影响面：**纯新增前缀与绑定**，不改任何既有路由、函数、绑定与环境变量。

## 1. 背景与目的

CEOBuddy 移动客户端已确定采用纯原生实现，其唯一对外入口约定为管理后台 Pages 的
`/mobile/api`：

```
移动端 App ──HTTPS──> ceosaas-admin.pages.dev/mobile/api/<path>
                    ──Functions 薄转发──> Service Binding MOBILE
                    ──> Worker ceosaas-mobile-api（上游路径 /api/<path>）
```

现有 `functions/api/[[path]].js` 是管理台自身的 `/api/*` 通道（binding API）。
移动用户面与后台管理面发布节奏不同，因此新增独立前缀 `/mobile/api` 与独立 binding
`MOBILE`，避免移动端发版/联调影响 admin 生产业务。Workers 之间仍走 binding，无公网直连。

## 2. 变更清单

| 文件 | 变更 |
|---|---|
| `pages-admin/functions/mobile/api/[[path]].js` | 新增。捕获 `/mobile/api/*` 与精确的 `/mobile/api`，归一化为上游 `/api...` 后经 `env.MOBILE.fetch` 转发 |
| `pages-admin/wrangler.toml` | 新增 `[[env.production.services]]`：`binding = "MOBILE"`、`service = "ceosaas-mobile-api"` |
| `pages-admin/test/mobile-api-proxy.test.ts` | 新增 5 个用例的单测 |

合计 +168/-1 行。

## 3. 行为规则

- **路径归一化**：`/mobile/api/bootstrap` → `/api/bootstrap`；精确 `/mobile/api` → `/api`；
  其余 `/mobile/api/**` → `/api/**`。不匹配该前缀的请求不受本函数影响。
- **透传**：method、query、request headers、request body 原样转发；移动端接口均为小体积 JSON，
  body 先读成 `ArrayBuffer` 再转发（避免流式 body 需要 `duplex` 选项，且保持实体与
  Content-Length 一致）。
- **响应**：除 `content-encoding` / `transfer-encoding`（交由边缘重新编码分帧）外原样回传；
  强制 `cache-control: no-store`，防止登录态/设备态响应被缓存。
- **鉴权**：不在 Function 层做额外鉴权，Authorization 与设备头透传给移动后端判定。

## 4. 部署前提（重要）

1. `ceosaas-mobile-api` Worker 需已存在且其路由按 `ROUTE_PREFIX='/api'` 剥离前缀。
2. 部署方式沿用项目现有流程：
   ```bash
   cd pages-admin
   wrangler pages deploy . --project-name ceosaas-admin
   ```
   本地校验：`wrangler pages functions build`（已执行通过）。
3. 若部署环境未启用声明式 `services`，需在 Dashboard 为该 Pages 项目补一条
   Service Binding：`MOBILE` → `ceosaas-mobile-api`，否则 `/mobile/api` 会 500。
4. **在部署完成前，原生端无法真实联调**（当前只能走内置离线演示回落）。

## 5. 回归与验证

```bash
# 单测（5/5 通过）
node --experimental-strip-types --test pages-admin/test/mobile-api-proxy.test.ts

# 本地构建校验（不触发部署）
cd pages-admin && wrangler pages functions build
```

用例覆盖：正常路径改写、精确 `/mobile/api`、POST body/header 透传与错误文案、
query 保留、响应头透传/no-store/分帧头丢弃。

## 6. 风险与回滚

- 新增前缀与既有 `/api`、静态资源、`_worker.js` 路由无重叠；不改写任何既有逻辑。
- 回滚：移除 `wrangler.toml` 中该 `services` 条目与 `functions/mobile/` 目录即可，
  或先在 Dashboard 解绑 `MOBILE`。
- 待确认项：生产 Pages 项目是否允许通过 `wrangler.toml` 声明式新增 services；
  自定义域/邮件保护等边缘策略对 `/mobile/api` 是否与主站一致（默认继承）。

## 7. 联系与配套

- 移动端实现与契约守护见 `mobile/native/README.md`、`ApiContractTest`。
- 接口字段级契约见 `mobile/ceoSaas接口需求_v1.md`（R0-R8）。
