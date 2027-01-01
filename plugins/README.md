# Built-in plugins

CEOBuddy 的内置插件库。每个插件是 `@penguinharness/<name>` 下的一个包：`package.json` 只保留 npm 自身字段（`name`、`version`、`description`、`keywords`、`license`、`repository`、`files`、`build` 脚本），真正的内容声明在 `src/index.ts` —— 一个空的 `@Component` 类，其 `contributes` 字面量向 server 的 `PluginLibraryModule` 登记 **card**（`title`、`titleZh`、`descriptionZh`、`shortDescription(Zh)`、`category`、`icon`、`preinstall`、`composerMode`、`quickStart`、`references`；每项均可选）、**skills**（`skills/<name>/SKILL.md`，安装时进入 Agent 的 `agent_state/skills/`）、至多一个 **hook 包**（`hooks/` 下的脚本与命令，安装时进入 `agent_state/hooks/<plugin>/` 并生成 `hooks.json`）、**MCP servers**（`system_config.yaml` 里 `tools.mcpServers` 形状的条目）与 **workbenches**。包的 `build`（`penguin-kit build`）把该字面量写入 `ifaces.json`，供各宿主不运行包即可读取；loader 在 `@prismshadow/penguin-core`，server / CLI / desktop 把它列为依赖，运行时直接读文件与表。

## 本仓库随产品发布的插件

裁剪后只保留 **`agent-company`**（公司模式）：

| Category | Plugins |
| --- | --- |
| Office Productivity | `agent-company` |

`agent-company` 是公司模式的完整工具包，含入口 Skill。`company-setup` 是入口：与用户一问一答地创建组织，止于 `penguin org create`，把招聘与工单交给 CEO。`company-employee` 是每个工位与工单会话共同遵守的协议（凡涉及用户机器、花钱或组织外联络，先在全员频道请示董事会），`company-ceo` / `company-hr` / `company-finance` 是相应角色的 playbook。`company-research` 面向研究型组织：修 harness 与指标、在董事会批准的资源额度内跑实验、只保留改进、每条结论都要经过试图推翻它的评审。`company-mirror` 是数字孪生公司采用的另一套协议：每个员工镜像一位真实同事，公司在人与人之间转达而不走工单。因为 card 上是 `preinstall: false`，`default_agent` 初始化时不会自带它 —— Agent 从插件库安装 `agent-company`（Agents 页面）后获得，CEO 与员工创建时已携带。

## 外部内置插件

内置插件也可以来自其他仓库：`@penguinharness/*` 包被钉到不可变的 GitHub Release 资产或确切的 npm 版本，注册在 [plugin index](https://github.com/Prism-Shadow/penguin-harness-plugins)，像本仓库的包一样预装（PRFC-0036）。它在 `plugins/` 下没有目录。`packages/server`、`packages/cli`、`packages/desktop` 用两种方式之一钉住它：`devDependencies` 里的 GitHub Release 资产 URL（宿主的直接构建依赖，进入发行包，`pnpm-lock.yaml` 记录资产 URL 与 SHA-512），或 `dependencies` 里的一个确切 npm 版本。RSI 平台与 Firecrawl 使用前一方式。

`scripts/build-plugins.mjs` 把每个带代码入口的外部插件暂存到内置前缀下，使热推送、发行包 `lib/plugins`、desktop 的 `plugins/`、随包 store 与 Docker 镜像都以已构建形态出货。GitHub-only 钉用其 Release 资产（或离线 tarball 目录里的同一份字节）；npm 包则按 `PENGUIN_PLUGIN_TARBALLS=<dir>` → npm 缓存 → 版本索引条目的 github 渠道顺序取包，并以 lock 中的 sha512 校验。前缀的缓存键含该 sha512，未变的钉不重复拉取；`scripts/library-payload.mjs` 把发布文件（含 `ifaces.json`）带进推送的 library。此类包必须自包含：声明运行时 `dependencies` 会在构建期失败。升级流程：在其仓库发版并在索引登记，然后在本仓库一次提交里更新三个 `package.json` 的钉并 `pnpm install`；npm 版本钉还需在 `pnpm-workspace.yaml` 的 `minimumReleaseAgeExclude` 中加入 `<name>@<version>`。CI 的 npm packaging job 会跑 `node scripts/check-external-plugins.mjs --index` 校验三处一致与 sha512。

## Documentation

- 产品架构与上游跟踪规范：`docs/CEOBuddy-产品架构与上游跟踪规范_v1.0.md`
- 上游文档站：https://penguin.ooo/docs

## Development

插件是数据而非代码 —— 这里没有要构建的东西。loader、类型与测试都在 `packages/core`：

```bash
pnpm --filter @prismshadow/penguin-core build       # 含 plugin loader
pnpm --filter @prismshadow/penguin-core test        # loader、hook 脚本（对 fake Trace）
```

每个带 skills 的插件另有自己的 `test/skills.test.ts`：用 [`@prismshadow/skills`](../packages/skills) 解析每个 `skills/<name>/`（`SKILL.md` 须通过 vendored 自 vercel-labs/skills 的解析器），因此 `pnpm -r test` 覆盖它们；loader 自身的规则（一行 description、skill 名全库唯一）由 core 的测试守护。
