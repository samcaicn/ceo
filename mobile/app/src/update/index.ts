/**
 * Platform adapter for the hot-update core (`./updater`). The manifest URL is opt-in via
 * `VITE_UPDATE_MANIFEST`; until operations publishes one the app performs zero requests,
 * so wiring this into launch changes nothing for today's users.
 *
 * User-data keys (token / phone / org / fingerprint / demo) are outside the update state —
 * weauto's SKIP_FILES rule, enforced structurally: a rollback rewrites only `STATE_KEY`.
 */
import {
  checkForUpdate,
  EMPTY_UPDATE_STATE,
  restoreUpdate,
  type UpdateOutcome,
  type UpdateState,
} from "./updater";

const MANIFEST_URL = (import.meta.env.VITE_UPDATE_MANIFEST ?? "").trim();
const STATE_KEY = "ceobuddy.update.state";

export function loadUpdateState(): UpdateState {
  const raw = uni.getStorageSync(STATE_KEY) as Partial<UpdateState> | "" | null;
  if (!raw || typeof raw !== "object") return { ...EMPTY_UPDATE_STATE };
  return {
    applied: raw.applied ?? null,
    backup: raw.backup ?? null,
    rejected: raw.rejected ?? null,
  };
}

function persist(state: UpdateState): void {
  uni.setStorageSync(STATE_KEY, state);
}

/** Returns null when no manifest is configured — the common, request-free path. */
export function runUpdateCheck(currentVersion: string): Promise<UpdateOutcome | null> {
  if (!MANIFEST_URL) return Promise.resolve(null);
  return checkForUpdate({
    manifestUrl: MANIFEST_URL,
    currentVersion,
    state: loadUpdateState(),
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
