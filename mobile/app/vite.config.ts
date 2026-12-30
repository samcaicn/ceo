import { createRequire } from "node:module";
import { defineConfig } from "vite";

// @dcloudio/vite-plugin-uni is CommonJS; Vite's config bundler resolves the default import to
// the module namespace on this setup, so pull the factory out of `default` explicitly.
type UniPluginFactory = (options?: Record<string, unknown>) => object[];

const require = createRequire(import.meta.url);
const pluginModule = require("@dcloudio/vite-plugin-uni") as { default: UniPluginFactory };
const uni: UniPluginFactory = pluginModule.default ?? (pluginModule as unknown as UniPluginFactory);

// uni-app (Vue3 + TS + Vite). The platform is chosen by the CLI (`uni`, `uni -p mp-weixin`,
// `uni -p app`), which sets UNI_PLATFORM before this config is read.
//
// UnoCSS is deliberately not wired in yet: its config loader hands a bare `C:\...` path to
// Node's ESM loader on Windows and aborts the build (the styles here are plain SCSS). On a
// POSIX checkout it can be added with one line: `(await import('unocss/vite')).default().
export default defineConfig({
  plugins: [uni()],
});
