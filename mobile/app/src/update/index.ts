/**
 * Platform adapter for the hot-update core (`./updater`) plus feed resolution.
 *
 * Manifest URL precedence:
 *   1. `VITE_UPDATE_MANIFEST` when non-empty — staging host or an emergency switch;
 *   2. `<UPDATE_FEED>/<currentVersion>/version.json` — production feed, matched to the running
 *      version, so no per-release configuration is needed;
 *   3. `""` when neither applies — checks disabled (tests / offline demos).
 *
 * A future version whose manifest is not published yet simply reports `failed`, silently;
 * the device keeps running its bundled payload either way.
 *
 * User-data keys (token / phone / org / fingerprint / demo) are outside the update state —
 * weauto's SKIP_FILES rule, enforced structurally: a rollback rewrites only `STATE_KEY`.
 */
import { UPDATE_FEED } from "./feed";
import {
  checkForUpdate,
  EMPTY_UPDATE_STATE,
  restoreUpdate,
  type UpdateOutcome,
  type UpdateState,
} from "./updater";

const ENV_MANIFEST = (import.meta.env.VITE_UPDATE_MANIFEST ?? "").trim();
const STATE_KEY = "ceobuddy.update.state";

/** The manifest this build should consult; empty string means “checks disabled”. */
export function manifestUrl(currentVersion: string): string {
  if (ENV_MANIFEST) return ENV_MANIFEST;
  const feed = UPDATE_FEED.replace(/\/$/, "");
  return feed && currentVersion ? `${feed}/${currentVersion}/version.json` : "";
}

function isPayload(value: unknown): value is UpdateState["applied"] {
  if (!value || typeof value !== "object") return false;
  const payload = value as { version?: unknown; assets?: unknown };
  return (
    typeof payload.version === "string" &&
    typeof payload.assets === "object" &&
    payload.assets !== null
  );
}

export function loadUpdateState(): UpdateState {
  const raw = uni.getStorageSync(STATE_KEY) as Partial<UpdateState> | "" | null;
  if (!raw || typeof raw !== "object") return { ...EMPTY_UPDATE_STATE };
  return {
    applied: isPayload(raw.applied) ? raw.applied : null,
    backup: isPayload(raw.backup) ? raw.backup : null,
    rejected: typeof raw.rejected === "string" ? raw.rejected : null,
  };
}

function persist(state: UpdateState): void {
  uni.setStorageSync(STATE_KEY, state);
}

/** Returns null when checks are disabled (no feed and no env override). */
export function runUpdateCheck(runningVersion: string): Promise<UpdateOutcome | null> {
  const stored = loadUpdateState();
  // 热更一旦落地，运行版本可能仍是旧 bundle 的 __APP_VERSION__（资源热更不换 JS 壳里的
  // 版本号）。若继续按旧版本去比，每次启动/每次点「检查更新」都会把同一份更新再下一遍、
  // 再提示一次「重启后生效」。以本地 applied 版本为准：清单地址与比较基准都用它。
  const effectiveVersion = stored.applied?.version ?? runningVersion;
  const url = manifestUrl(effectiveVersion);
  if (!url) return Promise.resolve(null);
  // First successful update must still leave a rollback point. Seed the running app
  // version as the baseline payload when storage has never recorded an applied state.
  const state: UpdateState = stored.applied
    ? stored
    : { ...stored, applied: { version: runningVersion, assets: {} } };
  return checkForUpdate({
    manifestUrl: url,
    currentVersion: effectiveVersion,
    state,
    saveState: persist,
  });
}

/** Rolls back to the previous good payload; a no-op outcome when there is nothing to restore. */
export function runUpdateRollback(): UpdateOutcome {
  return restoreUpdate(loadUpdateState(), persist);
}

/**
 * Base64 of the locally applied payload for `url`, or null when it is not cached — callers
 * prepend their own `data:<mime>;base64,` prefix. This is how newly listed artwork reaches
 * the UI without an app release.
 */
export function cachedAsset(url: string): string | null {
  return loadUpdateState().applied?.assets[url] ?? null;
}
