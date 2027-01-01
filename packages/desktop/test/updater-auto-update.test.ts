/**
 * The automatic update policy (src/updater.ts): an automatic check downloads a release by itself,
 * and a build waiting to be installed goes out either at quit ("本次关闭时") or through the one
 * prompt a later launch makes ("下次启动时"). Manual and web-relayed checks keep the old
 * contract — they only offer, downloading stays the user's call. Electron and electron-updater
 * are the edge, replaced here; the pending record is real, in a per-test userData directory.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

type Handler = (payload?: unknown) => void;

const edge = vi.hoisted(() => {
  const fn = () => vi.fn();
  return {
    handlers: new Map<string, Handler>(),
    fetch: fn(),
    dialog: fn(),
    setFeedURL: fn(),
    checkForUpdates: fn(),
    downloadUpdate: fn(),
    quitAndInstall: fn(),
    userData: { value: "" },
    appVersion: { value: "0.2.23" },
  };
});

vi.mock("electron", () => ({
  app: {
    isPackaged: true,
    getVersion: () => edge.appVersion.value,
    getPath: () => edge.userData.value,
  },
  dialog: { showMessageBox: edge.dialog },
  net: { fetch: edge.fetch },
  shell: { openExternal: vi.fn() },
}));

vi.mock("electron-updater", () => {
  class Updater {
    on = (event: string, cb: Handler) => edge.handlers.set(event, cb);
    setFeedURL = edge.setFeedURL;
    checkForUpdates = edge.checkForUpdates;
    downloadUpdate = edge.downloadUpdate;
    quitAndInstall = edge.quitAndInstall;
  }
  return { default: { autoUpdater: {}, NsisUpdater: Updater, AppUpdater: Updater } };
});

// WindowsUpdater's real quitAndInstall verifies a downloaded installer first; the swap itself
// is the code under test, so the class keeps the same surface without the signature stop.
vi.mock("../src/windows-updater.js", () => {
  class WindowsUpdater {
    on = (event: string, cb: Handler) => edge.handlers.set(event, cb);
    setFeedURL = edge.setFeedURL;
    checkForUpdates = edge.checkForUpdates;
    downloadUpdate = edge.downloadUpdate;
    quitAndInstall = edge.quitAndInstall;
  }
  class WindowsUpdateVerificationError extends Error {}
  return { WindowsUpdater, WindowsUpdateVerificationError };
});

/** Imports the updater fresh, with a private userData directory and a GitHub feed (no probing). */
async function load(opts: { pending?: string } = {}) {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubEnv("PENGUIN_UPDATE_SOURCE", "github");
  vi.stubEnv("PENGUIN_UPDATE_FEED_URL", "");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ceobuddy-updater-test-"));
  edge.userData.value = dir;
  if (opts.pending !== undefined) {
    fs.writeFileSync(
      path.join(dir, "update-pending.json"),
      JSON.stringify({ version: opts.pending, at: new Date().toISOString() }),
      "utf8",
    );
  }
  edge.handlers.clear();
  edge.setFeedURL.mockReset();
  edge.checkForUpdates.mockReset().mockResolvedValue(null);
  edge.downloadUpdate.mockReset().mockResolvedValue(undefined);
  edge.quitAndInstall.mockReset();
  edge.dialog.mockReset().mockResolvedValue({ response: 1 });
  edge.fetch.mockReset().mockRejectedValue(new Error("offline"));
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  const api = await import("../src/updater.js");
  return { api, dir };
}

/** Fires one of the events electron-updater would emit. */
function emit(event: string, payload?: unknown): void {
  edge.handlers.get(event)?.(payload);
}

const FIRST_CHECK_DELAY_MS = 20_000;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("automatic updates", () => {
  it("downloads a release an automatic check finds, without asking anyone", async () => {
    const { api } = await load();
    api.initUpdater(() => null);
    api.noteMainWindowShown();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);
    expect(edge.checkForUpdates).toHaveBeenCalled();

    emit("update-available", { version: "0.2.26" });
    await vi.waitFor(() => expect(edge.downloadUpdate).toHaveBeenCalled());
    expect(api.getUpdaterStatus().version).toBe("0.2.26");
    expect(edge.dialog).not.toHaveBeenCalled();
  });

  it("leaves a web-relayed check as an offer only", async () => {
    const { api } = await load();
    api.initUpdater(() => null);
    api.handleUpdaterCommand("check");
    await vi.waitFor(() => expect(edge.checkForUpdates).toHaveBeenCalled());

    emit("update-available", { version: "0.2.26" });
    expect(edge.downloadUpdate).not.toHaveBeenCalled();
    expect(api.getUpdaterStatus().state).toBe("available");
  });

  it("records the downloaded build for the next launch", async () => {
    const { api, dir } = await load();
    api.initUpdater(() => null);
    api.noteMainWindowShown();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);
    emit("update-available", { version: "0.2.26" });
    await vi.waitFor(() => expect(edge.downloadUpdate).toHaveBeenCalled());
    emit("update-downloaded", { version: "0.2.26" });

    expect(api.getUpdaterStatus().state).toBe("downloaded");
    const recorded = JSON.parse(fs.readFileSync(path.join(dir, "update-pending.json"), "utf8")) as {
      version?: string;
    };
    expect(recorded.version).toBe("0.2.26");
  });

  it("installs a version left pending, silently, exactly once at quit", async () => {
    const { api } = await load({ pending: "0.2.26" });
    api.initUpdater(() => null);
    const prepare = vi.fn(async () => true);
    api.setInstallGate({ prepare, restore: () => {} });

    expect(api.installDownloadedOnQuit()).toBe(true);
    await vi.waitFor(() => expect(edge.quitAndInstall).toHaveBeenCalledWith(true, true));
    expect(prepare).toHaveBeenCalledTimes(1);
    // The one arrangement stands: a second quit pass must not run quitAndInstall again.
    expect(api.installDownloadedOnQuit()).toBe(false);
  });

  it("asks once at launch for a build an earlier session left, and Later installs nothing", async () => {
    const { api } = await load({ pending: "0.2.26" });
    api.initUpdater(() => null);
    expect(api.getUpdaterStatus().state).toBe("downloaded");

    api.noteMainWindowShown();
    await vi.waitFor(() => expect(edge.dialog).toHaveBeenCalledTimes(1));
    api.noteMainWindowShown();
    await vi.advanceTimersByTimeAsync(0);
    expect(edge.dialog).toHaveBeenCalledTimes(1);
    expect(edge.quitAndInstall).not.toHaveBeenCalled();
  });

  it("clears a pending version that is already the running one", async () => {
    const { api, dir } = await load({ pending: "0.2.23" });
    api.initUpdater(() => null);
    expect(fs.existsSync(path.join(dir, "update-pending.json"))).toBe(false);
    expect(api.getUpdaterStatus().state).not.toBe("downloaded");
  });
});
