/**
 * The knowledge domain: the local-index conventions of the SAG integration —
 * the data directory contract, the whole-disk scan scope and its protected
 * system directories, and the search facade over the `sag` CLI.
 */
export { SAG_DATA_DIR_ENV, resolveSagDataDir, sagDataDir } from "./data-dir.js";
export {
  POSIX_SYSTEM_PREFIXES,
  WINDOWS_SYSTEM_SEGMENTS,
  isExcludedPath,
  isSystemSegment,
  scanRoots,
} from "./exclusions.js";
export type { ScanScopeOptions } from "./exclusions.js";
export {
  JEV_NOT_CONFIGURED,
  isJevNotConfigured,
  parseSagJson,
  runSag,
  searchLocal,
  SagUnavailableError,
} from "./search.js";
export type {
  SagEvidence,
  SagRunOptions,
  SagRunResult,
  SagRunner,
  SagSearchOutput,
  SearchMode,
  SearchOptions,
  SearchOutcome,
} from "./search.js";
