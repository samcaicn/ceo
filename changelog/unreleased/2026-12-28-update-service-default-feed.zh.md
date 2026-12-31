# 桌面端自动更新优先走 CEOBuddy 更新服务

- **日期：** 2026-12-28
- **类型：** feature
- **范围：** `desktop`

[English](2026-12-28-update-service-default-feed.md)

自动更新的默认来源改为 CEOBuddy 更新服务（Cloudflare Pages Worker）。它把 GitHub Actions artifact 与 asset-only Release 解析成下载直链返回，桌面端不再依赖 github.com 的可达性来拿安装包。

## 改了什么

- 默认 feed 主域为 Pages 域 `https://ceobuddy-update.pages.dev`，自定义域兜底（`CEOBUDDY_UPDATE_FEED_FALLBACK`）。主域 `/healthz` 不可达时两域角色互换；两者都不可达才回落到原有的 GitHub/OSS 测速选择。
- 检查节奏与交互不变：自动检查静默、手动检查逐项汇报，下载失败仍按既有机制切换备用源重试。
- 上游的 GitHub/OSS 选择逻辑未动，作为最后回退保留。

## 迁移

无需处理。已安装实例在下次检查更新时即用新 feed；部署方可用 `CEOBUDDY_UPDATE_FEED_PRIMARY` / `CEOBUDDY_UPDATE_FEED_FALLBACK` 覆盖两个域。
