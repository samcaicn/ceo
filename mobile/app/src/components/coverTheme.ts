/**
 * Visual identity for capability covers. The cloud owns the real media (`media_json.cover` /
 * `demoGif` / `demoVideo`); this palette is only the fallback skin so a card never renders as a
 * blank box while offline or before assets are uploaded. Keyed by capability id, with a neutral
 * gradient derived from the name for anything the cloud adds later.
 */
export interface CoverTheme {
  from: string;
  to: string;
  glyph: string;
}

const THEMES: Record<string, CoverTheme> = {
  marketing: { from: "#7c3aed", to: "#db2777", glyph: "营" },
  service: { from: "#0ea5e9", to: "#2563eb", glyph: "客" },
  planning: { from: "#f59e0b", to: "#ef4444", glyph: "策" },
  monitor: { from: "#10b981", to: "#0f766e", glyph: "监" },
  search: { from: "#6366f1", to: "#0ea5e9", glyph: "搜" },
  takeout: { from: "#f97316", to: "#dc2626", glyph: "餐" },
  flight: { from: "#0284c7", to: "#1d4ed8", glyph: "航" },
  shortvideo: { from: "#e11d48", to: "#7c3aed", glyph: "映" },
};

const FALLBACK: CoverTheme = { from: "#2f6bff", to: "#7aa5ff", glyph: "" };

export function coverTheme(id: string, name: string): CoverTheme {
  const theme = THEMES[id] ?? FALLBACK;
  return { ...theme, glyph: theme.glyph || name.slice(0, 1) };
}
