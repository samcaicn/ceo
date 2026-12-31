import { describe, expect, it } from "vitest";
import {
  JEV_NOT_CONFIGURED,
  isJevNotConfigured,
  parseSagJson,
  SagUnavailableError,
  searchLocal,
} from "../src/search.js";

const okOutput = {
  protocol_version: 2,
  scope: "C:\\d\\aibuddy",
  results: [
    {
      path: "./notes.txt",
      absolutePath: "\\\\?\\C:\\d\\aibuddy\\notes.txt",
      start_line: 1,
      end_line: 1,
      content: "M0 验收全绿。",
    },
  ],
  files: [],
  matched: true,
  truncated: false,
};

describe("parseSagJson", () => {
  it("accepts the protocol object and rejects anything else", () => {
    expect(parseSagJson(JSON.stringify(okOutput))).toEqual(okOutput);
    expect(parseSagJson("error: the subcommand cannot be used")).toBeNull();
    expect(parseSagJson("{not json")).toBeNull();
  });
});

describe("searchLocal", () => {
  const base = { query: "M0", bin: "sag", dataDir: "/tmp/sag" };

  it("answers semantic when the judge model is configured", () => {
    const calls: string[][] = [];
    const outcome = searchLocal(base, (args) => {
      calls.push(args);
      return { code: 0, stdout: JSON.stringify(okOutput), stderr: "" };
    });
    expect(outcome.mode).toBe("semantic");
    expect(outcome.evidence[0]?.content).toContain("M0 验收");
    expect(calls[0]).toContain("--json");
    expect(calls[0]).toContain("-c");
  });

  it("falls back to fixed-string lexical exactly on the JEV-missing failure", () => {
    const calls: string[][] = [];
    const outcome = searchLocal(base, (args) => {
      calls.push(args);
      if (calls.length === 1) {
        return { code: 1, stdout: "", stderr: `error: ${JEV_NOT_CONFIGURED}` };
      }
      return { code: 0, stdout: JSON.stringify(okOutput), stderr: "" };
    });
    expect(outcome.mode).toBe("fixed");
    expect(calls[0]?.[0]).toBe("M0");
    expect(calls[1]?.[0]).toBe("-F");
    expect(calls[1]?.[1]).toBe("M0");
  });

  it("does not fall back for an unrelated semantic failure", () => {
    const run = (): { code: number; stdout: string; stderr: string } => ({
      code: 2,
      stdout: "",
      stderr: "error: index corrupt",
    });
    expect(() => searchLocal(base, run)).toThrow(SagUnavailableError);
  });

  it("runs fixed mode directly when asked", () => {
    const calls: string[][] = [];
    searchLocal({ ...base, mode: "fixed" }, (args) => {
      calls.push(args);
      return { code: 0, stdout: JSON.stringify(okOutput), stderr: "" };
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[0]).toBe("-F");
  });
});

describe("isJevNotConfigured", () => {
  it("matches only the explicit message", () => {
    expect(isJevNotConfigured({ code: 1, stdout: JEV_NOT_CONFIGURED, stderr: "" })).toBe(true);
    expect(isJevNotConfigured({ code: 1, stdout: "", stderr: "JEV 未配置" })).toBe(true);
    expect(isJevNotConfigured({ code: 1, stdout: "", stderr: "timeout" })).toBe(false);
  });
});
