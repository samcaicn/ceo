export interface Segment {
  kind: "text" | "bold" | "code";
  value: string;
}

const INLINE_PATTERN = /(\*\*[^*]+\*\*|`[^`]+`)/g;

/**
 * Inline markdown for chat bubbles: **bold** and `code`, split into spans. Blocks (lists,
 * fences) are out of scope — the cloud sends conversational text and result cards, not
 * documents. Kept framework-free so it can be unit-tested without a DOM.
 */
export function parseInlineMarkdown(text: string): Segment[] {
  const parts = text.split(INLINE_PATTERN).filter((part) => part !== "");
  return parts.map((part): Segment => {
    if (part.startsWith("**") && part.endsWith("**")) {
      return { kind: "bold", value: part.slice(2, -2) };
    }
    if (part.startsWith("`") && part.endsWith("`")) {
      return { kind: "code", value: part.slice(1, -1) };
    }
    return { kind: "text", value: part };
  });
}
