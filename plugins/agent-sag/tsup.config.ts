import { defineConfig } from "tsup";

/**
 * The plugin entry (`src/index.ts`) plus the background-index task it imports. Bundled rather
 * than shipped as TypeScript so the built-in prefix holds one file the loader can import;
 * `dist/` is what `files` publishes.
 */
export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  target: "node24",
  dts: false,
  clean: true,
  sourcemap: true,
});
