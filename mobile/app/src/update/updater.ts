/**
 * Resource hot-update (design document §5.4): version manifest → download → sha256 verify →
 * apply, with rollback when anything fails. The scope is deliberately narrow — capability
 * artwork, card covers, copy and campaign config shipped as static assets. Native logic
 * changes still go through platform review, and the whole mechanism is invisible to the
 * user: every failure path leaves the previously applied state untouched.
 *
 * Storage is injected so the same core runs under H5 (Web Crypto), the mini-program (digest
 * provided by a platform adapter) and plain Node in tests.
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

/** What the device has already accepted; persisted locally, never synced. */
export interface UpdateState {
  applied: { version: string; assets: Record<string, string> } | null;
  rejected: string | null;
}

export type UpdateStatus = "updated" | "current" | "rejected" | "failed";

export interface UpdateOutcome {
  status: UpdateStatus;
  /** Version the device is aiming at (the manifest's version once it parsed). */
  version: string;
  /** Reason for non-success outcomes; logs and tests only, never shown to users. */
  detail?: string;
}

export const EMPTY_UPDATE_STATE: UpdateState = { applied: null, rejected: null };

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
    if (typeof asset.sha256 !== "string" || !HEX64.test(asset.sha256.toLowerCase()))
      return "bad-sha256";
  }
  return null;
}

export interface CheckOptions {
  manifestUrl: string;
  currentVersion: string;
  /** Previously applied state; defaults to empty. */
  state?: UpdateState | null;
  fetchImpl?: typeof fetch;
  digest?: (bytes: ArrayBuffer) => Promise<string>;
  /** Persists the applied/rejected state. Skipped on failure paths that change nothing. */
  saveState?: (state: UpdateState) => void;
}

export async function checkForUpdate(options: CheckOptions): Promise<UpdateOutcome> {
  const { manifestUrl, currentVersion } = options;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const digest = options.digest ?? defaultDigest;
  const state = options.state ?? EMPTY_UPDATE_STATE;

  let manifest: UpdateManifest;
  try {
    const res = await fetchImpl(manifestUrl, { cache: "no-store" });
    if (!res.ok)
      return { status: "failed", version: currentVersion, detail: `manifest-${res.status}` };
    manifest = (await res.json()) as UpdateManifest;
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
      bytes = await res.arrayBuffer();
    } catch {
      return {
        status: "failed",
        version: manifest.version,
        detail: `asset-unreachable:${asset.url}`,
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
      options.saveState?.({ ...state, rejected: manifest.version });
      return {
        status: "rejected",
        version: manifest.version,
        detail: `sha256-mismatch:${asset.url}`,
      };
    }
    assets[asset.url] = toBase64(new Uint8Array(bytes));
  }

  options.saveState?.({ applied: { version: manifest.version, assets }, rejected: null });
  return { status: "updated", version: manifest.version };
}
