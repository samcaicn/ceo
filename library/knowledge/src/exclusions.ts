/**
 * The whole-disk scan scope: which roots the background indexer walks, and which directories it
 * never enters.
 *
 * CEOBuddy's knowledge index is deliberately a *whole-disk* index — the user asks "what did we
 * decide about X" and the answer may sit in any folder on any drive. Walking everything is what
 * makes that work; walking everything literally would be ruinous, so two mechanisms combine:
 *
 *   - `.sagignore`, read nearest-directory-first by sag itself (the convention users already
 *     know), which handles `node_modules/`, `.git/`, build output and personal exclusions; and
 *   - this module's built-in system exclusion list, which a `.sagignore` can never lift, because
 *     it protects the machine rather than the corpus: the OS tree, program installations, the
 *     recycle bin, and other locations whose contents are either enormous, churning, or not the
 *     user's to index.
 *
 * User exclusions (`penguin kb exclude`) are additive on top; the protected list only ever grows
 * with a change here, never with a per-user setting.
 */
import fs from "node:fs";
import path from "node:path";

/** Segments that mark a directory as part of the machine, not the corpus (compared case-insensitively). */
export const WINDOWS_SYSTEM_SEGMENTS = [
  "windows",
  "windows.old",
  "program files",
  "program files (x86)",
  "programdata",
  "msocache",
  "inetpub",
  "perflogs",
  "recovery",
  "$recycle.bin",
  "system volume information",
  "config.msi",
] as const;

/** POSIX system prefixes — the same protection for a server deployment. */
export const POSIX_SYSTEM_PREFIXES = [
  "/System",
  "/Library",
  "/private",
  "/usr",
  "/bin",
  "/sbin",
  "/etc",
  "/var",
  "/opt",
  "/proc",
  "/sys",
  "/dev",
  "/run",
  "/boot",
] as const;

/** A scan's scope: the platform plus any extra segments an operator has added. */
export interface ScanScopeOptions {
  platform: NodeJS.Platform;
  /** Extra excluded segments (matched like {@link WINDOWS_SYSTEM_SEGMENTS}); does not dilute them. */
  extraExcludedSegments?: readonly string[];
}

function segmentsOf(absPath: string, platform: NodeJS.Platform): string[] {
  return absPath.split(/[\\/]+/).filter((segment) => segment.length > 0);
}

/** Whether one path segment is a protected system segment (or an operator-added one). */
export function isSystemSegment(segment: string, extra: readonly string[] = []): boolean {
  const normalized = segment.trim().toLowerCase();
  if ((WINDOWS_SYSTEM_SEGMENTS as readonly string[]).includes(normalized)) return true;
  return extra.some((entry) => entry.toLowerCase() === normalized);
}

/** Whether a path lies inside the machine's protected trees. */
export function isExcludedPath(absPath: string, options: ScanScopeOptions): boolean {
  if (options.platform === "win32") {
    return segmentsOf(absPath, options.platform).some((segment) =>
      isSystemSegment(segment, options.extraExcludedSegments ?? []),
    );
  }
  // Normalize separators explicitly: the platform's path module follows the host OS, and these
  // prefixes are POSIX-shaped no matter where the check runs (tests on Windows included).
  const normalized = path.posix.normalize(absPath.replace(/\\/g, "/"));
  return POSIX_SYSTEM_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
  );
}

/**
 * The drives to walk: every fixed letter that exists on Windows (`C:\`, `D:\`, …), else `/`.
 * Presence alone decides — a mounted network share or a card reader is still a place the user's
 * documents can be, and excluding it would make answers silently incomplete.
 */
export function scanRoots(platform: NodeJS.Platform = process.platform): string[] {
  if (platform !== "win32") return ["/"];
  const roots: string[] = [];
  for (let code = "A".charCodeAt(0); code <= "Z".charCodeAt(0); code += 1) {
    const root = `${String.fromCharCode(code)}:\\`;
    try {
      if (fs.existsSync(root) && fs.statSync(root).isDirectory()) roots.push(root);
    } catch {
      // An unreadable drive letter is not an error worth stopping a scan for.
    }
  }
  return roots.length > 0 ? roots : ["\\"];
}
