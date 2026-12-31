/**
 * Where the SAG index lives, and the one rule that keeps it away from trouble.
 *
 * The SAG Wiki desktop application keeps its configuration and index under the user's roaming
 * profile. A harness Project must never read or write that directory: the two products have
 * different schemas (a desktop build with a `worker` update source makes the CLI refuse to
 * start), and a Project's index is its own. So every sag invocation this product makes carries
 * `SAG_DATA_DIR`, and the directory it points at is derived here:
 *
 *   <data root>/data/sag
 *
 * The data root is the server's own (`PENGUIN_HOME`, which the desktop shell sets and the CLI
 * inherits) so every surface — the MCP server, the `penguin kb` CLI and the agent-sag plugin's
 * background indexer — shares one index even though their working directories differ. An
 * explicit `SAG_DATA_DIR` in the environment still wins (tests, embeddings, an operator who
 * knows better), and a caller without either falls back to its working directory, the historical
 * `<workspace>/data/sag`.
 */
import path from "node:path";

/** The variable every subprocess and MCP entry of this domain sets. */
export const SAG_DATA_DIR_ENV = "SAG_DATA_DIR";

/** The variable the host sets to name its data root (`~/.penguin/data` in a desktop install). */
export const DATA_ROOT_ENV = "PENGUIN_HOME";

/** The Project's SAG data directory: `<data root>/data/sag`. */
export function sagDataDir(dataRoot: string): string {
  return path.join(dataRoot, "data", "sag");
}

/**
 * The directory to pass to sag, honouring an explicit override: `env[SAG_DATA_DIR]` when set,
 * else `env[PENGUIN_HOME]/data/sag` when the host names a data root, else `data/sag` under
 * `workspaceDir` (the process working directory by default).
 */
export function resolveSagDataDir(
  env: Record<string, string | undefined> = process.env,
  workspaceDir: string = process.cwd(),
): string {
  const explicit = env[SAG_DATA_DIR_ENV]?.trim();
  if (explicit) return path.resolve(explicit);
  const dataRoot = env[DATA_ROOT_ENV]?.trim();
  return sagDataDir(dataRoot ? path.resolve(dataRoot) : workspaceDir);
}
