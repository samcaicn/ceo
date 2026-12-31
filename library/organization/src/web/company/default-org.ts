/**
 * The company that ships in the box: entering company mode with no organization anywhere creates
 * the AI-assistant mirror company once, so the first screen after sign-in is a company waiting
 * for its CEO rather than a choice of examples.
 *
 * "Once" is what the localStorage flag decides. Without it, deleting the company would bring it
 * back on the next page load — a company its owner removed is not a default to re-file. Like the
 * beta notice beside it, the flag lives in this browser rather than in the user's preferences:
 * a second browser is a second first run, and a preferences round trip would decide too late to
 * matter on the click that caused it.
 */

/** The localStorage key remembering that this browser already got its built-in company. */
export const DEFAULT_ORG_KEY = "penguin.company.defaultOrgAutoCreated";

/** Minimal storage surface (the subset of localStorage used here); tests inject an in-memory one. */
export interface DefaultOrgStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * Whether this browser still owes itself the built-in company.
 *
 * Storage that is missing or refuses to answer (a Node test with no localStorage, a browser
 * with site data blocked) means no automatic creation rather than one on every load: the manual
 * landing still stands, so the cost of skipping is a click, not a dead end.
 */
export function shouldCreateDefaultOrg(storage?: DefaultOrgStorage): boolean {
  try {
    return (storage ?? localStorage).getItem(DEFAULT_ORG_KEY) !== "1";
  } catch {
    return false;
  }
}

/** Remembers that the built-in company was created; a storage that refuses only costs a repeat. */
export function markDefaultOrgCreated(storage?: DefaultOrgStorage): void {
  try {
    (storage ?? localStorage).setItem(DEFAULT_ORG_KEY, "1");
  } catch {
    /* best-effort persistence (quota limits / private browsing) */
  }
}
