/**
 * The background index of the agent-sag plugin: bringing up the SAG service for this product's
 * own index and seeding its default scope, so a fresh install searches the machine with no
 * manual `sag add` first.
 *
 * The plugin is loaded by the server, but a boot must not wait for a whole-disk index: everything
 * here runs as one fire-and-forget task the component starts in `setup()` (see index.ts), with the
 * child processes registered as effects so a shutdown stops them. Every step is best-effort and
 * logged — an index that cannot start is a warning, never a failed server boot.
 *
 * Conventions shared with the rest of the product:
 *   - the index directory is `<data root>/data/sag`, where the data root is `PENGUIN_HOME` when
 *     the host names one, else the working directory (`SAG_DATA_DIR` still overrides both), the
 *     same order `library/knowledge`'s `resolveSagDataDir` and the MCP server use;
 *   - the default scope is every existing fixed drive on Windows, else `/` — the same
 *     whole-disk scope `library/knowledge/exclusions.ts` defines (system directories are excluded
 *     by the kernel itself, and `.sagignore` applies on top).
 *
 * A scope the user has already configured is left alone: seeds are written only when the index
 * holds no roots at all, so a deliberate `sag remove`/exclusion is never undone by a boot.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

/** The variable every sag subprocess of this domain sets. */
export const SAG_DATA_DIR_ENV = "SAG_DATA_DIR";

/** The host's data root, set by the desktop shell and inherited by the server and CLI. */
export const DATA_ROOT_ENV = "PENGUIN_HOME";

/** One sag invocation's outcome. */
export interface SagRunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface SagRunOptions {
  bin: string;
  dataDir: string;
  cwd?: string;
  timeoutMs?: number;
}

/** Runs one sag command; injectable so tests drive the sequence without a binary. */
export type SagRunner = (args: string[], options: SagRunOptions) => Promise<SagRunResult>;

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

/**
 * Resolves the index directory: `SAG_DATA_DIR`, else `$PENGUIN_HOME/data/sag`, else
 * `<cwd>/data/sag`. Mirrors `library/knowledge`'s `resolveSagDataDir`.
 */
export function resolveSagDataDir(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): string {
  const explicit = env[SAG_DATA_DIR_ENV]?.trim();
  if (explicit) return path.resolve(explicit);
  const home = env[DATA_ROOT_ENV]?.trim();
  return path.resolve(home ? path.join(home, "data", "sag") : path.join(cwd, "data", "sag"));
}

/**
 * The default scan roots: every existing fixed drive letter on Windows (`C:\`, `D:\`, …), else
 * `/`. Presence alone decides, the same rule `library/knowledge/exclusions.ts` documents.
 */
export function defaultIndexRoots(platform: NodeJS.Platform = process.platform): string[] {
  if (platform !== "win32") return ["/"];
  const roots: string[] = [];
  for (let code = "A".charCodeAt(0); code <= "Z".charCodeAt(0); code += 1) {
    const root = `${String.fromCharCode(code)}:\\`;
    try {
      if (fs.existsSync(root) && fs.statSync(root).isDirectory()) roots.push(root);
    } catch {
      // An unreadable drive letter is not a reason to skip the others.
    }
  }
  return roots.length > 0 ? roots : ["\\"];
}

/** Strips the Windows `\\?\` long-path prefix sag reports, for comparison only. */
function normalizePath(value: string): string {
  const stripped = value.replace(/^\\\\\?\\/, "").replace(/\//g, "\\");
  return process.platform === "win32" ? stripped.toLowerCase() : stripped;
}

/** The registered roots of `sag list --json`; null when the reply is not a JSON array. */
export function parseRegisteredRoots(stdout: string): string[] | null {
  const trimmed = stdout.trim();
  if (!trimmed.startsWith("[")) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!Array.isArray(parsed)) return null;
    return parsed
      .map((entry) => (typeof entry === "string" ? entry : (entry as { path?: unknown })?.path))
      .filter((value): value is string => typeof value === "string" && value.length > 0)
      .map(normalizePath);
  } catch {
    return null;
  }
}

/** Whether a default root is already registered (Windows paths compare case-insensitively). */
export function isRootRegistered(root: string, registered: readonly string[]): boolean {
  const wanted = normalizePath(root);
  return registered.some((entry) => normalizePath(entry) === wanted);
}

/** The default roots not yet registered, de-duplicated. */
export function missingRoots(defaults: readonly string[], registered: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const root of defaults) {
    const key = normalizePath(root);
    if (seen.has(key) || isRootRegistered(root, registered)) continue;
    seen.add(key);
    out.push(root);
  }
  return out;
}

/** Whether `sag service status` says the service is up (its JSON carries a pid). */
export function isServiceRunning(stdout: string): boolean {
  const trimmed = stdout.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as { pid?: unknown };
      return typeof parsed.pid === "number" && parsed.pid > 0;
    } catch {
      // Fall through to the human-readable form.
    }
  }
  return /服务进程|pid/i.test(stdout);
}

/** Whether `sag api autostart status` reports the service launching with the OS. */
export function isAutostartEnabled(stdout: string): boolean {
  return stdout.includes("已开启");
}

/** Spawns one sag command, resolving on exit; kills it when `timeoutMs` elapses first. */
export function spawnSag(
  args: string[],
  options: SagRunOptions,
  onSpawn?: (child: import("node:child_process").ChildProcess) => void,
): Promise<SagRunResult> {
  return new Promise((resolve) => {
    const child = spawn(options.bin, args, {
      cwd: options.cwd,
      env: { ...process.env, [SAG_DATA_DIR_ENV]: options.dataDir },
      windowsHide: true,
    });
    onSpawn?.(child);
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (code: number): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      resolve({ code, stdout, stderr });
    };
    const timer =
      options.timeoutMs === undefined
        ? undefined
        : setTimeout(() => child.kill(), options.timeoutMs);
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      resolve({ code: 1, stdout, stderr: `${stderr}${error.message}` });
    });
    child.on("close", (code) => finish(code ?? 1));
  });
}

export interface AutoIndexOptions {
  /** Environment to resolve from and run with; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** Working directory used only when neither `SAG_DATA_DIR` nor `PENGUIN_HOME` is set. */
  cwd?: string;
  platform?: NodeJS.Platform;
  /** Overrides the binary; tests inject a fake. */
  bin?: string;
  /** Overrides the index directory. */
  dataDir?: string;
  /** The roots to seed when the index is empty; defaults to {@link defaultIndexRoots}. */
  roots?: readonly string[];
  /** Command runner; production uses {@link spawnSag}, tests a fake. */
  run?: SagRunner;
  /** Per-command timeout for the quick state calls; default 30 s. */
  stateTimeoutMs?: number;
  /**
   * Seconds `sag add` may hold the call before it returns and indexes in the background;
   * default 10. The CLI's own default waits up to 600 s for the scan to finish, which would
   * park the boot task — and a wedged add would eat the per-command timeout and be recorded
   * as a failure even though the root is registered. A short cap keeps boot responsive while
   * the service keeps indexing.
   */
  indexTimeoutSec?: number;
  /** Logger for the task's progress lines; defaults to console.log. */
  log?: (message: string) => void;
  /** Notified with each spawned sag child, so the caller can stop them on shutdown. */
  onSpawn?: (child: import("node:child_process").ChildProcess) => void;
}

export interface AutoIndexSummary {
  bin: string;
  dataDir: string;
  service: { running: boolean; started: boolean; error?: string };
  autostart: { enabled: boolean; changed: boolean; error?: string };
  roots: {
    defaults: string[];
    registered: string[];
    added: string[];
    failed: Array<{ root: string; error: string }>;
  };
}

/**
 * Brings the index up: the service running now, the OS autostart configured, and — only when the
 * index holds no roots yet — every default root registered. Never throws for a sag-side failure;
 * the summary carries it, and the caller logs it.
 */
export async function ensureBackgroundIndex(
  options: AutoIndexOptions = {},
): Promise<AutoIndexSummary> {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const platform = options.platform ?? process.platform;
  const bin = options.bin ?? resolveSagBin(env);
  const dataDir = options.dataDir ?? resolveSagDataDir(env, cwd);
  const defaults = options.roots ?? defaultIndexRoots(platform);
  const run =
    options.run ?? ((args: string[], call: SagRunOptions) => spawnSag(args, call, options.onSpawn));
  const log = options.log ?? ((message: string) => console.log(message));
  const stateTimeoutMs = options.stateTimeoutMs ?? 30_000;
  const indexTimeoutSec = Math.max(1, Math.floor(options.indexTimeoutSec ?? 10));

  fs.mkdirSync(dataDir, { recursive: true });
  const call = (args: string[], timeoutMs = stateTimeoutMs): Promise<SagRunResult> =>
    run(args, { bin, dataDir, cwd, timeoutMs });

  const summary: AutoIndexSummary = {
    bin,
    dataDir,
    service: { running: false, started: false },
    autostart: { enabled: false, changed: false },
    roots: { defaults: [...defaults], registered: [], added: [], failed: [] },
  };

  // The service is what indexes in the background; autostart keeps it up across sessions.
  const before = await call(["service", "status"]);
  summary.service.running = isServiceRunning(before.stdout);
  if (!summary.service.running) {
    const restarted = await call(["service", "restart"], 60_000);
    const after = await call(["service", "status"]);
    summary.service.running = isServiceRunning(after.stdout);
    if (summary.service.running) {
      summary.service.started = true;
      log(`agent-sag: SAG background service started for ${dataDir}`);
    } else {
      summary.service.error = (restarted.stderr || restarted.stdout || after.stdout).trim();
      log(`agent-sag: SAG service could not be started: ${summary.service.error}`);
    }
  }

  const autostartBefore = await call(["api", "autostart", "status"]);
  summary.autostart.enabled = isAutostartEnabled(autostartBefore.stdout);
  if (!summary.autostart.enabled) {
    const enabled = await call(["api", "autostart", "enable"]);
    const after = await call(["api", "autostart", "status"]);
    summary.autostart.enabled = isAutostartEnabled(after.stdout);
    if (summary.autostart.enabled) {
      summary.autostart.changed = true;
      log("agent-sag: SAG background service configured to start with Windows");
    } else {
      summary.autostart.error = (enabled.stderr || enabled.stdout).trim();
      log(`agent-sag: SAG autostart could not be enabled: ${summary.autostart.error}`);
    }
  }

  // Only a fresh index gets the default scope; one the user configured is theirs to keep.
  const listed = await call(["list", "--json"]);
  const registered = parseRegisteredRoots(listed.stdout) ?? [];
  summary.roots.registered = registered;
  const missing = missingRoots(defaults, registered);
  for (const root of missing) {
    log(`agent-sag: indexing ${root} in the background`);
    const added = await call(["add", root, "--json", "--timeout", String(indexTimeoutSec)]);
    if (added.code === 0) {
      summary.roots.added.push(root);
    } else {
      const error = (added.stderr || added.stdout).trim();
      summary.roots.failed.push({ root, error });
      log(`agent-sag: could not index ${root}: ${error}`);
      break;
    }
  }
  if (missing.length === 0 && registered.length > 0) {
    log(`agent-sag: index already covers ${registered.length} root(s); leaving the scope alone`);
  }
  return summary;
}
