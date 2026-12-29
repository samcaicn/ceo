/**
 * Auto-update.
 *
 * electron-updater against the GitHub Releases feed the build publishes
 * (`latest*.yml` + `.blockmap` ship as Release assets). Updates surface in two places:
 * the native app-menu item with its dialogs, and the update button beside the account in
 * the shell's own window — fed over the utilityProcess port to the embedded server (main.ts pushes each
 * status fold, GET /api/desktop/update serves it). The window itself stays a plain
 * browser: the relay adds server HTTP surface, never a renderer IPC bridge.
 *
 * A check only looks: it ends in `available`, and nothing is fetched until the user says
 * so — from the Web App's update dialogs (the relayed `download` command) or from the native
 * dialog a menu-driven check ends in. Automatic checks are quiet: they run on a timer and
 * surface an offer only as the page's update button. A manual check reports every outcome (already
 * up to date / a release offered / failed), the same rule the Web App's update entry
 * follows — a manual action that answers with silence reads as broken. A web-initiated
 * check or download is manual too, but its outcomes render in the modal that asked, not
 * in dialogs: the native restart prompt follows only a download the native dialog started.
 *
 * Release builds use Developer ID signing on macOS and Authenticode signing on Windows;
 * unsigned dry-run artifacts can still find updates, but platform trust and release
 * gates only apply to signed release builds. Linux AppImage continues without
 * code-signing for now.
 */
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { app, dialog, net } from "electron";
import type { BrowserWindow } from "electron";
import electronUpdater from "electron-updater";
import type {
  DesktopUpdateStatus,
  DesktopUpdaterCommandMessage,
} from "@prismshadow/penguin-library-setting/types";
import { resolveProfile } from "./app-identity.js";
import { logLine } from "./desktop-log.js";
import { feedUrlOverride, updateSourceConfig, updateSupport } from "./update-support.js";
import {
  feedLabel,
  ossFeedUrl,
  resolveOssLatestTag,
  selectAutoUpdateFeed,
  selectWorkerFeeds,
  workerOriginsFromEnv,
} from "./update-source.js";
import type { FetchFn } from "./update-source.js";
import { runHotUpdateCheck } from "./hot-update.js";
import type { HotFetch } from "./hot-update.js";
import { initialUpdateStatus, nextUpdateStatus } from "./updater-status.js";
import type { UpdaterEvent } from "./updater-status.js";
import { WindowsUpdater, WindowsUpdateVerificationError } from "./windows-updater.js";

const autoUpdater =
  process.platform === "win32" ? new WindowsUpdater() : electronUpdater.autoUpdater;

/** First check runs this long after the main window is shown: what the window shows comes first. */
const FIRST_CHECK_DELAY_MS = 20_000;
/** Subsequent automatic checks. */
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** The version waiting to be installed is kept in userData/update-pending.json across launches. */
const PENDING_INSTALL_FILE = "update-pending.json";

/** Who asked for the current check: only the automatic one downloads by itself. */
type CheckOrigin = "auto" | "manual" | "web";
let checkOrigin: CheckOrigin = "auto";

/** A version an earlier session downloaded but this one has not installed yet. */
let pendingInstallVersion: string | null = null;

/** The quit-time install was already arranged: quitAndInstall runs the whole quit sequence again. */
let quitInstallRequested = false;

/** The one "ready to install" prompt a launch makes for a version left over from an earlier one. */
let pendingPromptShown = false;

function pendingInstallPath(): string {
  return path.join(app.getPath("userData"), PENDING_INSTALL_FILE);
}

/** Reads the recorded version; a missing or unreadable file is simply no pending update. */
function readPendingInstall(): string | null {
  try {
    const raw = JSON.parse(readFileSync(pendingInstallPath(), "utf8")) as { version?: unknown };
    return typeof raw.version === "string" && raw.version !== "" ? raw.version : null;
  } catch {
    return null;
  }
}

function rememberPendingInstall(version: string): void {
  pendingInstallVersion = version;
  try {
    writeFileSync(
      pendingInstallPath(),
      JSON.stringify({ version, at: new Date().toISOString() }),
      "utf8",
    );
  } catch (err) {
    log(`could not record the downloaded update for later: ${String(err)}`);
  }
}

function clearPendingInstall(): void {
  pendingInstallVersion = null;
  try {
    rmSync(pendingInstallPath(), { force: true });
  } catch (err) {
    log(`could not clear the recorded update: ${String(err)}`);
  }
}

/**
 * The release repository the GitHub CI publishes to (ceobuddy-desktop-release.yml): the tag's
 * `latest*.yml` + `*.blockmap` are its assets, which is what this feed reads.
 */
const GITHUB_FEED = {
  provider: "github" as const,
  owner: "samcaicn",
  repo: "ceo",
};

function log(line: string): void {
  logLine(`[updater] ${line}`);
}

// Pure over argv and isPackaged, so resolving it here again costs nothing and keeps the
// menu's enabled state (read before initUpdater) in step with the running instance.
const profile = resolveProfile({
  argv: process.argv,
  isPackaged: app.isPackaged,
});
let manualCheckInFlight = false;
let downloadedVersion: string | null = null;
let downloadInFlight = false;
/** The running download was started from the native dialog: its outcomes get native dialogs too. */
let nativeDownload = false;
let nativeInstall = false;

type FeedState =
  { phase: "pending" } | { phase: "unavailable" } | { phase: "ready"; fallbackUrl: string | null };
let feedState: FeedState = { phase: "pending" };
type FeedRefreshMode = "static" | "github" | "oss" | "auto-probe" | "worker";
let feedRefreshMode: FeedRefreshMode = "github";
let feedRefreshInFlight: Promise<void> | null = null;
/** The generic URL electron-updater currently points at (null = default GitHub feed). */
let activeGenericUrl: string | null = null;
/** The other pinned feed: retrying switches to it, and the pair swaps roles. */
let otherGenericUrl: string | null = null;

/** fetch for update-source.ts: Electron's proxy-aware network stack, same as updater downloads. */
const fetchForUpdateSource: FetchFn = (url, init) =>
  net.fetch(url, { headers: init.headers, signal: init.signal });

/**
 * 热更加载器（P2）接入：仅当 electron-updater 当前指向 CEOBuddy 更新服务时才检查
 * `/hot/stable.json`；公钥由 PENGUIN_HOT_PUBLIC_KEY 注入（构建/CI），未配置则静默跳过。
 * 落盘在 userData/hot/current，main.ts 启动时优先挂载为 web-dist，改动下次启动生效。
 */
const hotFetch: HotFetch = async (url, init) => {
  const res = await net.fetch(url, { headers: init?.headers });
  const buf = new Uint8Array(await res.arrayBuffer());
  return {
    ok: res.ok,
    status: res.status,
    text: async () => new TextDecoder().decode(buf),
    arrayBuffer: async () =>
      buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer,
  };
};

function hotFeedBase(): string | null {
  if (activeGenericUrl === null) return null;
  let origin = "";
  try {
    origin = new URL(activeGenericUrl).origin;
  } catch {
    return null;
  }
  const { primary, fallback } = workerOriginsFromEnv(process.env);
  return origin === primary || (fallback !== null && origin === fallback) ? origin : null;
}

let hotCheckInFlight: Promise<void> | null = null;
function maybeCheckHotUpdate(): void {
  if (hotCheckInFlight !== null) return;
  const base = hotFeedBase();
  if (base === null) return;
  const publicKey = process.env.PENGUIN_HOT_PUBLIC_KEY?.trim() ?? "";
  if (!publicKey) {
    log("hot update skipped (PENGUIN_HOT_PUBLIC_KEY unset)");
    return;
  }
  hotCheckInFlight = runHotUpdateCheck({
    channel: "stable",
    feedBase: base,
    publicKey,
    userDataDir: app.getPath("userData"),
    hostVersion: app.getVersion(),
    fetchFn: hotFetch,
    log,
  })
    .then((outcome) => {
      // 静默热更的每个结局都留一行日志：拒装/过期/校验失败若无人可读，“已更新”无从对账。
      if (outcome.kind === "applied") {
        log(`hot update ${outcome.version} staged for next launch`);
        return;
      }
      const detail =
        outcome.kind === "unavailable" || outcome.kind === "invalid-manifest"
          ? `: ${outcome.reason}`
          : outcome.kind === "host-too-old"
            ? `: requires host ${outcome.minHost}, this build is ${app.getVersion()}`
            : outcome.kind === "already-applied"
              ? `: ${outcome.version} already staged`
              : outcome.kind === "up-to-date"
                ? `: host ${app.getVersion()} is current`
                : "";
      log(`hot update ${outcome.kind}${detail}`);
    })
    .catch(() => {})
    .finally(() => {
      hotCheckInFlight = null;
    });
}

function setGenericFeed(url: string, fallbackUrl: string | null): void {
  activeGenericUrl = url;
  otherGenericUrl = fallbackUrl;
  feedState = { phase: "ready", fallbackUrl };
  autoUpdater.setFeedURL({ provider: "generic", url });
}

function setGitHubFeed(): void {
  activeGenericUrl = null;
  otherGenericUrl = null;
  feedState = { phase: "ready", fallbackUrl: null };
  autoUpdater.setFeedURL(GITHUB_FEED);
}

function switchToFallbackFeed(reason: string): boolean {
  if (downloadedVersion !== null || feedState.phase !== "ready" || feedState.fallbackUrl === null) {
    return false;
  }
  const previous = activeGenericUrl;
  const next = feedState.fallbackUrl;
  activeGenericUrl = next;
  otherGenericUrl = previous;
  feedState = { phase: "ready", fallbackUrl: null };
  autoUpdater.setFeedURL({ provider: "generic", url: next });
  log(`${feedLabel(previous ?? next)} update ${reason}; retrying ${feedLabel(next)}`);
  return true;
}

function refreshUpdateFeed(): Promise<void> {
  if (feedRefreshInFlight !== null) return feedRefreshInFlight;
  feedRefreshInFlight = refreshUpdateFeedOnce().finally(() => {
    feedRefreshInFlight = null;
  });
  return feedRefreshInFlight;
}

async function refreshUpdateFeedOnce(): Promise<void> {
  if (feedRefreshMode === "static") return;
  if (feedRefreshMode === "github") {
    setGitHubFeed();
    return;
  }

  feedState = { phase: "pending" };
  if (feedRefreshMode === "oss") {
    try {
      const tag = await resolveOssLatestTag(fetchForUpdateSource);
      if (tag === null) {
        feedState = { phase: "unavailable" };
        log(
          "PENGUIN_UPDATE_SOURCE=oss but the OSS mirror latest.json is unavailable or invalid; updates are disabled for this check.",
        );
        return;
      }
      setGenericFeed(ossFeedUrl(tag), null);
      log(`selected OSS update feed (${tag})`);
    } catch {
      feedState = { phase: "unavailable" };
      log("OSS update source selection failed; updates are disabled for this check.");
    }
    return;
  }

  if (feedRefreshMode === "worker") {
    // 默认通道：CEOBuddy 更新服务（Cloudflare Pages 主域 + 自定义域兜底，见 update-source.ts）；
    // 两个域都不可达时才回落到下面的 GitHub/OSS 测速选择。
    try {
      const decision = await selectWorkerFeeds({
        fetchFn: fetchForUpdateSource,
        env: process.env,
        log,
      });
      if (decision.kind === "pinned") {
        setGenericFeed(decision.primaryUrl, decision.fallbackUrl);
        log(`selected ${feedLabel(decision.primaryUrl)} update feed`);
        return;
      }
      log(
        `CEOBuddy update service unavailable (${decision.reason}); falling back to download-source test.`,
      );
    } catch (err) {
      log(
        `CEOBuddy update service selection failed: ${(err as Error).message}; falling back to download-source test.`,
      );
    }
  }

  try {
    const decision = await selectAutoUpdateFeed({
      fetchFn: fetchForUpdateSource,
      platform: process.platform,
      arch: process.arch,
      log,
    });
    if (decision.kind === "pinned") {
      setGenericFeed(decision.primaryUrl, decision.fallbackUrl);
      log(`selected ${feedLabel(decision.primaryUrl)} update feed`);
    } else {
      setGitHubFeed();
      log("selected GitHub update feed");
    }
  } catch (err) {
    setGitHubFeed();
    log(`update source selection failed: ${(err as Error).message}; keeping GitHub update feed.`);
  }
}

function scheduleChecks(): void {
  setTimeout(() => void check("auto"), FIRST_CHECK_DELAY_MS).unref();
  setInterval(() => void check("auto"), CHECK_INTERVAL_MS).unref();
}

/**
 * The automatic schedule waits for the main window: the update feed is chosen over the network
 * (the OSS mirror, GitHub), and nothing of that may run while the app is launching. An app
 * started straight into the tray shows no window, so the schedule starts anyway once this
 * long has passed since the updater was wired. Whichever comes first starts it, once. A
 * "Check for Updates…" the person asks for runs whenever it is asked.
 */
const START_WITHOUT_WINDOW_MS = 10 * 60 * 1000;

let scheduleReleased = false;
/**
 * Everything waiting for the window — the automatic schedule, and a launch's one prompt for a
 * build an earlier session left waiting. A single slot would let the later registration drop the
 * earlier one, so the launch would never be asked.
 */
const startAfterRelease: Array<() => void> = [];
let releaseFallback: ReturnType<typeof setTimeout> | null = null;

function whenWindowShown(start: () => void): void {
  if (scheduleReleased) start();
  else startAfterRelease.push(start);
}

/** Lets the automatic schedule start: the window was shown, or the wait for it ran out. Only the first call counts. */
function releaseSchedule(): void {
  if (scheduleReleased) return;
  scheduleReleased = true;
  if (releaseFallback !== null) clearTimeout(releaseFallback);
  releaseFallback = null;
  const waiting = startAfterRelease.splice(0);
  for (const start of waiting) start();
}

/** The main window is on screen: the automatic update schedule may start. */
export function noteMainWindowShown(): void {
  releaseSchedule();
}

// --- status relay (the update button's data source) ---------------------------

let status: DesktopUpdateStatus = initialUpdateStatus(app.getVersion());
let statusSeq = 0;
const statusListeners = new Set<(status: DesktopUpdateStatus) => void>();

/** Folds one event into the snapshot, stamps the seq and pushes it to every subscriber. */
function emitStatus(ev: UpdaterEvent): void {
  status = { ...nextUpdateStatus(status, ev), seq: ++statusSeq };
  for (const listener of statusListeners) listener(status);
}

/**
 * Re-pushes the current snapshot with a fresh seq — the NACK for a relayed check that
 * changes nothing (already downloading, or a build already waiting): the row's armed
 * check settles on what is, instead of waiting out its timeout.
 */
function reannounceStatus(): void {
  status = { ...status, seq: ++statusSeq };
  for (const listener of statusListeners) listener(status);
}

/**
 * Records a failure and, when the native path asked for the step that failed, tells the
 * user in a dialog: a menu-driven check, or a download started from the offer dialog.
 * Web-driven steps report through the status the modal reads.
 */
function reportUpdaterError(err: Error, step: "check" | "download" | "install"): void {
  if (step === "install") {
    downloadedVersion = null;
    // The windows are closed and the servers stopped for a swap that is not coming.
    if (installPrepared) {
      installPrepared = false;
      installGate?.restore();
    }
  }
  emitStatus({
    kind: step === "install" ? "download-invalidated" : "error",
    message: err.message,
  });
  const native =
    step === "check" ? manualCheckInFlight : step === "install" ? nativeInstall : nativeDownload;
  nativeInstall = false;
  if (!native) return;
  manualCheckInFlight = false;
  nativeDownload = false;
  void dialog.showMessageBox({
    type: "error",
    message:
      step === "check"
        ? "Could not check for updates."
        : step === "install"
          ? "Could not verify the update."
          : "Could not download the update.",
    detail: err.message,
    buttons: ["OK"],
    defaultId: 0,
    cancelId: 0,
  });
}

/**
 * What has to happen before the files are replaced, and how to come back when they are not
 * (main.ts): the update's "stop everything" step (update-drain.ts), which every install path
 * goes through — the page's restart, the native dialog's — so that no process of this
 * installation is left running for ShipIt or NSIS to trip over (#2126).
 */
export interface InstallGate {
  /** Closes the windows and stops every process of the installation; false = the install is off (the gate told the user why). */
  prepare(): Promise<boolean>;
  /** prepare succeeded but the swap did not happen: reopen the window and reconnect. */
  restore(): void;
}

let installGate: InstallGate | null = null;
/** prepare has run and the swap is pending, so a failure from here has to call restore. */
let installPrepared = false;
let installInFlight = false;

export function setInstallGate(gate: InstallGate): void {
  installGate = gate;
}

/**
 * The one way into quitAndInstall: the gate first, and only then the swap. `silent` serves the
 * automatic installs (quit-time and the launch prompt): no installer wizard, restart when done.
 */
async function installDownloaded(silent = false): Promise<void> {
  if (installInFlight) return;
  installInFlight = true;
  try {
    if (installGate !== null && !(await installGate.prepare())) {
      nativeInstall = false;
      // The page's armed restart settles on what is, rather than waiting out its timeout.
      reannounceStatus();
      return;
    }
    installPrepared = installGate !== null;
    autoUpdater.quitAndInstall(silent, silent);
  } catch (err) {
    log(`install could not start: ${String(err)}`);
    if (installPrepared) {
      installPrepared = false;
      installGate?.restore();
    }
    reannounceStatus();
  } finally {
    installInFlight = false;
  }
}

/**
 * The quit path's own install ("本次关闭时自动更新"): whatever version is ready — downloaded
 * in this session or left pending by an earlier one — goes out silently and the app restarts.
 * Only ever arranges the one install; quitAndInstall starts the quit sequence all over again.
 */
export function installDownloadedOnQuit(): boolean {
  if (installInFlight || quitInstallRequested) return false;
  if (downloadedVersion === null && pendingInstallVersion === null) return false;
  quitInstallRequested = true;
  void installDownloaded(true);
  return true;
}

/** Current snapshot, for the initial push after a server (re)start. */
export function getUpdaterStatus(): DesktopUpdateStatus {
  return status;
}

/** Subscribes to every status fold; returns the unsubscribe (main.ts drops it when the server child exits). */
export function onUpdaterStatus(listener: (status: DesktopUpdateStatus) => void): () => void {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

/**
 * Server-relayed command from the page's update modal. `check` is a manual check whose
 * outcomes render in the modal (no dialogs); a check that cannot run answers with a
 * status push instead of silence, so the modal always settles. `download` fetches the
 * release on offer — the page confirmed it before sending. `install` restarts into a
 * downloaded build — the page confirmed the interruption before sending it, and it only
 * offers the step in the `downloaded` state, so a stale frame is dropped here.
 */
export function handleUpdaterCommand(action: DesktopUpdaterCommandMessage["action"]): void {
  if (action === "download") {
    void startDownload("web");
    return;
  }
  if (action === "check") {
    const support = updateSupport({
      isPackaged: app.isPackaged,
      profile,
      platform: process.platform,
      env: process.env,
    });
    if (!support.supported) {
      emitStatus({ kind: "unsupported", reason: support.reason });
      return;
    }
    if (
      downloadedVersion !== null ||
      status.state === "downloading" ||
      status.state === "available" ||
      status.state === "checking"
    ) {
      reannounceStatus();
      return;
    }
    if (feedState.phase === "pending") {
      reannounceStatus();
      return;
    }
    void check("web");
    return;
  }
  if (downloadedVersion === null && pendingInstallVersion === null) {
    log("install requested with nothing downloaded (stale row); ignoring");
    return;
  }
  // Same path as the dialog's "Restart now": the install gate stops every process of this
  // installation first, then quitAndInstall runs the normal quit sequence.
  nativeInstall = false;
  void installDownloaded();
}

/** Whether the "Check for Updates…" menu item should be enabled at all. */
export function updatesAvailableInThisForm(): boolean {
  return updateSupport({
    isPackaged: app.isPackaged,
    profile,
    platform: process.platform,
    env: process.env,
  }).supported;
}

/**
 * Wires the updater, and starts the automatic schedule once the main window is shown
 * ({@link noteMainWindowShown}) — or, with no window shown, once the wait for one runs out.
 * Safe to call in any form: an unsupported one (dev run, deb install) only logs why it is
 * standing down.
 */
export function initUpdater(getWindow: () => BrowserWindow | null): void {
  const support = updateSupport({
    isPackaged: app.isPackaged,
    profile,
    platform: process.platform,
    env: process.env,
  });
  if (!support.supported) {
    log(`disabled (${support.reason})`);
    emitStatus({ kind: "unsupported", reason: support.reason });
    return;
  }
  if (!scheduleReleased && releaseFallback === null) {
    releaseFallback = setTimeout(releaseSchedule, START_WITHOUT_WINDOW_MS);
    releaseFallback.unref();
  }

  // Explicit download, explicit install: the user decides both when to fetch and when to
  // restart. Owning the download call here (rather than autoDownload) is also what lets a
  // failed package download retry the same tag on the fallback feed.
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.logger = null;

  autoUpdater.on("checking-for-update", () => {
    log("checking");
    emitStatus({ kind: "checking" });
  });
  autoUpdater.on("update-not-available", (info: { version: string }) => {
    log(`up to date (${info.version})`);
    emitStatus({ kind: "not-available" });
    if (manualCheckInFlight) {
      manualCheckInFlight = false;
      void dialog.showMessageBox({
        type: "info",
        message: "CEOBuddy is up to date.",
        detail: `Version ${app.getVersion()} is the latest release.`,
        buttons: ["OK"],
      });
    }
  });
  autoUpdater.on("update-available", (info: { version: string }) => {
    log(`update available: ${info.version} (offered)`);
    emitStatus({ kind: "available", version: info.version });
    if (manualCheckInFlight) {
      manualCheckInFlight = false;
      void promptDownload(info.version, getWindow());
      return;
    }
    // The automatic check (launch/timer) downloads by itself; when it is installed is the
    // user's call, made by quitting ("本次关闭时") or at the launch prompt ("下次启动时").
    if (checkOrigin === "auto") {
      if (pendingInstallVersion === info.version) {
        emitStatus({ kind: "downloaded", version: info.version });
      } else {
        void startDownload("auto");
      }
    }
  });
  autoUpdater.on("download-progress", (p: { percent: number }) => {
    log(`downloading ${Math.round(p.percent)}%`);
    emitStatus({ kind: "progress", percent: Math.round(p.percent) });
  });
  autoUpdater.on("update-downloaded", (info: { version: string }) => {
    downloadedVersion = info.version;
    rememberPendingInstall(info.version);
    log(`downloaded: ${info.version}`);
    emitStatus({ kind: "downloaded", version: info.version });
    // Only the native path prompts: a download the page started ends in the modal's own
    // "restart to update" step, and a second prompt on top of it would be one too many.
    if (nativeDownload) {
      nativeDownload = false;
      void promptRestart(info.version, getWindow());
    }
  });
  autoUpdater.on("error", (err: Error) => {
    log(`error: ${err.message}`);
    if (err instanceof WindowsUpdateVerificationError) {
      reportUpdaterError(err, "install");
      return;
    }
    if (downloadInFlight) {
      return;
    }
    if (switchToFallbackFeed("feed unavailable")) {
      void autoUpdater.checkForUpdates().catch((retryErr: Error) => {
        log(`check failed: ${retryErr.message}`);
      });
      return;
    }
    reportUpdaterError(err, "check");
  });

  // A version an earlier session downloaded but never installed: stand it ready now, and ask
  // once when the window is up. The quit or that prompt carries it out.
  const pending = readPendingInstall();
  if (pending !== null) {
    if (pending === app.getVersion()) {
      clearPendingInstall();
    } else {
      pendingInstallVersion = pending;
      log(`update ${pending} was downloaded by an earlier session; standing ready`);
      emitStatus({ kind: "downloaded", version: pending });
      whenWindowShown(() => promptPendingInstallOnce(pending));
    }
  }

  const override = feedUrlOverride(process.env);
  if (override) {
    feedRefreshMode = "static";
    setGenericFeed(override, null);
    log(`feed override: ${override}`);
    whenWindowShown(scheduleChecks);
    return;
  }

  const config = updateSourceConfig(process.env);
  if (config.invalidSource) {
    log("PENGUIN_UPDATE_SOURCE has an unsupported value; treated as auto.");
  }
  if (config.invalidProbe) {
    log("PENGUIN_UPDATE_SPEED_PROBE has an unsupported value; treated as 1.");
  }

  if (config.source === "github") {
    feedRefreshMode = "github";
    setGitHubFeed();
    log("selected GitHub update feed");
    whenWindowShown(scheduleChecks);
    return;
  }

  if (config.source === "oss") {
    feedRefreshMode = "oss";
    whenWindowShown(() => void refreshUpdateFeed().finally(scheduleChecks));
    return;
  }

  if (!config.probe) {
    feedRefreshMode = "github";
    setGitHubFeed();
    log("selected GitHub update feed");
    whenWindowShown(scheduleChecks);
    return;
  }

  // 默认走 CEOBuddy 更新服务双域（worker），不可达才由 refreshUpdateFeedOnce 回落到 GitHub/OSS 测速。
  feedRefreshMode = "worker";
  whenWindowShown(() => void refreshUpdateFeed().finally(scheduleChecks));
}

async function check(origin: CheckOrigin): Promise<void> {
  // Who asked decides what an offer does: only the automatic check downloads by itself.
  checkOrigin = origin;
  // A waiting build ends the checking: a re-check that finds a newer release would
  // start fetching it and invalidate the downloaded package on disk while the UI still
  // points its install action at it. The user installs what they were offered; the next
  // launch checks again. A running download likewise finishes undisturbed, and a standing
  // offer stays what it is — the user takes it or leaves it; the next launch checks again.
  if (
    downloadedVersion !== null ||
    status.state === "downloading" ||
    status.state === "available"
  ) {
    return;
  }
  await refreshUpdateFeed();
  if (feedState.phase !== "ready") {
    const message =
      feedState.phase === "pending"
        ? "Update source selection is still in progress."
        : "The configured update source is unavailable.";
    log(
      `check skipped (${feedState.phase === "pending" ? "update source selection pending" : "update source unavailable"})`,
    );
    emitStatus({ kind: "error", message });
    return;
  }
  // Each fresh cycle gets its one-shot switch back (the retry path bypasses check()).
  feedState = { phase: "ready", fallbackUrl: otherGenericUrl };
  try {
    await autoUpdater.checkForUpdates();
  } catch (err) {
    // The error event already reported it; this catch only keeps the rejection from
    // reaching the process-level handler.
    log(`check failed: ${(err as Error).message}`);
  }
  // 热更与整包相互独立：整包检查完顺带做一次静默热更检查，失败不影响更新状态机。
  maybeCheckHotUpdate();
}

/**
 * The user's "download" — from the page's modal (`web`) or the native offer dialog
 * (`native`): fetches the release on offer. Anything else on offer is answered with a
 * status push (a build already waiting or downloading, or nothing offered at all — a
 * stale frame), so the asking side settles instead of waiting.
 */
async function startDownload(origin: "native" | "web" | "auto"): Promise<void> {
  if (downloadedVersion !== null || downloadInFlight) {
    reannounceStatus();
    return;
  }
  if (status.state !== "available" || status.version === undefined) {
    log("download requested with nothing offered (stale frame); ignoring");
    reannounceStatus();
    return;
  }
  nativeDownload = origin === "native";
  emitStatus({ kind: "download-started", version: status.version });
  await downloadUpdateWithFallback();
}

/**
 * One download of the offered release, retried once on the other pinned feed when the
 * package fetch fails there: the retry re-checks on the fallback feed (whose `checking`
 * and same-version `available` the status fold suppresses under the running download)
 * and downloads again if it offers the release.
 */
async function downloadUpdateWithFallback(): Promise<void> {
  if (downloadedVersion !== null || downloadInFlight) return;
  downloadInFlight = true;
  try {
    await autoUpdater.downloadUpdate();
  } catch (err) {
    const error = err as Error;
    if (downloadedVersion !== null) return;
    if (switchToFallbackFeed("download failed")) {
      try {
        const retryResult = await autoUpdater.checkForUpdates();
        if (retryResult !== null && retryResult.isUpdateAvailable) {
          await autoUpdater.downloadUpdate();
          return;
        }
        const message = "The fallback update source did not offer a downloadable update.";
        log(message);
        emitStatus({ kind: "error", message });
        nativeDownload = false;
      } catch (retryErr) {
        reportUpdaterError(retryErr as Error, "download");
      }
      return;
    }
    reportUpdaterError(error, "download");
  } finally {
    downloadInFlight = false;
  }
}

/** Menu action: same check, but every outcome is reported. */
export async function checkForUpdatesManually(): Promise<void> {
  if (!updatesAvailableInThisForm()) {
    const support = updateSupport({
      isPackaged: app.isPackaged,
      profile,
      platform: process.platform,
      env: process.env,
    });
    // `linux-not-appimage` covers every Linux form that is not an AppImage — a deb install,
    // but also an unpacked tree — so the wording names the rule rather than assuming dpkg.
    const detail =
      support.supported || support.reason === "dev"
        ? "This build does not update itself."
        : "Only the AppImage build updates itself on Linux. Update a package install with your package manager, or download the latest release manually.";
    await dialog.showMessageBox({
      type: "info",
      message: "Updates are unavailable.",
      detail,
    });
    return;
  }
  const readyVersion = downloadedVersion ?? pendingInstallVersion;
  if (readyVersion !== null) {
    await promptRestart(readyVersion, null);
    return;
  }
  if (feedState.phase === "pending") {
    await dialog.showMessageBox({
      type: "info",
      message: "Updates are unavailable.",
      detail: "Update source selection is still in progress; try again in a moment.",
      buttons: ["OK"],
    });
    return;
  }
  if (status.state === "downloading") {
    // check() would decline anyway; a manual action still answers (the silence rule).
    await dialog.showMessageBox({
      type: "info",
      message: "An update is downloading.",
      detail: "You will be asked to restart when it is ready.",
    });
    return;
  }
  if (status.state === "available" && status.version !== undefined) {
    // The offer stands (check() leaves it alone); a manual check re-presents it.
    await promptDownload(status.version, null);
    return;
  }
  manualCheckInFlight = true;
  await check("manual");
  if (manualCheckInFlight && feedState.phase === "unavailable") {
    manualCheckInFlight = false;
    await dialog.showMessageBox({
      type: "error",
      message: "Could not check for updates.",
      detail: "The configured update source is unavailable. See the updater log for details.",
      buttons: ["OK"],
    });
  }
}

/**
 * "A release is available" prompt for the native path. Downloading is the user's call
 * here exactly as it is in the Web App's modal; a "Later" leaves the offer standing.
 */
async function promptDownload(version: string, parent: BrowserWindow | null): Promise<void> {
  const options = {
    type: "info" as const,
    message: `Version ${version} is available.`,
    detail:
      "Download it now? CEOBuddy keeps running while it downloads, and you will be asked to restart when it is ready.",
    buttons: ["Download", "Later"],
    defaultId: 0,
    cancelId: 1,
  };
  const result = parent
    ? await dialog.showMessageBox(parent, options)
    : await dialog.showMessageBox(options);
  if (result.response !== 0) return;
  await startDownload("native");
}

/**
 * The one prompt a launch makes for a download an earlier session left waiting (「下次启动时提
 * 示一次，可稍后」）：restart now, or leave it ready for the quit-time install. Silent.
 */
function promptPendingInstallOnce(version: string): void {
  if (pendingPromptShown) return;
  pendingPromptShown = true;
  void (async () => {
    const result = await dialog.showMessageBox({
      type: "info",
      message: `Version ${version} is ready to install.`,
      detail: "CEOBuddy can restart now to finish updating, or install it the next time you quit.",
      buttons: ["Restart now", "Later"],
      defaultId: 0,
      cancelId: 1,
    });
    if (result.response !== 0) return;
    void installDownloaded(true);
  })();
}

/** "Ready to install" prompt; restarting is the only path that swaps the app. */
async function promptRestart(version: string, parent: BrowserWindow | null): Promise<void> {
  const options = {
    type: "info" as const,
    message: `Version ${version} is ready to install.`,
    detail: "CEOBuddy will restart to finish updating. Running tasks will be interrupted.",
    buttons: ["Restart now", "Later"],
    defaultId: 0,
    cancelId: 1,
  };
  const result = parent
    ? await dialog.showMessageBox(parent, options)
    : await dialog.showMessageBox(options);
  if (result.response !== 0) return;
  // The install gate stops every process of this installation first (installDownloaded).
  nativeInstall = true;
  void installDownloaded();
}
