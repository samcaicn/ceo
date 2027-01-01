import { describe, expect, it } from "vitest";
import { INVITE_TTL_MS, remainingFrom, shareText } from "./invite";

const DAY = 24 * 60 * 60 * 1000;

describe("邀请码有效期（与原生 ShareActivity 同口径）", () => {
  it("刚生成时是整整 7 天", () => {
    const r = remainingFrom(1_000_000, 1_000_000);
    expect(r.expired).toBe(false);
    expect(r.days).toBe(7);
    expect(r.hours).toBe(0);
    expect(r.minutes).toBe(0);
  });

  it("按天/时/分向下取整，不会四舍五入夸大有效期", () => {
    const r = remainingFrom(0, 2 * DAY + 3 * 60 * 60 * 1000 + 4 * 60 * 1000 + 59_000);
    expect(r.days).toBe(4);
    expect(r.hours).toBe(20);
    expect(r.minutes).toBe(55);
  });

  it("超过 TTL 即过期，剩余清零不显示负数", () => {
    const r = remainingFrom(0, INVITE_TTL_MS + 1);
    expect(r.expired).toBe(true);
    expect(r.days).toBe(0);
    expect(r.hours).toBe(0);
    expect(r.minutes).toBe(0);
  });

  it("TTL 常量为 7 天", () => {
    expect(INVITE_TTL_MS).toBe(7 * DAY);
  });
});

describe("分享文案", () => {
  it("只含数字邀请码，不含任何链接", () => {
    const text = shareText("82132447");
    expect(text).toContain("82132447");
    expect(text).not.toMatch(/https?:\/\//);
  });
});
