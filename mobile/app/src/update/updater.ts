/**
 * Resource hot-update (design document §5.4), ported from `weauto/updater.py` — same
 * mechanics, narrower surface (static assets only, native changes still go through review):
 *
 *   version manifest → download (with progress) → sha256 verify → BACK UP current payload →
 *   apply → verify → rollback on failure → user data never touched (weauto's SKIP_FILES rule).
 *
 * weauto backs the whole program directory up to `backup/` and restores it with SKIP_FILES
 * honoured. The mobile equivalent is smaller but identical in shape: `applied` is what runs,
 * `backup` is the previous good payload, and a restore swaps them back. User keys (token,
 * phone, org, fingerprint, demo) live outside the update state, so a rollback cannot touch
 * them — that is the SKIP_FILES contract, enforced structurally instead of by a path list.
 *
 * Storage/network are injected so the core runs under H5 (Web Crypto), the mini-program
 * (digest provided by a platform adapter) and plain Node in tests.
 */

export interface UpdateAsset {
  url: string;
  /** Lowercase hex SHA-256 of the exact bytes served at `url`. */
  sha256: string;
}

export interface UpdateManifest {
  version: string;
  /** Lowest app version allowed to consume this payload; older apps skip it. */
  minVersion?: string;
  /** Retry even when this version was previously rejected on this device. */
  force?: boolean;
  changelog?: string;
  assets: UpdateAsset[];
}

/** A payload that has been fully downloaded and verified. */
export interface UpdatePayload {
  version: string;
  /** asset URL → base64 bytes (the exact bytes whose sha256 the manifest pinned). */
  assets: Record<string, string>;
}

/** What the device has already accepted; persisted locally, never synced. */
export interface UpdateState {
  /** Currently running payload. */
  applied: UpdatePayload | null;
  /** Previous good payload — `restoreUpdate` rolls back to it. */
  backup: UpdatePayload | null;
  /** Version whose bytes failed verification; not retried unless forced. */
  rejected: string | null;
}

export type UpdateStatus = "updated" | "current" | "rejected" | "failed" | "rolled-back";

export interface UpdateOutcome {
  status: UpdateStatus;
  /** Version the device is aiming at (the manifest's version once it parsed). */
  version: string;
  /** Reason for non-success outcomes; logs and tests only, never shown to users. */
  detail?: string;
}

export const EMPTY_UPDATE_STATE: UpdateState = { applied: null, backup: null, rejected: null };

/**
 * Fail-closed transport policy: update manifests and assets must travel over HTTPS.
 * Plain HTTP is accepted only for loopback development servers so the real-HTTP test
 * harness (and a local staging CDN) keeps working without weakening production.
 */
export function isAllowedUpdateUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:") return true;
    if (parsed.protocol !== "http:") return false;
    return (
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "::1"
    );
  } catch {
    return false;
  }
}

/**
 * Defensive bounds for a resource hot-update. Individual videos/artwork can be large,
 * but the updater buffers every asset in memory before applying it, so unbounded
 * downloads are an OOM vector on low-end phones.
 */
export const DEFAULT_MAX_ASSET_BYTES = 64 * 1024 * 1024;
export const DEFAULT_MAX_TOTAL_BYTES = 160 * 1024 * 1024;

class AssetTooLargeError extends Error {}

/** Numeric dotted-version comparison ("1.2.0" vs "1.10.0"); build numbers and semver both fit. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string): number[] =>
    String(v)
      .split(".")
      .map((p) => Number.parseInt(p, 10) || 0);
  const pa = parts(a);
  const pb = parts(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

export function toHex(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return [...view].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Base64 without relying on `btoa`/`Buffer`, which exist on some platforms only. */
export function toBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = bytes[i + 1];
    const b2 = bytes[i + 2];
    out += BASE64_ALPHABET[b0 >> 2];
    out += BASE64_ALPHABET[((b0 & 0x03) << 4) | ((b1 ?? 0) >> 4)];
    out += b1 === undefined ? "=" : BASE64_ALPHABET[((b1 & 0x0f) << 2) | ((b2 ?? 0) >> 6)];
    out += b2 === undefined ? "=" : BASE64_ALPHABET[b2 & 0x3f];
  }
  return out;
}

export function fromBase64(text: string): Uint8Array {
  const clean = text.replace(/=+$/, "");
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const ch of clean) {
    const idx = BASE64_ALPHABET.indexOf(ch);
    if (idx < 0) continue;
    buffer = (buffer << 6) | idx;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 0xff);
    }
  }
  return new Uint8Array(out);
}

/** Default digest: Web Crypto (H5). The mini-program adapter injects its own. */
async function defaultDigest(bytes: ArrayBuffer): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("webcrypto-unavailable");
  return toHex(await subtle.digest("SHA-256", bytes));
}

const HEX64 = /^[0-9a-f]{64}$/;

/** Returns a reason string, or null when the manifest is structurally usable. */
function validateManifest(manifest: UpdateManifest): string | null {
  if (!manifest || typeof manifest.version !== "string" || !manifest.version.trim())
    return "missing-version";
  if (!Array.isArray(manifest.assets)) return "missing-assets";
  for (const asset of manifest.assets) {
    if (!asset || typeof asset.url !== "string" || !asset.url) return "bad-asset-url";
    if (!isAllowedUpdateUrl(asset.url)) return "unsafe-asset-url";
    if (typeof asset.sha256 !== "string" || !HEX64.test(asset.sha256.toLowerCase()))
      return "bad-sha256";
  }
  return null;
}

/**
 * Streams a response body into an ArrayBuffer so large artwork still reports progress
 * (weauto does the same for its 80MB+ downloads). Falls back to `arrayBuffer()` where the
 * platform has no readable body.
 */
async function readBody(
  res: Response,
  maxBytes: number,
  onProgress?: ProgressFn,
): Promise<ArrayBuffer> {
  const total = Number(res.headers.get("content-length") ?? 0);
  if (total > maxBytes) throw new AssetTooLargeError();
  if (!res.body || typeof res.body.getReader !== "function") {
    const bytes = await res.arrayBuffer();
    if (bytes.byteLength > maxBytes) throw new AssetTooLargeError();
    onProgress?.(bytes.byteLength, total);
    return bytes;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      loaded += value.byteLength;
      if (loaded > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new AssetTooLargeError();
      }
      chunks.push(value);
      onProgress?.(loaded, total);
    }
  }
  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged.buffer;
}

type ProgressFn = (loaded: number, total: number) => void;

export interface CheckOptions {
  manifestUrl: string;
  currentVersion: string;
  /** Previously applied state; defaults to empty. */
  state?: UpdateState | null;
  fetchImpl?: typeof fetch;
  digest?: (bytes: ArrayBuffer) => Promise<string>;
  /** Persists the applied/backup/rejected state. Skipped on failure paths that change nothing. */
  saveState?: (state: UpdateState) => void;
  /** Download progress for the asset phase, in bytes. */
  onProgress?: ProgressFn;
  /** Per-asset ceiling; defaults to DEFAULT_MAX_ASSET_BYTES. */
  maxAssetBytes?: number;
  /** Whole-payload ceiling; defaults to DEFAULT_MAX_TOTAL_BYTES. */
  maxTotalBytes?: number;
}

export async function checkForUpdate(options: CheckOptions): Promise<UpdateOutcome> {
  const { manifestUrl, currentVersion } = options;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const digest = options.digest ?? defaultDigest;
  const state = options.state ?? EMPTY_UPDATE_STATE;
  const maxAssetBytes = options.maxAssetBytes ?? DEFAULT_MAX_ASSET_BYTES;
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;

  if (!isAllowedUpdateUrl(manifestUrl)) {
    return { status: "failed", version: currentVersion, detail: "unsafe-manifest-url" };
  }

  let manifestBytes: ArrayBuffer;
  let manifest: UpdateManifest;
  try {
    const res = await fetchImpl(manifestUrl, { cache: "no-store" });
    if (!res.ok)
      return { status: "failed", version: currentVersion, detail: `manifest-${res.status}` };
    manifestBytes = await res.arrayBuffer();
    manifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as UpdateManifest;
  } catch {
    return { status: "failed", version: currentVersion, detail: "manifest-unreachable" };
  }

  const invalid = validateManifest(manifest);
  if (invalid) return { status: "failed", version: currentVersion, detail: invalid };

  if (compareVersions(manifest.version, currentVersion) <= 0) {
    return { status: "current", version: manifest.version };
  }
  if (manifest.minVersion && compareVersions(currentVersion, manifest.minVersion) < 0) {
    return { status: "current", version: manifest.version, detail: "below-min" };
  }
  if (!manifest.force && state.rejected === manifest.version) {
    return { status: "current", version: manifest.version, detail: "previously-rejected" };
  }

  const assets: Record<string, string> = {};
  let totalDownloaded = 0;
  for (const asset of manifest.assets) {
    let bytes: ArrayBuffer;
    try {
      const res = await fetchImpl(asset.url, { cache: "no-store" });
      if (!res.ok) {
        return {
          status: "failed",
          version: manifest.version,
          detail: `asset-${res.status}:${asset.url}`,
        };
      }
      const declared = Number(res.headers.get("content-length") ?? 0);
      if (declared > maxAssetBytes || totalDownloaded + declared > maxTotalBytes) {
        return {
          status: "failed",
          version: manifest.version,
          detail: `asset-too-large:${asset.url}`,
        };
      }
      bytes = await readBody(res, maxAssetBytes, options.onProgress);
    } catch (error) {
      if (error instanceof AssetTooLargeError) {
        return {
          status: "failed",
          version: manifest.version,
          detail: `asset-too-large:${asset.url}`,
        };
      }
      return {
        status: "failed",
        version: manifest.version,
        detail: `asset-unreachable:${asset.url}`,
      };
    }
    totalDownloaded += bytes.byteLength;
    if (totalDownloaded > maxTotalBytes) {
      return {
        status: "failed",
        version: manifest.version,
        detail: `payload-too-large:${asset.url}`,
      };
    }
    let actual: string;
    try {
      actual = (await digest(bytes)).toLowerCase();
    } catch {
      return { status: "failed", version: manifest.version, detail: "digest-unavailable" };
    }
    if (actual !== asset.sha256.toLowerCase()) {
      // Corrupt or tampered: pin the rejection so a bad payload is not retried forever.
      // `applied`/`backup` stay exactly as they were — the device keeps running the old payload.
      options.saveState?.({ ...state, rejected: manifest.version });
      return {
        status: "rejected",
        version: manifest.version,
        detail: `sha256-mismatch:${asset.url}`,
      };
    }
    assets[asset.url] = toBase64(new Uint8Array(bytes));
  }

  // Backup first, then apply: the previous good payload becomes the rollback point, exactly
  // like weauto's `backup_current_version()` before the overwrite.
  options.saveState?.({
    applied: { version: manifest.version, assets },
    backup: state.applied ?? null,
    rejected: null,
  });
  return { status: "updated", version: manifest.version };
}

/**
 * Rolls the device back to the previous good payload (`backup`). Restore touches only the
 * update state — user data keys are outside it, matching weauto's SKIP_FILES-on-restore rule.
 */
export function restoreUpdate(
  state: UpdateState,
  saveState?: (state: UpdateState) => void,
): UpdateOutcome {
  if (!state.backup) {
    return { status: "failed", version: state.applied?.version ?? "", detail: "no-backup" };
  }
  const restored = state.backup;
  saveState?.({ applied: restored, backup: null, rejected: state.rejected });
  return { status: "rolled-back", version: restored.version, detail: "restored-from-backup" };
}
