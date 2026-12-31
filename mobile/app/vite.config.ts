import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { defineConfig } from "vite";

// @dcloudio/vite-plugin-uni is CommonJS; Vite's config bundler resolves the default import to
// the module namespace on this setup, so pull the factory out of `default` explicitly.
type UniPluginFactory = (options?: Record<string, unknown>) => object[];

const require = createRequire(import.meta.url);
const pluginModule = require("@dcloudio/vite-plugin-uni") as { default: UniPluginFactory };
const uni: UniPluginFactory = pluginModule.default ?? (pluginModule as unknown as UniPluginFactory);
// Single source of truth for the app version: `package.json`. The launcher passes this to the
// hot-update check, and CI reads the same field when it stamps the APK, so the two can never drift.
const pkg = require("./package.json") as { version: string };

// uni-app (Vue3 + TS + Vite). The platform is chosen by the CLI (`uni`, `uni -p mp-weixin`,
// `uni -p app`), which sets UNI_PLATFORM before this config is read.
//
// UnoCSS is deliberately not wired in yet: its config loader hands a bare `C:\...` path to
// Node's ESM loader on Windows and aborts the build (the styles here are plain SCSS). On a
// POSIX checkout it can be added with one line: `(await import('unocss/vite')).default().
// 发布到 Cloudflare Pages（ceobuddy-mobile）时，随 H5 产物一并生成：
//   functions/mobile/api/[[path]].js —— 对外统一入口 `/mobile/api/*`，经 Service Binding
//     转发到移动后端 Worker（上游仍走后端归一化的 `/api` 前缀）；
//   functions/api/[[path]].js —— 旧入口过渡别名（已装机的旧负载仍在用），同一上游；
//   wrangler.toml —— 声明 API binding（ceosaas-mobile-api）。
// 这样在 `dist/build/h5` 目录内执行 `wrangler pages deploy . --project-name ceobuddy-mobile`
// 即可保持 `https://ceobuddy-mobile.pages.dev/mobile/api` 可用，不需要手工维护第二份部署目录。
// 注意 wrangler 只从**当前工作目录**解析 `./functions`：必须 cd 到本目录再 deploy，否则代理会静默丢失。
const UPSTREAM_API_PREFIX = '/api'; // 后端 Worker 的归一化前缀（apps/mobile-api）

function renderApiProxy(publicPrefix: string): string {
  const strip = publicPrefix.replace(/\/$/, '');
  return `// ${publicPrefix}/* —— 移动端 H5 同域入口：经 Service Binding 转发到 ceosaas-mobile-api Worker。
// 上游按后端归一化前缀 \`${UPSTREAM_API_PREFIX}\` 重写路径。
export async function onRequest({ request, env }) {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const hasBody = method !== 'GET' && method !== 'HEAD';
  const upstreamPath =
    '${UPSTREAM_API_PREFIX}' + url.pathname.slice(${strip.length}) + url.search;
  const res = await env.API.fetch(
    new Request(\`https://ceosaas-mobile-api.internal\${upstreamPath}\`, {
      method,
      headers: request.headers,
      body: hasBody ? request.body : undefined,
      redirect: 'manual',
    }),
  );
  const out = new Headers();
  res.headers.forEach((v, k) => {
    if (k === 'content-encoding' || k === 'transfer-encoding') return; // 交由边缘重新编码
    out.set(k, v);
  });
  out.set('cache-control', 'no-store');
  return new Response(res.body, { status: res.status, headers: out });
}
`;
}

const PAGES_WRANGLER_TOML = `# 移动端 H5 Pages 部署配置（生产入口 https://ceobuddy-mobile.pages.dev）。
# 对外统一入口 /mobile/api/* 由 functions/mobile/api/[[path]].js 经 Service Binding 转发到移动后端 Worker；
# functions/api/[[path]].js 是旧入口的过渡别名（上游同一份），新接入方一律用 /mobile/api。
name = "ceobuddy-mobile"
pages_build_output_dir = "."
compatibility_date = "2026-12-31"

[env.production]
[[env.production.services]]
binding = "API"
service = "ceosaas-mobile-api"
`;

const emitPagesApiProxy = {
  name: 'emit-pages-api-proxy',
  closeBundle() {
    const outDir = resolve('dist/build/h5');
    if (!existsSync(outDir)) return;
    // 统一入口 + 旧入口过渡别名：同一个上游，仅路径重写的剥壳前缀不同。
    mkdirSync(resolve(outDir, 'functions/mobile/api'), { recursive: true });
    mkdirSync(resolve(outDir, 'functions/api'), { recursive: true });
    writeFileSync(
      resolve(outDir, 'functions/mobile/api/[[path]].js'),
      renderApiProxy('/mobile/api'),
    );
    writeFileSync(resolve(outDir, 'functions/api/[[path]].js'), renderApiProxy('/api'));
    writeFileSync(resolve(outDir, 'wrangler.toml'), PAGES_WRANGLER_TOML);
  },
};

export default defineConfig({
  plugins: [uni(), emitPagesApiProxy],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
});
