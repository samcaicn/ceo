/**
 * Markdown reduced to the plain text a chat client with NO formatting shows.
 *
 * WeCom's intelligent bot and DingTalk's robot both accept plain text only, so both render
 * the reply tree into words here: emphasis and headings contribute their text, a link
 * contributes `text (url)`, list items gain a dash, and block boundaries become newlines.
 * The point is not typography — no reader sees `**` or `#` where another channel shows
 * formatting — and no reply is lost to markers a plain-text frame would carry literally.
 *
 * The tree comes from markdown.ts's parse, so what counts as a link, a list or a code block
 * is the same fact here as in the transcript and every other channel's renderer.
 */
import type { Nodes, Root } from "mdast";

/**
 * Reduces a parsed reply to plain text: emphasis and headings contribute their words, a
 * link contributes `text (url)`, code contributes its characters, and block boundaries
 * become newlines.
 */
export function markdownTextOf(root: Root): string {
  const out: string[] = [];
  const walk = (node: Nodes): void => {
    if ("value" in node && typeof node.value === "string") {
      out.push(node.value);
      return;
    }
    switch (node.type) {
      case "link":
      case "linkReference":
      case "image":
        out.push(labelOf(node));
        if ("url" in node && typeof node.url === "string" && node.url !== "") {
          out.push(` (${node.url})`);
        }
        return;
      case "break":
        out.push("\n");
        return;
      case "list":
        for (const item of ("children" in node ? node.children : []) as Nodes[]) {
          out.push("- ");
          walk(item);
        }
        return;
      default:
        break;
    }
    for (const child of ("children" in node ? node.children : []) as Nodes[]) walk(child);
    if (node.type === "paragraph" || node.type === "heading" || node.type === "code")
      out.push("\n");
  };
  walk(root);
  return out
    .join("")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Every text-bearing descendant of a node, in order — a link's label, an emphasis run's words. */
function labelOf(node: Nodes): string {
  if ("value" in node && typeof node.value === "string") return node.value;
  let out = "";
  for (const child of ("children" in node ? node.children : []) as Nodes[]) out += labelOf(child);
  return out;
}
