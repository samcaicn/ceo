import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Test-only config: the app build uses vite.config.ts through the uni CLI. These tests run in
// plain Node against the logic layer (store, api, parsing) with a stubbed `uni` global, so
// no Vue compiler or DOM is involved.
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.spec.ts"],
    setupFiles: ["./src/test/setup.ts"],
  },
});
