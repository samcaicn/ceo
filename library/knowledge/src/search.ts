/**
 * The search facade over the `sag` CLI: one call that answers with evidence, and the fallback
 * rule that keeps it honest.
 *
 * Two retrieval modes exist. `-F`/`-E` are lexical (fixed string / extended regexp), entirely
 * local, line-addressed — they never consult a model and return the matched lines with their
 * positions. The default mode is semantic: it needs a judge model ("JEV") configured, and when
 * none is, sag says so explicitly instead of degrading silently. That explicit failure is the
 * signal this module keys on:
 *
 *   `mode: "auto"` runs semantic first and, on that specific failure, falls back to a lexical
 *   pass — the same answer, narrower, rather than no answer at all.
 *
 * Everything returns the parsed protocol JSON (`protocol_version: 2`), so callers see exactly
 * what sag saw: relative path, absolute path, line interval, and with `-c` the matched content.
 */
import { spawnSync } from "node:child_process";
import { SAG_DATA_DIR_ENV } from "./data-dir.js";

/** One piece of evidence: where it is (path + line interval) and, requested, what it says. */
export interface SagEvidence {
  /** Path relative to the search scope, as sag reports it. */
  path: string;
  /** Absolute path, with the Windows `\\?\` prefix sag uses for long paths. */
  absolutePath: string;
  startLine: number;
  endLine: number;
  /** The matched text itself, present only when `-c/--content` was passed. */
  content?: string;
}

/** The protocol JSON sag emits under `--json` (protocol_version 2). */
export interface SagSearchOutput {
  protocol_version: number;
  scope: string;
  results: SagEvidence[];
  files: unknown[];
  matched: boolean;
  truncated: boolean;
}

/** What one sag invocation returned. */
export interface SagRunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs the sag binary once. Injectable for tests; production passes {@link runSag}. */
export type SagRunner = (args: string[], options: SagRunOptions) => SagRunResult;

export interface SagRunOptions {
  bin: string;
  dataDir: string;
  cwd?: string;
  timeoutMs?: number;
}

/** The one failure auto mode is allowed to paper over: no judge model configured. */
export const JEV_NOT_CONFIGURED = "JEV 未配置";

export function isJevNotConfigured(result: SagRunResult): boolean {
  return `${result.stdout}\n${result.stderr}`.includes(JEV_NOT_CONFIGURED);
}

/**
 * Parses one `--json` reply. Returns null when the text is not a protocol object (a partial
 * line, an error message) — the caller decides what that means.
 */
export function parseSagJson(stdout: string): SagSearchOutput | null {
  const trimmed = stdout.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(trimmed) as Partial<SagSearchOutput>;
    if (typeof parsed.protocol_version !== "number" || !Array.isArray(parsed.results)) {
      return null;
    }
    return parsed as SagSearchOutput;
  } catch {
    return null;
  }
}

/** Runs `bin args` with `SAG_DATA_DIR` set and nothing else added to the environment. */
export function runSag(args: string[], options: SagRunOptions): SagRunResult {
  const probe = spawnSync(options.bin, args, {
    cwd: options.cwd,
    encoding: "utf8",
    timeout: options.timeoutMs ?? 60_000,
    env: { ...process.env, [SAG_DATA_DIR_ENV]: options.dataDir },
  });
  return {
    code: probe.status ?? 1,
    stdout: probe.stdout ?? "",
    stderr: probe.stderr ?? "",
  };
}

export type SearchMode = "auto" | "semantic" | "fixed";

export interface SearchOptions {
  query: string;
  mode?: SearchMode;
  /** Directory to search (sag's positional DIRECTORY); defaults to the indexed scope. */
  dir?: string;
  maxResults?: number;
  bin: string;
  dataDir: string;
  cwd?: string;
  timeoutMs?: number;
}

export interface SearchOutcome {
  evidence: SagEvidence[];
  /** Which mode actually answered. */
  mode: "semantic" | "fixed";
  output: SagSearchOutput;
}

function argsFor(mode: SearchMode, query: string, options: SearchOptions): string[] {
  const base = mode === "fixed" ? ["-F", query] : [query];
  if (options.maxResults !== undefined) base.push("-m", String(options.maxResults));
  base.push("--json", "-c");
  if (options.dir) base.push(options.dir);
  return base;
}

/**
 * Searches the index. `auto` (the default) tries semantic and falls back to fixed-string lexical
 * exactly when the judge model is missing; `semantic`/`fixed` run one mode and surface any other
 * failure as a non-zero result. Throws {@link SagUnavailableError} when neither mode produced a
 * protocol object.
 */
export function searchLocal(options: SearchOptions, run: SagRunner = runSag): SearchOutcome {
  const mode = options.mode ?? "auto";
  const attempts: Array<"semantic" | "fixed"> = mode === "auto" ? ["semantic", "fixed"] : [mode];
  const runs: SagRunResult[] = [];
  for (const attempt of attempts) {
    const result = run(argsFor(attempt, options.query, options), {
      bin: options.bin,
      dataDir: options.dataDir,
      cwd: options.cwd,
      timeoutMs: options.timeoutMs,
    });
    runs.push(result);
    const output = parseSagJson(result.stdout);
    if (result.code === 0 && output) {
      return { evidence: output.results, mode: attempt, output };
    }
    if (attempt === "semantic" && !isJevNotConfigured(result)) break;
  }
  const last = runs[runs.length - 1];
  throw new SagUnavailableError(options, last);
}

/** The index could not answer: every attempted mode failed, or sag is absent. */
export class SagUnavailableError extends Error {
  constructor(
    options: SearchOptions,
    public readonly result: SagRunResult | undefined,
  ) {
    super(
      `sag search failed for ${JSON.stringify(options.query)}: ` +
        `exit ${result?.code ?? "?"} ${((result?.stderr || result?.stdout || "").trim().split("\n")[0] ?? "").slice(0, 200)}`,
    );
    this.name = "SagUnavailableError";
  }
}
