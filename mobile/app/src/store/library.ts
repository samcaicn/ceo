/**
 * Local-only library state: which capabilities the user starred, and which ones they opened
 * most recently. Both are device preferences, not cloud truth — a different machine starts
 * empty, and none of it is part of the hot-update state (user data keys stay outside it).
 *
 * Everything here is guest-safe: no token, no network.
 */

const FAVORITES_KEY = "ceobuddy.favorites";
const RECENT_KEY = "ceobuddy.recent";

export const RECENT_LIMIT = 8;

export interface RecentEntry {
  id: string;
  name: string;
  /** Epoch milliseconds of the last open; list is ordered newest first. */
  at: number;
}

/** Accepts whatever storage handed back and returns a de-duplicated list of non-empty ids. */
export function normalizeIdList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || !item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

/** Adds when absent, removes when present; newest favorite goes first. */
export function toggleId(ids: string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((item) => item !== id) : [id, ...ids];
}

/** Drops malformed entries and duplicate ids, keeping at most `limit` newest. */
export function normalizeRecent(raw: unknown, limit = RECENT_LIMIT): RecentEntry[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: RecentEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const { id, name, at } = item as Partial<RecentEntry>;
    if (typeof id !== "string" || !id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      name: typeof name === "string" ? name : "",
      at: typeof at === "number" ? at : 0,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** Moves an entry to the front (or inserts it) and trims to `limit`. */
export function touchRecent(
  list: RecentEntry[],
  entry: { id: string; name?: string },
  now = Date.now(),
  limit = RECENT_LIMIT,
): RecentEntry[] {
  if (!entry.id) return list;
  const rest = list.filter((item) => item.id !== entry.id);
  return [{ id: entry.id, name: entry.name ?? "", at: now }, ...rest].slice(0, limit);
}

function read(key: string): unknown {
  try {
    return uni.getStorageSync(key);
  } catch {
    // Storage can be unavailable (private mode, quota); preferences degrade to empty.
    return null;
  }
}

function write(key: string, value: unknown): void {
  try {
    uni.setStorageSync(key, value);
  } catch {
    // Same contract as the session bootstrap cache: never let preferences break navigation.
  }
}

export function loadFavorites(): string[] {
  return normalizeIdList(read(FAVORITES_KEY));
}

export function saveFavorites(ids: string[]): void {
  write(FAVORITES_KEY, ids);
}

export function loadRecent(): RecentEntry[] {
  return normalizeRecent(read(RECENT_KEY));
}

export function saveRecent(list: RecentEntry[]): void {
  write(RECENT_KEY, list);
}

export function clearRecent(): void {
  write(RECENT_KEY, []);
}
