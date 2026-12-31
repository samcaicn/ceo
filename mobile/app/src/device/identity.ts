import { sha256Hex } from "./sha256";

/**
 * Privacy-safe device identity for the ceoSaas mobile surface.
 *
 * Two different things live here, deliberately kept apart:
 *
 *  - `localId`: a randomly generated UUID owned by this install. It is NOT an IMEI, MAC,
 *    UDID, serial number or any other hardware identifier. The one exception is Android's
 *    OAID (the MSA anonymous device identifier), which is user-resettable and is folded into
 *    the fingerprint as a one-way hash rather than being sent raw.
 *
 *  - the cloud-facing fingerprint: SHA-256 of an app-salted signal. On Android a valid OAID
 *    is that signal, so a normal uninstall/reinstall still resolves to the same server device
 *    record. Where OAID is unavailable the locally persisted UUID becomes the signal; its
 *    durability then depends on the platform anchor below.
 *
 * Reinstall durability:
 *   - Android WebView shell: the UUID is mirrored to a MediaStore Downloads row through the
 *     `window.DeviceAnchor` interface implemented in `native/android/DeviceAnchor.java`
 *     (wired into the CI APK by `.github/workflows/mobile-ci.yml`). App-contributed public
 *     files survive an uninstall; the server then resolves the same fingerprint after restore.
 *   - Android uni-app base package: OAID is preferred, which survives reinstalls when the
 *     base package exposes `plus.device.getOAID`. Without OAID this package must expose the
 *     same secure-anchor protocol (MediaStore or a UTS plugin).
 *   - iOS: no cross-platform JS API reaches the Keychain, and this project has no iOS build
 *     pipeline yet. The `window.KeychainBridge` protocol below is reserved for a native
 *     adapter, but Apple treats Keychain survival across deletion as an implementation detail
 *     (DTS 281900022), so it cannot be promised; account binding remains the recovery path.
 *
 * No biometric data, no IDFA, no IDFV, no IMEI and no MAC address is collected.
 */

const LOCAL_ID_KEY = "ceobuddy.device.local-id";
const APP_SALT = "ceobuddy.device-fingerprint.v1";
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ZERO_OAID_RE = /^0{8}-0{4}-0{4}-0{4}-0{12}$/i;

export type DevicePlatform = "android" | "ios" | "harmony" | "devtools" | "unknown";

export interface DeviceIdentity {
  /** Random UUID generated on this device; safe to persist and safe to hash. */
  localId: string;
  /** Coarse platform label reported to the cloud. */
  platform: DevicePlatform;
  /** True when the value came back from a durable platform anchor after local storage loss. */
  restoredFromAnchor: boolean;
}

/** Durable, uninstall-surviving storage. Read may be synchronous or asynchronous. */
export interface SecureAnchor {
  read: () => string | null | Promise<string | null>;
  write: (id: string) => void | Promise<void>;
  /** Diagnostic label; never leaves the device. */
  label?: string;
}

export interface IdentityOptions {
  /** Test/adapter hook for Android OAID. Omitted in production, where it is read via plus. */
  oaid?: string | null;
  /** Force a platform label (tests, native adapters). */
  platform?: DevicePlatform;
}

let cached: DeviceIdentity | null = null;
let explicitAnchor: SecureAnchor | null = null;
let detectedAnchor: SecureAnchor | null = null;

function hasCryptoRandom(): boolean {
  return typeof globalThis.crypto !== "undefined" && !!globalThis.crypto.getRandomValues;
}

function randomUuid(): string {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj?.randomUUID) return cryptoObj.randomUUID();
  if (cryptoObj?.getRandomValues) {
    const bytes = new Uint8Array(16);
    cryptoObj.getRandomValues(bytes);
    bytes[6] = ((bytes[6]! & 0x0f) | 0x40) >>> 0;
    bytes[8] = ((bytes[8]! & 0x3f) | 0x80) >>> 0;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  // Last resort only: no CSPRNG available. Still a UUID-shaped value, never a hardware id.
  let out = "";
  for (let i = 0; i < 32; i += 1) out += Math.floor(Math.random() * 16).toString(16);
  return `${out.slice(0, 8)}-${out.slice(8, 12)}-4${out.slice(13, 16)}-${out.slice(16, 20)}-${out.slice(20)}`;
}

function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

function readStoredLocalId(): string | null {
  try {
    const raw = uni.getStorageSync(LOCAL_ID_KEY);
    if (typeof raw !== "string") return null;
    const value = raw.trim();
    return isUuid(value) ? value.toLowerCase() : null;
  } catch {
    return null;
  }
}

function writeStoredLocalId(id: string): void {
  try {
    uni.setStorageSync(LOCAL_ID_KEY, id);
  } catch {
    // Storage can be full/unavailable; the in-memory value keeps this launch consistent.
  }
}

interface BridgeLike {
  readDeviceAnchor?: () => string | null;
  writeDeviceAnchor?: (payload: string) => boolean | void;
}

function bridgeAnchor(bridge: BridgeLike | undefined, label: string): SecureAnchor | null {
  if (!bridge || typeof bridge.readDeviceAnchor !== "function" || typeof bridge.writeDeviceAnchor !== "function") {
    return null;
  }
  return {
    label,
    read: () => {
      try {
        const raw = bridge.readDeviceAnchor?.();
        if (!raw || raw === "null") return null;
        const parsed = JSON.parse(raw) as { device_id?: unknown };
        if (typeof parsed.device_id !== "string" || !isUuid(parsed.device_id)) return null;
        return parsed.device_id.toLowerCase();
      } catch {
        return null;
      }
    },
    write: (id) => {
      try {
        bridge.writeDeviceAnchor?.(JSON.stringify({ device_id: id }));
      } catch {
        // Best-effort durability; never block launch on an optional anchor.
      }
    },
  };
}

/**
 * Auto-detect the anchor exposed by a native shell. Both names use the same tiny JSON
 * contract: `{"device_id":"<uuid>"}` on read, the same shape on write.
 */
function detectAnchor(): SecureAnchor | null {
  if (explicitAnchor) return explicitAnchor;
  if (detectedAnchor) return detectedAnchor;
  // A failed probe is not cached forever: a native adapter (or a test harness) may install
  // itself slightly after the first launch hook.
  if (typeof window !== "undefined") {
    const w = window as unknown as { DeviceAnchor?: BridgeLike; KeychainBridge?: BridgeLike };
    detectedAnchor =
      bridgeAnchor(w.DeviceAnchor, "android-media-store") ??
      bridgeAnchor(w.KeychainBridge, "ios-keychain");
  }
  return detectedAnchor;
}

/** Native adapters (iOS Keychain, a future Android UTS plugin) can register themselves here. */
export function setSecureAnchor(anchor: SecureAnchor | null): void {
  explicitAnchor = anchor;
  detectedAnchor = null;
}

export function normalizeOaid(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value || ZERO_OAID_RE.test(value) || value.toLowerCase() === "unknown") return null;
  return value;
}

function detectPlatform(forced?: DevicePlatform): DevicePlatform {
  if (forced) return forced;
  try {
    const info = uni.getSystemInfoSync() as { platform?: string };
    const raw = (info.platform ?? "").trim().toLowerCase();
    if (raw === "android" || raw === "ios" || raw === "harmony" || raw === "devtools") return raw;
  } catch {
    // Fall through to the runtime probe below.
  }
  const plus = (globalThis as { plus?: { os?: { name?: string } } }).plus;
  if (plus?.os?.name === "Android") return "android";
  if (plus?.os?.name === "iOS") return "ios";
  return "unknown";
}

/** Android only: OAID is the MSA anonymous identifier, never a hardware serial. */
async function readOaid(): Promise<string | null> {
  const plus = (globalThis as {
    plus?: {
      os?: { name?: string };
      device?: { getOAID?: (options: Record<string, unknown>) => void };
    };
  }).plus;
  if (plus?.os?.name !== "Android") return null;
  const device = plus.device;
  if (!device || typeof device.getOAID !== "function") return null;
  const getOAID = device.getOAID;
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(normalizeOaid(value));
    };
    try {
      timer = setTimeout(() => finish(null), 1500);
      getOAID({
        success: (result: { oaid?: unknown }) =>
          finish(typeof result?.oaid === "string" ? result.oaid : null),
        fail: () => finish(null),
      });
    } catch {
      finish(null);
    }
  });
}

/**
 * The cloud-facing fingerprint. With OAID available it depends only on OAID + platform, so a
 * reinstall that lost all app storage still maps back to the same server record. Otherwise it
 * follows the local UUID and relies on the platform anchor for durability.
 */
export function fingerprintOf(
  localId: string,
  platform: DevicePlatform,
  stableSignal: string | null,
): string {
  const primary = stableSignal ?? localId;
  return sha256Hex(`${APP_SALT}|${platform}|${primary}`);
}

/** Returns the cached identity, generating/persisting one if necessary. */
export async function ensureDeviceIdentity(options: IdentityOptions = {}): Promise<DeviceIdentity> {
  if (cached) return cached;

  const platform = detectPlatform(options.platform);
  const stored = readStoredLocalId();
  let localId = stored;
  let restoredFromAnchor = false;

  if (!localId) {
    const anchor = detectAnchor();
    if (anchor) {
      try {
        const anchored = await anchor.read();
        if (typeof anchored === "string" && isUuid(anchored)) {
          localId = anchored.toLowerCase();
          restoredFromAnchor = true;
        }
      } catch {
        // Treat an unreadable anchor exactly like a fresh install.
      }
    }
  }

  if (!localId) localId = randomUuid();
  localId = localId.toLowerCase();
  if (!stored || stored !== localId) writeStoredLocalId(localId);

  // Mirror every fresh value (and every restored value) into the durable anchor. A first
  // install therefore leaves something behind before the app can ever be uninstalled.
  const anchor = detectAnchor();
  if (anchor) {
    try {
      await anchor.write(localId);
    } catch {
      // Best-effort durability; storage remains the source of truth for this install.
    }
  }

  cached = { localId, platform, restoredFromAnchor };
  return cached;
}

/** Resolve the current stable signal (Android OAID) or null. Exposed for callers/tests. */
export async function resolveStableSignal(explicit?: string | null): Promise<string | null> {
  if (explicit !== undefined) return normalizeOaid(explicit);
  return readOaid();
}

/**
 * Rotate the local identity: generate a fresh UUID and overwrite every anchor. Used only by
 * explicit diagnostics; ordinary reinstalls must keep the old value to stay consistent.
 */
export async function resetDeviceIdentity(): Promise<DeviceIdentity> {
  cached = null;
  try {
    uni.removeStorageSync(LOCAL_ID_KEY);
  } catch {
    // ignore
  }
  const fresh = randomUuid().toLowerCase();
  writeStoredLocalId(fresh);
  const anchor = detectAnchor();
  if (anchor) {
    try {
      await anchor.write(fresh);
    } catch {
      // ignore
    }
  }
  const platform = detectPlatform();
  cached = { localId: fresh, platform, restoredFromAnchor: false };
  return cached;
}

/** Test/diagnostic helper: drop the in-memory cache only (storage is left intact). */
export function forgetDeviceIdentityCache(): void {
  cached = null;
}

export const __internal = {
  APP_SALT,
  LOCAL_ID_KEY,
  hasCryptoRandom,
};
