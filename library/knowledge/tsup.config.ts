import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts", "src/data-dir.ts", "src/exclusions.ts", "src/search.ts"],
  format: ["esm"],
  target: "node24",
  dts: true,
  clean: true,
  sourcemap: true,
});
