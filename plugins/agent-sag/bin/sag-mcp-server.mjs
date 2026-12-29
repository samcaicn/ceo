#!/usr/bin/env node
/**
 * The `sag` MCP server of the agent-sag plugin: a stdio JSON-RPC loop over the SAG kernel.
 *
 * Self-contained by rule — a builtin plugin ships no runtime dependencies, so this script
 * carries its own copy of the two conventions (binary resolution, data directory, JEV fallback)
 * rather than importing `@prismshadow/penguin-library-knowledge`. It speaks the MCP protocol
 * directly: newline-delimited JSON-RPC on stdin/stdout, diagnostics on stderr only.
 *
 * Tools:
 *   search(query, mode?, dir?, maxResults?) — semantic when a judge model is configured,
 *        fixed-string lexical otherwise (`mode` pins one; `auto` is the default);
 *   folders() — what the index holds and each root's status;
 *   match(pattern, regexp = true) — lexical matching (-E, or -F when regexp=false).
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const PROTOCOL_VERSION = "2024-11-05";
const SERVER_INFO = { name: "sag", title: "SAG local knowledge", version: "0.2.23" };

/** The sag binary: an explicit override, else the host's @zleap-ai/sag platform build, else PATH. */
function resolveSagBin(env = process.env) {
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
 * The index directory: explicit `SAG_DATA_DIR`, else `$PENGUIN_HOME/data/sag`, else `data/sag`
 * under the working directory — the same order `library/knowledge`'s `resolveSagDataDir` and the
 * `penguin kb` CLI resolve, so every surface shares one index even when their working directories
 * differ (the packaged server's cwd is not the data root).
 */
const dataDir = () => {
  const explicit = process.env.SAG_DATA_DIR?.trim();
  if (explicit) return path.resolve(explicit);
  const home = process.env.PENGUIN_HOME?.trim();
  return path.resolve(
    home ? path.join(home, "data", "sag") : path.join(process.cwd(), "data", "sag"),
  );
};

function run(bin, args, timeoutMs = 60_000) {
  const probe = spawnSync(bin, args, {
    encoding: "utf8",
    timeout: timeoutMs,
    env: { ...process.env, SAG_DATA_DIR: dataDir() },
  });
  return { code: probe.status ?? 1, stdout: probe.stdout ?? "", stderr: probe.stderr ?? "" };
}

/** Parses the protocol JSON (`--json`); null when the reply is not a protocol object. */
function parseJson(stdout) {
  const trimmed = (stdout || "").trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed.results) ? parsed : null;
  } catch {
    return null;
  }
}

const isJevMissing = (result) => `${result.stdout}\n${result.stderr}`.includes("JEV 未配置");

function search(args) {
  const query = String(args.query ?? "").trim();
  if (!query) throw new Error("search requires a query");
  const mode = args.mode ?? "auto";
  const extra = [];
  if (args.maxResults !== undefined) extra.push("-m", String(args.maxResults));
  if (args.dir) extra.push(String(args.dir));
  const attempts = mode === "auto" ? ["semantic", "fixed"] : [mode];
  const bin = resolveSagBin();
  for (const attempt of attempts) {
    const argv = attempt === "fixed" ? ["-F", query, ...extra] : [query, ...extra];
    const result = run(bin, [...argv, "--json", "-c"]);
    const output = parseJson(result.stdout);
    if (result.code === 0 && output) {
      return { evidence: output.results ?? [], mode: attempt, scope: output.scope };
    }
    if (attempt === "semantic" && !isJevMissing(result)) {
      throw new Error(
        `semantic search failed: ${(result.stderr || result.stdout).trim().split("\n")[0]}`,
      );
    }
  }
  throw new Error(`sag search failed for ${JSON.stringify(query)}`);
}

function folders() {
  const bin = resolveSagBin();
  const result = run(bin, ["list", "--json"]);
  if (result.code !== 0)
    throw new Error(`sag list failed: ${(result.stderr || result.stdout).trim()}`);
  return { roots: JSON.parse(result.stdout) };
}

function match(args) {
  const pattern = String(args.pattern ?? "").trim();
  if (!pattern) throw new Error("match requires a pattern");
  const regexp = args.regexp !== false;
  const bin = resolveSagBin();
  const result = run(bin, [regexp ? "-E" : "-F", pattern, "--json", "-c"]);
  const output = parseJson(result.stdout);
  if (result.code !== 0 || !output) {
    throw new Error(`sag match failed: ${(result.stderr || result.stdout).trim().split("\n")[0]}`);
  }
  return { evidence: output.results ?? [], matched: output.matched };
}

const TOOLS = [
  {
    name: "search",
    description:
      "Search the machine's locally indexed files. Semantic when a judge model is configured, lexical (-F) otherwise. Returns file paths with line intervals and matched content.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "What to look for." },
        mode: {
          type: "string",
          enum: ["auto", "semantic", "fixed"],
          description: "Defaults to auto.",
        },
        dir: { type: "string", description: "Limit the search to this directory." },
        maxResults: { type: "number", description: "Maximum evidence blocks (default 10)." },
      },
      required: ["query"],
    },
  },
  {
    name: "folders",
    description: "List the indexed roots and each one's status (path, status, document count).",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "match",
    description: "Lexical match: extended regexp (default) or fixed string, entirely local.",
    inputSchema: {
      type: "object",
      properties: {
        pattern: { type: "string" },
        regexp: { type: "boolean", description: "true (default) for -E, false for -F." },
      },
      required: ["pattern"],
    },
  },
];

function respond(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
}

function respondError(id, code, message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } })}\n`);
}

function textResult(text, isError = false) {
  return { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) };
}

async function main() {
  const readline = await import("node:readline");
  const rl = readline.createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    const text = line.trim();
    if (!text) return;
    let request;
    try {
      request = JSON.parse(text);
    } catch {
      respondError(null, -32700, "parse error");
      return;
    }
    const { id, method, params } = request;
    const reply = (fn) => {
      if (id === undefined) return; // a notification answers nothing
      try {
        respond(id, fn(params ?? {}));
      } catch (error) {
        respondError(id, -32000, error instanceof Error ? error.message : String(error));
      }
    };
    switch (method) {
      case "initialize":
        reply(() => ({
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        }));
        break;
      case "notifications/initialized":
        break;
      case "ping":
        reply(() => ({}));
        break;
      case "tools/list":
        reply(() => ({ tools: TOOLS }));
        break;
      case "tools/call":
        reply((p) => {
          const name = p?.name;
          const args = p?.arguments ?? {};
          if (name === "search") return textResult(JSON.stringify(search(args)));
          if (name === "folders") return textResult(JSON.stringify(folders()));
          if (name === "match") return textResult(JSON.stringify(match(args)));
          throw new Error(`unknown tool: ${String(name)}`);
        });
        break;
      default:
        if (id !== undefined) respondError(id, -32601, `method not found: ${String(method)}`);
    }
  });
  rl.on("close", () => process.exit(0));
}

main().catch((error) => {
  process.stderr.write(`sag-mcp-server: ${error instanceof Error ? error.stack : String(error)}\n`);
  process.exit(1);
});
