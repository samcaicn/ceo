# 公司模式默认启用、配置命名与 CEOBuddy 品牌界面

- **Date:** 2026-12-28
- **Type:** feature
- **Scope:** `web`, `desktop`, `ui`, `organization`, `assets`

全新安装默认进入公司模式，原开发模式改名「配置」，产品界面整体换上 CEOBuddy 身份：新公文包标识在所有画图标处取代企鹅，菜单、对话框与命令面板里原先的 GitHub / penguin 入口全部移除。

## 工作模式

- 公司模式成为默认。`initialWorkMode` 只在存储中显式为 `"dev"` 时返回开发；缺失、无法识别或读取异常都落到公司，而公司模式不可用时（管理员总开关或用户自身开关关闭）仍由 `effectiveWorkMode` 沉降回开发。
- 服务端无法满足的公司偏好直接在 `applyPrefs` 中沉降，镜像与存储只写一次，不再「先采纳再写回」。
- 侧边栏切换器把贡献模式放在前面——公司在左——末尾追加配置；中文为 公司 | 配置，英文为 Company | Settings。

## 品牌界面

- 标识为藏青渐变方块上的公文包图形，源文件 `packages/web/public/ceobuddy-logo.svg`（favicon、登录页与关于对话框），由 `packages/desktop/scripts/render-icon.mjs` 渲染出九个入库的桌面主图标：窗口图标、macOS 安全区主图、Linux 图标组与托盘图。macOS 托盘模板保持纯黑剪影，并保留足够墨量以便在菜单栏中辨认。
- PWA manifest 的启动器标签（`short_name`）为 `CEOBuddy`，不再是 `Penguin`。
- 媒体包图标同步为同一标识（`assets/logo/ceobuddy-icon*`）；横向锁排未改，其字体源未入库。

## 移除的露出

- 桌面：帮助菜单（文档与仓库）、dock 菜单的 GitHub 项目项、更新器的 Open Releases 按钮。GitHub release feed 仍作为更新源。
- Web：命令面板的 GitHub 项目项，以及关于与更新对话框中的主页/仓库/发布说明链接。
- `ui`/`web` 的上报文案不再把 GitHub 指称为缺陷提交处。
