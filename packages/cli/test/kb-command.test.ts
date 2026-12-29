/**
 * `penguin kb …` — the five knowledge subcommands' behaviour, driven through an injected
 * {@link KbEffects}: no sag binary, no index, no workspace. What is under test is the part
 * that is ours — which sag invocation each subcommand makes, how its reply is rendered,
 * and which exit codes pass through — not the kernel's own output.
 */
import { describe, expect, it } from "vitest";
import path from "node:path";
import {
  kbAddPath,
  kbExclude,
  kbIndex,
  kbSearch,
  kbStatus,
  resolveSagBin,
  type KbEffects,
  type KbResult,
} from "../src/commands/kb.js";
import {
  SagUnavailableError,
  type SagEvidence,
  type SagRunResult,
  type SearchOptions,
  type SearchOutcome,
} from "@prismshadow/penguin-library-knowledge";

/** One recorded sag invocation. */
interface Call {
  args: string[];
  options: { bin: string; dataDir: string; cwd?: string; timeoutMs?: number };
}

function result(code: number, stdout: string, stderr = ""): SagRunResult {
  return { code, stdout, stderr };
}

/** A fake kernel: every invocation lands in `calls`; replies come from `byArgs` by substring. */
function fakeKernel(
  calls: Call[],
  replies: Array<[needle: string, reply: SagRunResult]> = [],
  searchOutcome?: SearchOutcome | Error,
): KbEffects {
  return {
    bin: () => "/fake/sag",
    run: (args, options) => {
      const call: Call = { args, options };
      calls.push(call);
      for (const [needle, reply] of replies) {
        if (args.some((arg) => arg.includes(needle))) return reply;
      }
      return result(0, "");
    },
    search: () => {
      if (searchOutcome instanceof Error) throw searchOutcome;
      return (
        searchOutcome ?? {
          evidence: [],
          mode: "fixed",
          output: {
            protocol_version: 2,
            scope: ".",
            results: [],
            files: [],
            matched: false,
            truncated: false,
          },
        }
      );
    },
  };
}

function fakeOutcome(evidence: SagEvidence[], mode: "semantic" | "fixed" = "fixed"): SearchOutcome {
  return {
    evidence,
    mode,
    output: {
      protocol_version: 2,
      scope: ".",
      results: evidence,
      files: [],
      matched: evidence.length > 0,
      truncated: false,
    },
  };
}

const DATA_DIR = "/ws/data/sag";
const CWD = "/ws";

describe("kb status", () => {
  it("runs status then list, and renders one line per registered root", () => {
    const calls: Call[] = [];
    const fx = fakeKernel(calls, [
      ["status", result(0, "service: connected\nversion: 0.3.11\n")],
      ["list", result(0, JSON.stringify([{ path: "C:\\ws", status: "ready", indexed_files: 42 }]))],
    ]);
    const out: KbResult = kbStatus(fx, DATA_DIR, CWD);
    expect(out.code).toBe(0);
    expect(out.text).toContain("service: connected");
    expect(out.text).toContain("roots:");
    expect(out.text).toContain("C:\\ws  ready  42 files");
    // Exactly the two invocations, in that order, both aimed at this workspace's index.
    expect(calls.map((call) => call.args)).toEqual([["status"], ["list", "--json"]]);
    expect(calls[0]!.options.dataDir).toBe(DATA_DIR);
    expect(calls[0]!.options.cwd).toBe(CWD);
  });

  it("emits JSON on request, keeping an unparseable list reply as text", () => {
    const fx = fakeKernel(
      [],
      [
        ["status", result(0, "service: connected")],
        ["list", result(0, "not json")],
      ],
    );
    const out = kbStatus(fx, DATA_DIR, CWD, true);
    expect(out.code).toBe(0);
    expect(JSON.parse(out.text)).toEqual({ service: "service: connected", roots: "not json" });
  });

  it("reports an invocation error (exit 2) instead of a state report", () => {
    const fx = fakeKernel([], [["status", result(2, "", "sag: command not found")]]);
    const out = kbStatus(fx, DATA_DIR, CWD);
    expect(out.code).toBe(2);
    expect(out.text).toContain("command not found");
  });
});

describe("kb index / add-path / exclude", () => {
  const checkReply = JSON.stringify({
    path: "C:\\ws\\notes",
    coverage: "included",
    index_ready: true,
    indexed_files: 7,
  });

  it("checks a directory given as relative, resolved against the cwd, and passes the exit code through", () => {
    const calls: Call[] = [];
    const fx = fakeKernel(calls, [["check", result(1, checkReply)]]);
    const out = kbIndex(fx, DATA_DIR, "notes", CWD);
    expect(calls[0]!.args).toEqual(["check", "--json", "C:\\ws\\notes"]);
    expect(out.code).toBe(1); // 1 is sag's "registered but not ready" answer, not our failure
    expect(out.text).toContain("coverage: included");
    expect(out.text).toContain("indexed_files: 7");
  });

  it("checks the cwd itself when no directory is given", () => {
    const calls: Call[] = [];
    const fx = fakeKernel(calls, [["check", result(0, checkReply)]]);
    kbIndex(fx, DATA_DIR, undefined, CWD);
    expect(calls[0]!.args).toEqual(["check", "--json"]);
  });

  it("renders the raw JSON with --json, and falls back to the raw text when it is not JSON", () => {
    const json = fakeKernel([], [["check", result(0, checkReply)]]);
    expect(JSON.parse(kbIndex(json, DATA_DIR, undefined, CWD, true).text)).toEqual(
      JSON.parse(checkReply),
    );
    const plain = fakeKernel([], [["check", result(1, "partial coverage")]]);
    expect(kbIndex(plain, DATA_DIR, undefined, CWD, true).text).toBe("partial coverage");
  });

  it("adds a path with --json and reports the resulting status", () => {
    const calls: Call[] = [];
    const fx = fakeKernel(calls, [
      ["add", result(0, JSON.stringify({ path: "D:\\docs", index_status: "indexing" }))],
    ]);
    const out = kbAddPath(fx, DATA_DIR, "D:\\docs", CWD);
    expect(calls[0]!.args).toEqual(["add", "D:\\docs", "--json"]);
    expect(out.text).toContain("path: D:\\docs");
    expect(out.text).toContain("index_status: indexing");
  });

  it("excludes a path via sag remove, and never touches the protected system segments", () => {
    const calls: Call[] = [];
    const fx = fakeKernel(calls, [
      ["remove", result(0, JSON.stringify({ path: "C:\\ws\\node_modules" }))],
    ]);
    const out = kbExclude(fx, DATA_DIR, "node_modules", CWD);
    expect(calls[0]!.args).toEqual(["remove", "C:\\ws\\node_modules", "--json"]);
    expect(out.text).toContain("excluded: C:\\ws\\node_modules");
  });
});

describe("kb search", () => {
  it("renders evidence as path:start-end lines with the first matched line", () => {
    const fx = fakeKernel(
      [],
      [],
      fakeOutcome([
        {
          path: "README.md",
          absolutePath: "C:\\ws\\README.md",
          startLine: 3,
          endLine: 4,
          content: "hello\nworld",
        },
      ]),
    );
    const out = kbSearch(fx, "how does it start", undefined, CWD);
    expect(out.code).toBe(0);
    expect(out.text).toBe("README.md:3-4  hello");
  });

  it("answers a successful empty search distinctly, and honours --json", () => {
    const empty = fakeKernel([], [], fakeOutcome([]));
    expect(kbSearch(empty, "nothing", undefined, CWD).text).toBe("no matches");
    expect(JSON.parse(kbSearch(empty, "nothing", undefined, CWD, true).text)).toEqual({
      mode: "fixed",
      evidence: [],
    });
  });

  it("emits the mode and evidence as JSON, naming the mode that actually answered", () => {
    const fx = fakeKernel(
      [],
      [],
      fakeOutcome(
        [{ path: "a.md", absolutePath: "C:\\ws\\a.md", startLine: 1, endLine: 1 }],
        "semantic",
      ),
    );
    const parsed = JSON.parse(kbSearch(fx, "q", undefined, CWD, true).text);
    expect(parsed.mode).toBe("semantic");
    expect(parsed.evidence[0]).toMatchObject({ path: "a.md", startLine: 1 });
  });

  it("turns a kernel that cannot answer into exit 1 with its message, not a crash", () => {
    const unavailable = new SagUnavailableError(
      { query: "q", bin: "/fake/sag", dataDir: DATA_DIR },
      result(1, "", "JEV 未配置"),
    );
    const fx = fakeKernel([], [], unavailable);
    const out = kbSearch(fx, "q", undefined, CWD);
    expect(out.code).toBe(1);
    expect(out.text).toContain("sag search failed");
  });

  it("pins the matcher with a mode and resolves a relative directory against the working directory", () => {
    const seen: SearchOptions[] = [];
    const fx: KbEffects = {
      bin: () => "/fake/sag",
      run: () => result(0, ""),
      search: (options) => {
        seen.push(options);
        return fakeOutcome([]);
      },
    };
    expect(kbSearch(fx, "q", "sub", CWD, false, "semantic").code).toBe(0);
    expect(seen[0]).toMatchObject({
      query: "q",
      mode: "semantic",
      dir: path.resolve(CWD, "sub"),
      cwd: CWD,
    });
  });
});

describe("resolveSagBin", () => {
  it("honours SAG_BIN before anything else", () => {
    expect(resolveSagBin({ SAG_BIN: "  /opt/sag/bin/sag  " })).toBe("/opt/sag/bin/sag");
  });

  it("treats a blank override as unset rather than returning it", () => {
    // Blank means unset; resolution continues to the host's platform build (or PATH), and
    // whatever it finds is a real path, never the blank string.
    const resolved = resolveSagBin({ SAG_BIN: "   " });
    expect(resolved.trim().length).toBeGreaterThan(0);
    expect(resolved).not.toBe("   ");
  });
});
