import { describe, expect, it } from "vitest";
import {
  POSIX_SYSTEM_PREFIXES,
  WINDOWS_SYSTEM_SEGMENTS,
  isExcludedPath,
  isSystemSegment,
  scanRoots,
} from "../src/exclusions.js";

const win = { platform: "win32" as NodeJS.Platform };
const posix = { platform: "linux" as NodeJS.Platform };

describe("system segments", () => {
  it("protects the OS tree, case-insensitively", () => {
    for (const segment of WINDOWS_SYSTEM_SEGMENTS) {
      expect(isSystemSegment(segment)).toBe(true);
      expect(isSystemSegment(segment.toUpperCase())).toBe(true);
    }
    expect(isSystemSegment("Users")).toBe(false);
    expect(isSystemSegment("Documents")).toBe(false);
  });

  it("adds operator exclusions without diluting the protected list", () => {
    const options = { ...win, extraExcludedSegments: ["Dropbox"] };
    expect(isSystemSegment("dropbox", options.extraExcludedSegments)).toBe(true);
    // The extra list never rescues a system segment for anyone.
    expect(isExcludedPath("C:\\Windows", options)).toBe(true);
  });
});

describe("isExcludedPath", () => {
  it("excludes every Windows drive's system directories", () => {
    for (const root of ["C:\\", "D:\\"]) {
      expect(isExcludedPath(`${root}Windows`, win)).toBe(true);
      expect(isExcludedPath(`${root}Program Files\\App`, win)).toBe(true);
      expect(isExcludedPath(`${root}$Recycle.Bin`, win)).toBe(true);
      expect(isExcludedPath(`${root}Users\\vangq\\Documents`, win)).toBe(false);
      expect(isExcludedPath(`${root}d\\aibuddy`, win)).toBe(false);
    }
  });

  it("excludes the POSIX system prefixes but not a home tree", () => {
    expect(isExcludedPath("/usr/share", posix)).toBe(true);
    expect(isExcludedPath("/System", posix)).toBe(true);
    expect(isExcludedPath("/home/vangq/projects", posix)).toBe(false);
    expect(POSIX_SYSTEM_PREFIXES).toContain("/usr");
  });
});

describe("scanRoots", () => {
  it("walks every existing Windows drive, else /", () => {
    const roots = scanRoots("win32");
    expect(roots.length).toBeGreaterThan(0);
    for (const root of roots) expect(root).toMatch(/^[A-Z]:\\$/);
    expect(scanRoots("linux")).toEqual(["/"]);
  });
});
