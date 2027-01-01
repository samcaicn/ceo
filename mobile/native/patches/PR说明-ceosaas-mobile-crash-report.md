# PR：ceosaas-mobile-api 增加崩溃上报端点（POST /api/crash-reports）

> 目标仓库：`ceoSaas`（Worker `ceosaas-mobile-api`，D1 库 `mobile_api_state`）
> 补丁文件：`ceosaas-mobile-crash-report-v1.patch`（仅含新增迁移 SQL；路由需按目标仓库实际分发文件落地，代码片段见 §4）
> 影响面：**纯新增**，不改任何既有路由/表/绑定。
> 端上配套：`ApiPaths.CRASH_REPORT`、`MobileRepository.reportCrash()`（best-effort，失败不阻断启动）。

## 1. 背景与目的

原生 App 0.1.6 起在 release 包内开启崩溃抓取：未捕获异常会写入
`SharedPreferences(ceobuddy_state).last_crash` 与 `getExternalFilesDir(null)/ceobuddy-crash.txt`，
下次启动弹窗展示。但**服务端看不到**，排查依赖用户手动复制。本端点让 App 在弹窗前
顺带把堆栈上报云端，真机问题可直接在 D1 查。

契约保持既有约定：匿名可报（可选携带 `X-Device-Id`/`X-Device-Token`），小体积 JSON，
统一错误格式 `{"message": string}`。

## 2. 接口定义

| 项 | 值 |
|---|---|
| 对外路径 | `POST /mobile/api/crash-reports`（pages-admin 薄转发后上游为 `/api/crash-reports`） |
| 鉴权 | 不需要 token；可选设备头 |
| 请求体 | 见下 |
| 响应 200 | `{ "ok": true }` |

```json
{
  "trace": "java.lang.RuntimeException: ...\n\tat ...",   // 必填，端侧已截断到 64 KiB
  "version_name": "0.1.7",
  "version_code": 7,
  "android_release": "14",
  "android_sdk": 34,
  "manufacturer": "OnePlus",
  "model": "PGZ110"
}
```

- 幂等性：不做去重（每次崩溃一条），靠 `id`（UUID）主键。
- 隐私：不含账号 token/手机号；`device_id` 仅从设备头透传，用于把同一台机器的崩溃串起来。
- 限流：建议沿用 Worker 侧现有频率限制；至少对同 `device_id` 做粗略节流（如 1 条/分钟），防崩溃循环刷库。

## 3. 存储

新表 `mobile_crash_reports`（迁移见补丁）：

| 列 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | UUID |
| device_id | TEXT | 可空（匿名/无设备头） |
| app_version | TEXT | versionName |
| version_code | INTEGER | versionCode |
| android_release / android_sdk | TEXT / INTEGER | 系统版本 |
| manufacturer / model | TEXT | 机型 |
| trace | TEXT | 堆栈原文（≤64 KiB） |
| created_at | TEXT | ISO 8601，服务端落库时间 |

索引：`created_at DESC`、`device_id`。

常用查询：

```sql
SELECT created_at, app_version, version_code, manufacturer, model, substr(trace, 1, 500)
FROM mobile_crash_reports
ORDER BY created_at DESC
LIMIT 50;
```

## 4. 路由代码片段（按目标仓库实际文件落地）

`ceosaas-mobile-api` 现有路由按 `/api` 前缀分发（与 `/devices/register`、`/pay/recharge` 同层）。
新增分支示例（D1 binding 名以仓库现状为准，通常为 `env.DB`）：

```ts
// POST /api/crash-reports
if (pathname === '/api/crash-reports' && method === 'POST') {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const trace = typeof body?.trace === 'string' ? body.trace.slice(0, 64 * 1024) : '';
  if (!trace) return json({ message: 'trace required' }, 400);

  const deviceId = req.headers.get('x-device-id');
  await env.DB.prepare(
    `INSERT INTO mobile_crash_reports
       (id, device_id, app_version, version_code, android_release, android_sdk, manufacturer, model, trace, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      crypto.randomUUID(),
      deviceId ?? null,
      typeof body?.version_name === 'string' ? body.version_name : '',
      Number(body?.version_code) || 0,
      typeof body?.android_release === 'string' ? body.android_release : null,
      Number(body?.android_sdk) || null,
      typeof body?.manufacturer === 'string' ? body.manufacturer : null,
      typeof body?.model === 'string' ? body.model : null,
      trace,
      new Date().toISOString(),
    )
    .run();

  return json({ ok: true });
}
```

## 5. 验收

```bash
# 本地伪后端/直连 worker 均可
curl -fsS -X POST "$BASE/api/crash-reports" \
  -H 'content-type: application/json' \
  -d '{"trace":"IllegalStateException: boom\n\tat com.ceobuddy.app.MainActivity.onCreate(MainActivity.kt:1)","version_name":"0.1.7","version_code":7,"android_release":"14","android_sdk":34,"manufacturer":"OnePlus","model":"PGZ110"}'
# 期望 {"ok":true}，随后 D1 可查到该条
```

端上：复现崩溃后重启 App，弹窗照常见到，同时服务端应收到同一条堆栈（对不上时先查 pages-admin
转发是否命中 `/mobile/api/crash-reports`）。

## 6. 风险与回滚

- 新增前缀 `/api/crash-reports` 与既有路由无重叠；新增表不影响既有查询。
- 回滚：删除该路由分支即可；表可保留（无写入即无增长）。
- 若目标仓库 D1 迁移有编号序列，补丁文件名按最新编号顺延（当前假设为 0065）。
