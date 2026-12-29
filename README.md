# ceo — CEOBuddy Desktop 发布仓

本仓库是 **CEOBuddy Desktop**（Windows NSIS 整包）的 GitHub Releases 发布处。

- 客户端自动更新源：`samcaicn/ceo`（`updater.ts` 的 `GITHUB_FEED` / `update-source.ts` 的 `GITHUB_RELEASE_ROOT`）。
- 每个版本需包含：安装包 `ceobuddy-desktop-<version>-win-x64.exe`、`latest.yml`、`ceobuddy-desktop-<version>-win-x64.exe.blockmap`、`SHA256SUMS`。
- 无签名（Authenticode）证书时，校验依赖安装包 sha512（见 `latest.yml`）与 SHA256SUMS。

当前状态：v0.2.24 已发布。
