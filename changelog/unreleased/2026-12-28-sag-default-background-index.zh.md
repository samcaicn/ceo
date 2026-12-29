# 本地知识库默认后台运行并进入系统提示词

- **Date:** 2026-12-28
- **Type:** feature
- **Scope:** `plugins/agent-sag`, `library/knowledge`

[English](2026-12-28-sag-default-background-index.md)

安装后本地知识库不再需要手动开启：SAG 后台服务会随产品启动并注册开机自启，索引由后台持续维护。整个引导过程在 boot 时异步 best-effort 执行，不阻塞应用启动；索引已有用户配置的范围时保持不动。

## 默认启用与及时调用

- 插件改为默认预装，并且新 Agent 创建时默认安装 `sag` MCP server 与 `sag-kb` 技能，无需任何配置即可检索本机文件。
- 技能元数据（名称/描述/版本）经 `{{SKILL_METADATA}}` 注入 Agent 系统提示词：技能描述明确「先 `folders()` 确认覆盖范围，再 `search`」，因此索引结果可以被模型及时调用，而不是依赖把语料内容塞进提示词。
- 首次索引为空时，按产品内置的全盘范围（自动排除系统目录）在后台逐盘建立索引；语料很多时首次检索可能仍在进行，技能会把这种情况如实说明而不是编造结果。

## 数据目录

- `SAG_DATA_DIR` > `$PENGUIN_HOME/data/sag` > `<cwd>/data/sag`。桌面 shell 注入的 `PENGUIN_HOME` 让 CLI、MCP server 与插件共享同一份索引，不再各自落在不同数据根下。

## 作为内建插件真正加载

- 包现在带可执行入口（`dist/index.js`，由 `tsup` 构建），因而会被纳入内建插件前缀、由预装流程写入每个 Project 的 `[plugins.<machineId>]`，并被 loader 导入——只有导入才会执行 `setup()` 并启动后台任务。仅有卡片时技能可见，但实际没有任何代码运行。
- `sag add` 使用较短的 `--timeout`（10 秒）：CLI 默认会等待扫描最多 600 秒，既拖住 boot，也可能把实际已注册的健康根误记为失败；调用返回后服务仍会继续索引。
