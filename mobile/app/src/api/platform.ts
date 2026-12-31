/**
 * Runtime platform probe. The uni CLI bakes `process.env.UNI_PLATFORM` (`h5`, `mp-weixin`,
 * `app-plus`, …), which the build folds to a constant; checking it at runtime keeps the
 * payment branches testable under plain Node instead of relying on conditional-compilation
 * comments that a test runner does not process.
 */
export function isAppPlatform(): boolean {
  return (process.env.UNI_PLATFORM ?? "").startsWith("app");
}

/** Human-readable platform tag for the settings page ("h5" when the probe is absent, e.g. tests). */
export function platformName(): string {
  return process.env.UNI_PLATFORM || "h5";
}
