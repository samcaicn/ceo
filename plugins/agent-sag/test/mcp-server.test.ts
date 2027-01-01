import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The MCP server is a self-contained stdio script (no imports of the workspace), so it is exercised
 * exactly as the runtime runs it: launch `node bin/sag-mcp-server.mjs`, speak newline-delimited
 * JSON-RPC, and read the frames back. No sag binary is needed for these frames — every failure
 * the tests touch happens before one is resolved.
 */
const server = path.join(import.meta.dirname, "../bin/sag-mcp-server.mjs");

interface Frame {
  jsonrpc: string;
  id: number | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

function talk(requests: string[]): Frame[] {
  const input = `${requests.join("\n")}\n`;
  const run = spawnSync(process.execPath, [server], { encoding: "utf8", input, timeout: 20_000 });
  const frames = (run.stdout || "")
    .split(/\r?\n/)
    .filter((line) => line.trim().startsWith("{"))
    .map((line) => JSON.parse(line) as Frame);
  return frames;
}

const initialize =
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"test","version":"0"}}}';
const toolsList = '{"jsonrpc":"2.0","id":2,"method":"tools/list"}';
const ping = '{"jsonrpc":"2.0","id":3,"method":"ping"}';
const searchNoQuery =
  '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"search","arguments":{}}}';
const unknownTool =
  '{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"nope","arguments":{}}}';

describe("the sag MCP server speaks the protocol", () => {
  const frames = talk([initialize, toolsList, ping, searchNoQuery, unknownTool]);
  const byId = new Map(frames.map((frame) => [frame.id, frame]));

  it("answers initialize with its identity", () => {
    const init = byId.get(1);
    expect(init?.error).toBeUndefined();
    const info = init?.result?.serverInfo as { name: string; version: string } | undefined;
    expect(info?.name).toBe("sag");
    expect(info?.version).toBeTruthy();
  });

  it("lists the three local-knowledge tools", () => {
    const names = (byId.get(2)?.result?.tools as Array<{ name: string }> | undefined)?.map(
      (tool) => tool.name,
    );
    expect(names).toEqual(["search", "folders", "match"]);
  });

  it("answers ping", () => {
    expect(byId.get(3)?.result).toEqual({});
  });

  it("rejects a search without a query as an error frame", () => {
    const frame = byId.get(4);
    expect(frame?.result).toBeUndefined();
    expect(frame?.error?.message).toMatch(/requires a query/);
  });

  it("rejects an unknown tool", () => {
    const frame = byId.get(5);
    expect(frame?.error?.message).toMatch(/unknown tool/);
  });

  it("never writes diagnostics to stdout", () => {
    const run = spawnSync(process.execPath, [server], {
      encoding: "utf8",
      input: `${initialize}\n`,
      timeout: 20_000,
    });
    const lines = (run.stdout || "").split(/\r?\n/).filter(Boolean);
    expect(lines.every((line) => line.trim().startsWith("{"))).toBe(true);
    expect(run.stderr ?? "").toBe("");
  });
});
