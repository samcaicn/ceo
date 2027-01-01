import { Component } from "@prismshadow/penguin-core/plugin";
import type { ClassCtx } from "@prismshadow/penguin-core/kernel";
import type { Plugin } from "@prismshadow/penguin-core/plugin";
import { ensureBackgroundIndex } from "./auto-index.js";

/**
 * The local-knowledge plugin: everything on this machine the Agent is allowed to search.
 *
 * The SAG kernel ships with the product; this plugin binds it to a Project as
 *   - an MCP server (`bin/sag-mcp-server.mjs`, a stdio JSON-RPC loop over the sag CLI) named `sag`,
 *     whose tools are `search`, `folders` and `match`;
 *   - one skill that makes searching the default move for fact questions;
 *   - a card so the plugin library can offer it; and
 *   - a background index, started at boot (see `./auto-index.js`): the service runs, launches with
 *     Windows, and seeds the whole-disk scope on a fresh index, so the MCP tools answer with no
 *     manual setup. Every new Agent gets the skill and the MCP server (`defaultInstall`), which
 *     puts the search-first instruction in its system prompt through the installed-skill metadata.
 *
 * The index lives in a writable directory the harness already knows: the server resolves it as
 * `SAG_DATA_DIR`, else `$PENGUIN_HOME/data/sag` — exactly the order
 * `@prismshadow/penguin-library-knowledge` uses, so the MCP tools and the `penguin kb` CLI share
 * one index. It is never placed inside the plugin package (a packaged install may be read-only,
 * and an upgrade would wipe the index) and never in the user's roaming profile, so this product's
 * index and the standalone SAG Wiki application cannot see or corrupt each other (their schemas
 * differ; a shared file makes both refuse to start).
 */
@Component({
  contributes: {
    "PluginLibraryModule.cards": [
      {
        id: "agent-sag.card",
        title: "Local Knowledge",
        titleZh: "本地知识库",
        descriptionZh:
          "把整机文件纳入本地索引（自动排除系统目录），安装后后台服务自动运行并持续更新；回答事实性问题前先检索本机语料，并带回「文件:行号」证据；SAG 内核随产品发行，可选用语义搜索。",
        shortDescription:
          "Whole-disk local index (system directories excluded), kept current by a background service, with file:line evidence via MCP.",
        shortDescriptionZh:
          "整机本地索引（排除系统目录），后台服务自动运行并持续更新，经 MCP 提供「文件:行号」证据。",
        category: "utilities",
        // On by default: the background index is the product's, the service is per-user and
        // per-data-directory, and the scope is only seeded when the index holds no roots yet.
        preinstall: true,
        // Every new Agent gets the skill and the `sag` MCP server, so the search-first rule is in
        // its system prompt and the tools are already connected.
        defaultInstall: true,
        icon: "icon.svg",
        quickStart: {
          prompt:
            "Check the local knowledge index (folders first, then search) and answer my next question with file:line references; the index is maintained automatically in the background.",
          promptZh:
            "先查看本地知识库覆盖了哪些目录（folders），再检索并用带「文件:行号」证据的结果回答我的下一个问题；索引由后台服务自动维护。",
          skills: ["sag-kb"],
        },
      },
    ],
    "PluginLibraryModule.skills": [
      { id: "agent-sag.skill.sag-kb", name: "sag-kb", path: "skills/sag-kb" },
    ],
    "PluginLibraryModule.mcpServers": [
      {
        // Every contribution entry carries an id (the kernel manifest schema requires one).
        id: "agent-sag.mcp.sag",
        name: "sag",
        config: {
          command: "node",
          args: ["${PLUGIN_ROOT}/bin/sag-mcp-server.mjs"],
          // A stdio server defaults to the Session's Workspace as its working directory, which
          // both pins that directory open for as long as the server lives and would resolve the
          // index to `<workspace>/data/sag` when the host names no PENGUIN_HOME. The package
          // directory is stable and read-only-safe: `$PENGUIN_HOME`/`SAG_DATA_DIR` still decide
          // the index, and only a host that sets neither falls back to the package's own tree.
          cwd: "${PLUGIN_ROOT}",
        },
      },
    ],
  },
})
export class AgentSagPlugin {
  private startup: Promise<unknown> | null = null;

  setup(ctx: ClassCtx): void {
    if (this.startup !== null) return;
    const children = new Set<import("node:child_process").ChildProcess>();
    ctx.effect(() => {
      for (const child of children) child.kill();
    });
    // Best-effort and never blocking: a boot must not wait for a whole-disk index. Failures are
    // logged by the task itself; the server stands either way.
    this.startup = ensureBackgroundIndex({
      env: process.env,
      cwd: process.cwd(),
      onSpawn: (child) => children.add(child),
      log: (message) => console.log(message),
    }).catch((error: unknown) => {
      console.error(
        `agent-sag: background index failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }
}

export default { modules: [AgentSagPlugin] } satisfies Plugin;
