import { describe, expect, it } from "vitest";

import { parseInlineMarkdown } from "./markdown";

describe("parseInlineMarkdown", () => {
  it("returns plain text as a single segment", () => {
    expect(parseInlineMarkdown("普通一句话")).toEqual([{ kind: "text", value: "普通一句话" }]);
  });

  it("splits **bold** out of surrounding text", () => {
    expect(parseInlineMarkdown("已生成 **开业文案**，可直接发送")).toEqual([
      { kind: "text", value: "已生成 " },
      { kind: "bold", value: "开业文案" },
      { kind: "text", value: "，可直接发送" },
    ]);
  });

  it("splits `code` out of surrounding text", () => {
    expect(parseInlineMarkdown("执行 `pnpm build` 后部署")).toEqual([
      { kind: "text", value: "执行 " },
      { kind: "code", value: "pnpm build" },
      { kind: "text", value: " 后部署" },
    ]);
  });

  it("keeps mixed segments in order", () => {
    expect(parseInlineMarkdown("**预算** 见 `budget.xlsx` 与说明")).toEqual([
      { kind: "bold", value: "预算" },
      { kind: "text", value: " 见 " },
      { kind: "code", value: "budget.xlsx" },
      { kind: "text", value: " 与说明" },
    ]);
  });

  it("handles empty input and stray markers without throwing", () => {
    expect(parseInlineMarkdown("")).toEqual([]);
    expect(parseInlineMarkdown("**未闭合")).toEqual([{ kind: "text", value: "**未闭合" }]);
    expect(parseInlineMarkdown("`未闭合")).toEqual([{ kind: "text", value: "`未闭合" }]);
  });
});
