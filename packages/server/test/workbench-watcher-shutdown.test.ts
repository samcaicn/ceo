import fs from "node:fs/promises";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { apiClient, createTestApp, loginAdmin } from "./helpers.js";

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, resolve: open };
}

it("discards a watched folder removal that settles after the host closes", async () => {
  const t = await createTestApp();
  const client = apiClient(t.app, (await loginAdmin(t.app)).cookie);
  const root = "/api/projects/default_project/agents/default_agent/workbenches";
  const dir = path.join(
    t.root,
    "projects/default_project/agents/default_agent/agent_state/workbenches/benchmark",
  );
  // This build ships no preinstalled workbench on the default Agent, so the watched folder is
  // written here; the case is about the watcher, not about which package owns the tab.
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "benchmark", penguin: { version: "2026.1.1", modules: [] } }),
  );
  await fs.writeFile(path.join(dir, "index.ts"), "export default {};\n");
  const entered = gate();
  const release = gate();
  const finished = gate();
  const realRead = fs.readFile.bind(fs);
  let stopped = false;
  const read = vi.spyOn(fs, "readFile");
  try {
    expect((await client.get(root + "?id=benchmark")).status).toBe(200);
    read.mockImplementation(async (filename, options) => {
      if (filename === path.join(dir, "package.json")) {
        entered.resolve();
        await release.promise;
        try {
          return await realRead(filename, options);
        } finally {
          finished.resolve();
        }
      }
      return realRead(filename, options);
    });
    await fs.appendFile(path.join(dir, "index.ts"), "\n");
    await entered.promise;
    await t.cleanup();
    stopped = true;
    const prepares = vi.spyOn(t.deps.db, "prepare");
    try {
      release.resolve();
      await finished.promise;
      await setImmediate();
      expect(prepares).not.toHaveBeenCalled();
    } finally {
      prepares.mockRestore();
    }
  } finally {
    release.resolve();
    read.mockRestore();
    if (!stopped) await t.cleanup();
  }
});
