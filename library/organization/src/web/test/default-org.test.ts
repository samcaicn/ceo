/**
 * The built-in company's once-only auto-create marker (src/web/company/default-org.ts):
 * a browser that has never had the company creates it on entering the mode, and later ones do not.
 *
 * - Creation is owed in a browser that has never marked it, and no longer once it is marked.
 * - A storage that throws, or no storage at all (a server-side render), owes nothing: the create
 *   cannot repeat on every mount, and marking it then does not throw.
 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_ORG_KEY,
  markDefaultOrgCreated,
  shouldCreateDefaultOrg,
} from "../company/default-org";
import { blockedStorage, memoryStorage } from "@prismshadow/penguin-web/test-helpers/storage";

describe("shouldCreateDefaultOrg", () => {
  it("is owed on a browser that has never had the company, and not after it is marked", () => {
    const storage = memoryStorage();
    expect(shouldCreateDefaultOrg(storage)).toBe(true);
    markDefaultOrgCreated(storage);
    expect(storage.map.get(DEFAULT_ORG_KEY)).toBe("1");
    expect(shouldCreateDefaultOrg(storage)).toBe(false);
  });

  it("stays owed while the flag holds anything but the mark", () => {
    for (const flag of ["", "true", "0"]) {
      expect(shouldCreateDefaultOrg(memoryStorage({ [DEFAULT_ORG_KEY]: flag }))).toBe(true);
    }
  });

  it("answers no when storage throws, so the create cannot repeat on every mount", () => {
    expect(shouldCreateDefaultOrg(blockedStorage())).toBe(false);
    expect(() => markDefaultOrgCreated(blockedStorage())).not.toThrow();
  });

  it("answers no when there is no storage at all (Node, no localStorage)", () => {
    expect(shouldCreateDefaultOrg()).toBe(false);
    expect(() => markDefaultOrgCreated()).not.toThrow();
  });
});
