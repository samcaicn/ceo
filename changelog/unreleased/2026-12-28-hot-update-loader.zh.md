# 桌面端热更加载器

- **日期：** 2026-12-28
- **类型：** feature
- **范围：** `desktop`

[English](2026-12-28-hot-update-loader.md)

桌面端支持不重装整包即可更新前端静态资源。一份带签名的小清单描述 `web-dist` 压缩包，桌面端下载、校验摘要与签名后，在下次启动时生效。

## 改了什么

- 新增 `src/hot-update.ts`：清单解析与校验、Ed25519 验签（对「剔除 `sig` 后的清单原文」的 SHA-256，与 `ceobuddy` 内核客户端同口径）、semver 比较、零依赖 `tar.gz` 解压（拒绝路径穿越与坏校验和）、以及暂存布局（`hot/staging` → `hot/current`，旧版本保留在 `hot/previous`）与 `hot-state.json` 状态记录。
- `main.ts` 启动时用 `hot/current/web-dist` 覆盖打包 web 资源；显式 `PENGUIN_WEB_DIST` 仍然优先。
- `updater.ts` 在每次检查更新后静默请求 `${feed}/hot/stable.json`，仅当当前 feed 属于 CEOBuddy 更新服务且设置了 `PENGUIN_HOT_PUBLIC_KEY` 时启用。
- 配套 Worker 提供 `/hot/<channel>.json`，代理 Release 清单资产并内联其 `.sig`。

## 迁移

已安装实例无需处理。待发布流水线产出签名的 `ceobuddy-hot-manifest-<version>.json` 资产、并在构建时注入 `PENGUIN_HOT_PUBLIC_KEY` 后自动生效。
