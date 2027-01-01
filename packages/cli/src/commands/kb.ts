/**
 * `penguin kb …` — the local knowledge index (SAG): its service and coverage state, adding
 * and excluding directories, and search.
 *
 * A thin face over the `library/knowledge` domain and the `sag` kernel behind it — the same
 * index the agent-sag plugin serves to the Agent, addressed here by a human at a terminal.
 * Each subcommand maps onto exactly one sag capability, so nothing here invents index policy:
 *
 *   penguin kb status          → `sag status` + `sag list --json` (service/version/JEV, every root)
 *   penguin kb index [dir]     → `sag check --json`   (coverage, readiness, indexed file count)
 *   penguin kb add-path <path> → `sag add --json`     (register a directory and index it)
 *   penguin kb exclude <path>  → `sag remove --json`  (drop from the index, files untouched)
 *   penguin kb search <query>  → {@link searchLocal}  (semantic, lexical fallback, evidence)
 *
 * The built-in system exclusion list (library/knowledge/exclusions.ts) is a scan-scope rule,
 * not something these commands manage: `exclude` records a user-level exclusion in sag's own
 * store, and no command can lift a protected segment.
 *
 * Everything sag-facing goes through {@link KbEffects}, so tests drive the five outcomes
 * without a binary or an index.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { Option, type Command } from "commander";
import { Bind, Component } from "@prismshadow/penguin-core/kernel";
import type { CliCommandCode, CliCommandProgram } from "@prismshadow/penguin-core/cli";
import type { Messages } from "@prismshadow/penguin-server/cli";
import {
  resolveSagDataDir,
  runSag,
  searchLocal,
  SagUnavailableError,
} from "@prismshadow/penguin-library-knowledge";
import type {
  SagRunOptions,
  SagRunResult,
  SearchOptions,
  SearchOutcome,
} from "@prismshadow/penguin-library-knowledge";

const node = (command: CliCommandProgram): Command => command as Command;

/** What one subcommand answers: a process exit code and the text to print on stdout. */
export interface KbResult {
  code: number;
  text: string;
}

/**
 * The world this command touches, injectable: which binary to run, how a sag invocation
 * comes back, and how a search is answered. Production uses {@link realKbEffects}.
 */
export interface KbEffects {
  bin(env?: NodeJS.ProcessEnv): string;
  run(args: string[], options: SagRunOptions): SagRunResult;
  search(options: SearchOptions): SearchOutcome;
}

/** The sag binary: an explicit override, else the host's `@zleap-ai/sag` platform build, else PATH. */
export function resolveSagBin(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.SAG_BIN?.trim();
  if (explicit) return explicit;
  try {
    const require = createRequire(import.meta.url);
    const manifest = require.resolve("@zleap-ai/sag/package.json");
    const native = path.join(
      path.dirname(manifest),
      "native",
      `${process.platform}-${process.arch}`,
    );
    const candidate = path.join(native, process.platform === "win32" ? "sag.exe" : "sag");
    if (fs.existsSync(candidate)) return candidate;
  } catch {
    // The host does not carry the package; fall through to PATH.
  }
  for (const name of process.platform === "win32" ? ["sag.exe", "sag"] : ["sag"]) {
    const probe = spawnSync(process.platform === "win32" ? "where" : "which", [name], {
      encoding: "utf8",
    });
    const first = (probe.stdout || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)[0];
    if (probe.status === 0 && first && fs.existsSync(first)) return first;
  }
  throw new Error("sag binary not found: set SAG_BIN or install @zleap-ai/sag");
}

export const realKbEffects: KbEffects = {
  bin: (env) => resolveSagBin(env),
  run: (args, options) => runSag(args, options),
  search: (options) => searchLocal(options),
};

/** Runs one sag invocation of this domain, sharing the data-dir resolution with the MCP server. */
function sagArgs(
  args: string[],
  fx: KbEffects,
  dataDir: string,
  cwd: string | undefined,
  timeoutMs: number | undefined,
): { result: SagRunResult; bin: string } {
  const bin = fx.bin();
  return {
    bin,
    result: fx.run(args, { bin, dataDir, cwd, timeoutMs }),
  };
}

/** Renders a sag `--json` reply: the parsed object when it is JSON, else the raw text. */
function jsonText(parsed: unknown, fallback: string): string {
  return parsed === null ? fallback.trim() : JSON.stringify(parsed);
}

/** Parses stdout as a JSON value; null when it is not JSON (a human line, an empty reply). */
function parseJson(stdout: string): unknown {
  const trimmed = stdout.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

/** One root of `sag list`, printed as `path  status  N files`; unknown shapes print whole. */
function rootLine(root: Record<string, unknown>): string {
  const known = [root.path, root.status ?? root.index_status, root.indexed_files];
  if (known.every((value) => value !== undefined)) {
    const files = known[2];
    return `${String(known[0])}  ${String(known[1])}  ${typeof files === "number" ? `${files} files` : String(files)}`;
  }
  return JSON.stringify(root);
}

/**
 * `penguin kb status`: the service's own state, then every registered root. Non-zero sag
 * exits still print — the state is the answer, not a failure — except 2 (invocation error).
 */
export function kbStatus(fx: KbEffects, dataDir: string, cwd?: string, asJson = false): KbResult {
  const service = sagArgs(["status"], fx, dataDir, cwd, undefined);
  const list = sagArgs(["list", "--json"], fx, dataDir, cwd, undefined);
  if (service.result.code === 2 || list.result.code === 2) {
    const failed = service.result.code === 2 ? service : list;
    return { code: 2, text: (failed.result.stderr || failed.result.stdout).trim() };
  }
  if (asJson) {
    return {
      code: 0,
      text: JSON.stringify({
        service: service.result.stdout.trim(),
        roots: parseJson(list.result.stdout) ?? list.result.stdout.trim(),
      }),
    };
  }
  const lines = [service.result.stdout.trim(), `roots:`];
  const roots = parseJson(list.result.stdout);
  if (Array.isArray(roots)) {
    lines.push(...(roots as Record<string, unknown>[]).map(rootLine));
  } else if (roots !== null) {
    lines.push(String(roots));
  }
  return { code: 0, text: lines.filter((line) => line.length > 0).join("\n") };
}

/**
 * `penguin kb index [dir]`: coverage and readiness of a directory. `sag check`'s exit codes
 * are its answer (`1` = registered but not ready / excluded / unregistered), so they pass
 * through unchanged rather than being flattened into a failure.
 */
export function kbIndex(
  fx: KbEffects,
  dataDir: string,
  dir?: string,
  cwd?: string,
  asJson = false,
): KbResult {
  const target = dir === undefined ? [] : [path.resolve(cwd ?? process.cwd(), dir)];
  const { result } = sagArgs(["check", "--json", ...target], fx, dataDir, cwd, undefined);
  if (asJson) return { code: result.code, text: jsonText(parseJson(result.stdout), result.stdout) };
  const parsed = parseJson(result.stdout);
  if (parsed !== null && typeof parsed === "object") {
    const record = parsed as Record<string, unknown>;
    const summary = [
      `path: ${String(record.path ?? target[0] ?? cwd ?? ".")}`,
      `coverage: ${String(record.coverage)}`,
      `index_ready: ${String(record.index_ready)}`,
      `indexed_files: ${String(record.indexed_files)}`,
    ]
      .filter((line) => !line.endsWith(" undefined"))
      .join("\n");
    return { code: result.code, text: summary };
  }
  return { code: result.code, text: result.stdout.trim() || result.stderr.trim() };
}

/**
 * `penguin kb add-path <path>`: register a directory and index it (sag waits in service
 * mode; the caller sees the resulting status). Exit code passes through like `index`.
 */
export function kbAddPath(
  fx: KbEffects,
  dataDir: string,
  target: string,
  cwd?: string,
  asJson = false,
): KbResult {
  const { result } = sagArgs(
    ["add", path.resolve(cwd ?? process.cwd(), target), "--json"],
    fx,
    dataDir,
    cwd,
    undefined,
  );
  if (asJson) return { code: result.code, text: jsonText(parseJson(result.stdout), result.stdout) };
  const parsed = parseJson(result.stdout);
  if (parsed !== null && typeof parsed === "object") {
    const record = parsed as Record<string, unknown>;
    return {
      code: result.code,
      text: [
        `path: ${String(record.path ?? target)}`,
        `index_status: ${String(record.index_status)}`,
      ]
        .filter((line) => !line.endsWith("undefined"))
        .join("\n"),
    };
  }
  return { code: result.code, text: result.stdout.trim() || result.stderr.trim() };
}

/**
 * `penguin kb exclude <path>`: drop a directory (or a registered subtree) from the index,
 * keeping every local file; sag records the exclusion so later scans do not re-add it.
 */
export function kbExclude(
  fx: KbEffects,
  dataDir: string,
  target: string,
  cwd?: string,
  asJson = false,
): KbResult {
  const { result } = sagArgs(
    ["remove", path.resolve(cwd ?? process.cwd(), target), "--json"],
    fx,
    dataDir,
    cwd,
    undefined,
  );
  if (asJson) return { code: result.code, text: jsonText(parseJson(result.stdout), result.stdout) };
  const parsed = parseJson(result.stdout);
  const removed =
    parsed !== null && typeof parsed === "object"
      ? String((parsed as Record<string, unknown>).path ?? target)
      : target;
  return { code: result.code, text: `excluded: ${removed}` };
}

/**
 * `penguin kb search <query> [dir]`: the domain's search — semantic when a judge model is
 * configured, fixed-string lexical otherwise — answered as `relative/path:start-end` lines.
 * No evidence is a successful empty answer; a sag that cannot answer at all is a failure.
 * `--mode` pins the matcher (`auto` tries semantic and falls back only when no judge model
 * is configured); a relative `dir` resolves against the working directory like the other
 * subcommands' paths.
 */
export function kbSearch(
  fx: KbEffects,
  query: string,
  dir?: string,
  cwd?: string,
  asJson = false,
  mode?: SearchOptions["mode"],
): KbResult {
  const dataDir = resolveSagDataDir(process.env, cwd ?? process.cwd());
  try {
    const outcome = fx.search({
      query,
      mode,
      dir: dir === undefined ? undefined : path.resolve(cwd ?? process.cwd(), dir),
      bin: fx.bin(),
      dataDir,
      cwd,
    });
    if (outcome.evidence.length === 0) {
      return {
        code: 0,
        text: asJson ? JSON.stringify({ mode: outcome.mode, evidence: [] }) : "no matches",
      };
    }
    if (asJson) {
      return { code: 0, text: JSON.stringify({ mode: outcome.mode, evidence: outcome.evidence }) };
    }
    const lines = outcome.evidence.map((item) => {
      const span = `${item.path}:${item.startLine}-${item.endLine}`;
      const first = item.content
        ?.split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)[0];
      return first === undefined ? span : `${span}  ${first.slice(0, 160)}`;
    });
    return { code: 0, text: lines.join("\n") };
  } catch (err) {
    if (err instanceof SagUnavailableError) {
      return { code: 1, text: err.message };
    }
    throw err;
  }
}

/** The data directory every subcommand addresses: `<workspace>/data/sag` unless overridden. */
function kbDataDir(): string {
  return resolveSagDataDir(process.env, process.cwd());
}

/** `penguin kb status`. */
export function registerKbStatus(status: Command, t: Messages): void {
  status.option("--json", t.common.json).action((opts: { json?: boolean }) => {
    const result = kbStatus(realKbEffects, kbDataDir(), process.cwd(), opts.json === true);
    process.stdout.write(`${result.text}\n`);
    process.exitCode = result.code;
  });
}

/** `penguin kb index [dir]`. */
export function registerKbIndex(index: Command, t: Messages): void {
  index
    .argument("[dir]", "directory to check (defaults to the current directory)")
    .option("--json", t.common.json)
    .action((dir: string | undefined, opts: { json?: boolean }) => {
      const result = kbIndex(realKbEffects, kbDataDir(), dir, process.cwd(), opts.json === true);
      process.stdout.write(`${result.text}\n`);
      process.exitCode = result.code;
    });
}

/** `penguin kb add-path <path>`. */
export function registerKbAddPath(add: Command, t: Messages): void {
  add
    .argument("<path>", "directory to add to the knowledge base")
    .option("--json", t.common.json)
    .action((target: string, opts: { json?: boolean }) => {
      const result = kbAddPath(
        realKbEffects,
        kbDataDir(),
        target,
        process.cwd(),
        opts.json === true,
      );
      process.stdout.write(`${result.text}\n`);
      process.exitCode = result.code;
    });
}

/** `penguin kb exclude <path>`. */
export function registerKbExclude(exclude: Command, t: Messages): void {
  exclude
    .argument("<path>", "directory (or registered subtree) to drop from the knowledge base")
    .option("--json", t.common.json)
    .action((target: string, opts: { json?: boolean }) => {
      const result = kbExclude(
        realKbEffects,
        kbDataDir(),
        target,
        process.cwd(),
        opts.json === true,
      );
      process.stdout.write(`${result.text}\n`);
      process.exitCode = result.code;
    });
}

/** `penguin kb search <query> [dir]`. */
export function registerKbSearch(search: Command, t: Messages): void {
  search
    .argument("<query>", "what to look for in the indexed files")
    .argument("[dir]", "directory to search (defaults to the indexed scope)")
    .addOption(
      new Option("--mode <mode>", "which matcher answers the query")
        .choices(["auto", "semantic", "fixed"])
        .default("auto"),
    )
    .option("--json", t.common.json)
    .action((query: string, dir: string | undefined, opts: { json?: boolean; mode?: string }) => {
      const result = kbSearch(
        realKbEffects,
        query,
        dir,
        process.cwd(),
        opts.json === true,
        opts.mode as SearchOptions["mode"],
      );
      const out = result.code === 0 ? process.stdout : process.stderr;
      out.write(`${result.text}\n`);
      process.exitCode = result.code;
    });
}

/** `penguin kb status`. */
@Component({
  contributes: {
    "CliCommandsModule.commands": [
      {
        id: "cli.kb.status",
        key: "kb.status",
        summary: {
          en: "Show the local knowledge index's service state and registered roots",
          zh: "显示本地知识索引的服务状态与已登记目录",
        },
      },
    ],
  },
})
export class KbStatusCommand {
  @Bind("cli.kb.status") command!: CliCommandCode<Messages>;
  setup() {
    this.command = { register: (command, ctx) => registerKbStatus(node(command), ctx.messages) };
  }
}

/** `penguin kb index [dir]`. */
@Component({
  contributes: {
    "CliCommandsModule.commands": [
      {
        id: "cli.kb.index",
        key: "kb.index",
        summary: {
          en: "Show a directory's index coverage and readiness",
          zh: "显示某目录的索引覆盖与就绪状态",
        },
      },
    ],
  },
})
export class KbIndexCommand {
  @Bind("cli.kb.index") command!: CliCommandCode<Messages>;
  setup() {
    this.command = { register: (command, ctx) => registerKbIndex(node(command), ctx.messages) };
  }
}

/** `penguin kb add-path <path>`. */
@Component({
  contributes: {
    "CliCommandsModule.commands": [
      {
        id: "cli.kb.add-path",
        key: "kb.add-path",
        summary: {
          en: "Add a directory to the local knowledge index",
          zh: "把一个目录加入本地知识索引",
        },
      },
    ],
  },
})
export class KbAddPathCommand {
  @Bind("cli.kb.add-path") command!: CliCommandCode<Messages>;
  setup() {
    this.command = { register: (command, ctx) => registerKbAddPath(node(command), ctx.messages) };
  }
}

/** `penguin kb exclude <path>`. */
@Component({
  contributes: {
    "CliCommandsModule.commands": [
      {
        id: "cli.kb.exclude",
        key: "kb.exclude",
        summary: {
          en: "Exclude a directory from the local knowledge index (files stay on disk)",
          zh: "把一个目录从本地知识索引中排除（文件保留在磁盘上）",
        },
      },
    ],
  },
})
export class KbExcludeCommand {
  @Bind("cli.kb.exclude") command!: CliCommandCode<Messages>;
  setup() {
    this.command = { register: (command, ctx) => registerKbExclude(node(command), ctx.messages) };
  }
}

/** `penguin kb search <query> [dir]`. */
@Component({
  contributes: {
    "CliCommandsModule.commands": [
      {
        id: "cli.kb.search",
        key: "kb.search",
        summary: {
          en: "Search the local knowledge index, with a lexical fallback",
          zh: "检索本地知识索引，语义不可用时回退到词法匹配",
        },
      },
    ],
  },
})
export class KbSearchCommand {
  @Bind("cli.kb.search") command!: CliCommandCode<Messages>;
  setup() {
    this.command = { register: (command, ctx) => registerKbSearch(node(command), ctx.messages) };
  }
}
