# 内建 MCP 服务不再以会话工作目录为家

- **Date:** 2026-12-28
- **Type:** fix
- **Scope:** `plugins/agent-sag`, `packages/server`

[English](2026-12-28-sag-mcp-cwd-package-root.md)

内建插件的 stdio MCP server 此前不声明工作目录，平台便把它放到当前 Session 的 Workspace 里运行。这个默认值对长驻服务并不成立：node 子进程从建立起就钉在该目录上，只要服务活着，那个目录在 Windows 上就无法被删除或移走（`rmdir` 报 EBUSY）；而索引服务本应属于安装实例，与会话工作区无关。

## 修复

- `agent-sag` 的 MCP 条目显式声明 `"cwd": "${PLUGIN_ROOT}"`——安装时替换为包自身目录：稳定、只读安全，也不随会话变化。索引位置不变，仍由 `SAG_DATA_DIR` > `$PENGUIN_HOME/data/sag` > `<cwd>/data/sag` 决定，只是最后一级回退落在包内。
- 同一段默认值还带来每轮运行前的连接握手开销。相应测试中「投递已抵达」类断言改为 10 秒有界轮询：断言强度不变，只是承认 MCP 连接可能晚几百毫秒建立。

## 影响

- 内建知识库服务不再把用户的工作目录钉住，临时目录、测试夹具与 Project 迁移不再因句柄占用失败。
- 后台服务与其索引位置重新一致：升级/重装换掉安装目录时，旧索引不会留在已被删除的会话目录里。
