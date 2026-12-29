/**
 * electron-builder afterPack hook: evaluates every built-in plugin's PRFC-0027 conditional
 * `ifaces.json#deps` for this desktop bundle's `(platform, arch)`, pruning other targets and
 * unpacking matching exact-pinned (`=v`) target tarballs from `PENGUIN_PLUGIN_TARBALLS` via
 * `scripts/lib/external-plugins.mjs`.
 *
 * CEOBuddy 下游追加：把内置库插件依赖 `@zleap-ai/sag` 的 `native/` 裁到本包目标平台——该包
 * 发布时含全部五个平台/架构的二进制（约 199 MB），而运行时只加载 `native/${process.platform}-${process.arch}`
 * （见 sag 的 bin/sag.cjs）。桌面端是单平台构建，其余四个平台纯属死重；app 根与 plugins/
 * 下各有一份，两处都裁，未压缩体积约省 300 MB（NSIS 后约 150 MB）。
 */
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");

/** 下游唯一允许裁剪的原生包：版本由 downstream.pins['@zleap-ai/sag'] 钉扎。 */
const SAG_PACKAGE = "@zleap-ai/sag";

function desktopTargetEnv(platform, arch) {
  const archName =
    arch === 1 || arch === "x64"
      ? "x64"
      : arch === 3 || arch === "arm64"
        ? "arm64"
        : arch === 0 || arch === "ia32"
          ? "ia32"
          : String(arch);
  const plat = platform === "mac" ? "darwin" : platform === "win" ? "win32" : platform;
  return { platform: plat, arch: archName, libc: plat === "linux" ? "gnu" : null };
}

/** Validates an unpacked backing package directory against its exact `(name, version)`. */
async function validateBackingDir(dest, name, version) {
  const manifestPath = path.join(dest, "package.json");
  if (!fs.existsSync(manifestPath)) return `${dest}: missing package.json`;
  let manifest;
  try {
    manifest = JSON.parse(await fsp.readFile(manifestPath, "utf8"));
  } catch (err) {
    return `${dest}: unreadable package.json (${err instanceof Error ? err.message : String(err)})`;
  }
  if (manifest?.name !== name) {
    return `${dest}: package.json name ${JSON.stringify(manifest.name)} does not match ${name}`;
  }
  if (manifest?.version !== version) {
    return `${dest}: version ${manifest.version} does not satisfy =${version}`;
  }
  if (manifest.main === "./index.node" && !fs.existsSync(path.join(dest, "index.node"))) {
    return `${dest}: declares main "./index.node" but index.node is missing`;
  }
  return null;
}

function listPrefixPackages(prefixDir) {
  const nm = path.join(prefixDir, "node_modules");
  if (!fs.existsSync(nm)) return [];
  const out = [];
  for (const entry of fs.readdirSync(nm).sort()) {
    if (entry.startsWith(".")) continue;
    const full = path.join(nm, entry);
    if (!fs.statSync(full).isDirectory()) continue;
    if (entry.startsWith("@")) {
      for (const child of fs.readdirSync(full).sort()) {
        const sub = path.join(full, child);
        if (fs.existsSync(path.join(sub, "package.json"))) {
          out.push({ name: `${entry}/${child}`, dir: sub });
        }
      }
    } else if (fs.existsSync(path.join(full, "package.json"))) {
      out.push({ name: entry, dir: full });
    }
  }
  return out;
}

async function syncTargetPluginDeps({
  prefixDir,
  targetEnv,
  tarballsDir = null,
  core: coreOverride,
  log = () => {},
}) {
  const core =
    coreOverride ??
    (await import(pathToFileURL(path.join(REPO_ROOT, "packages/core/dist/index.js")).href));
  const { tarballName, unpackPackage } = await import(
    pathToFileURL(path.join(REPO_ROOT, "scripts/lib/external-plugins.mjs")).href
  );
  const partition = core.createBuiltinPartitionEvaluator(targetEnv);

  /** @type {Map<string, string>} Exact-pinned (`=v`) backing packages matched for this target. */
  const matched = new Map();
  const addMatch = (pkgName, version) => {
    const prev = matched.get(pkgName);
    if (prev !== undefined && prev !== version) {
      throw new Error(`conflicting version pins for ${pkgName}: =${prev} vs =${version}`);
    }
    matched.set(pkgName, version);
  };
  const allConditional = new Set();

  for (const pkg of listPrefixPackages(prefixDir)) {
    const table = core.readPluginTable(pkg.dir);
    if (!table?.deps?.length) continue;
    const defaultEnabled = new Set(
      Object.entries(table.features ?? {})
        .filter(([, meta]) => meta.default === true)
        .map(([feat]) => feat),
    );
    for (const dep of table.deps) {
      const constraint = core.parseDepVersionConstraint(dep.version);
      if (constraint === null) {
        throw new Error(
          `${pkg.name}: dep ${dep.package} has invalid version constraint ${JSON.stringify(dep.version)}`,
        );
      }
      // Only exact-pinned (`=v`) backing packages are staged from PENGUIN_PLUGIN_TARBALLS.
      if (constraint.op !== "=") continue;
      if (dep.when === undefined) {
        addMatch(dep.package, constraint.version);
        continue;
      }
      allConditional.add(dep.package);
      const ok = await core.evaluateFeatureExpr(core.parseFeatureExpr(dep.when), {
        enabledFeatures: defaultEnabled,
        checkPartition: (ns, val) => partition.checkPartition(ns, val),
      });
      if (ok) addMatch(dep.package, constraint.version);
    }
  }

  const manifestPath = path.join(prefixDir, "package.json");
  let manifestDirty = false;
  const manifest = fs.existsSync(manifestPath)
    ? JSON.parse(await fsp.readFile(manifestPath, "utf8"))
    : null;

  const pruned = [];
  for (const name of allConditional) {
    if (matched.has(name)) continue;
    const dest = path.join(prefixDir, "node_modules", ...name.split("/"));
    if (fs.existsSync(dest)) {
      await fsp.rm(dest, { recursive: true, force: true });
      pruned.push(name);
    }
    if (manifest?.dependencies && Object.hasOwn(manifest.dependencies, name)) {
      delete manifest.dependencies[name];
      manifestDirty = true;
    }
  }

  const staged = [];
  const missing = [];
  for (const [name, version] of [...matched.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const dest = path.join(prefixDir, "node_modules", ...name.split("/"));
    const expectedFile = tarballName({ name, version });
    const tgz = tarballsDir ? path.resolve(tarballsDir, expectedFile) : null;
    if (tgz && fs.existsSync(tgz)) {
      await fsp.rm(dest, { recursive: true, force: true });
      await unpackPackage(tgz, dest);
      const fault = await validateBackingDir(dest, name, version);
      if (fault !== null) {
        await fsp.rm(dest, { recursive: true, force: true });
        throw new Error(`invalid plugin target dep tarball ${expectedFile}: ${fault}`);
      }
      staged.push(name);
    } else if (fs.existsSync(path.join(dest, "package.json"))) {
      const fault = await validateBackingDir(dest, name, version);
      if (fault !== null) {
        throw new Error(`pre-staged plugin target dep ${name} is invalid: ${fault}`);
      }
      staged.push(name);
    } else {
      missing.push(expectedFile);
    }
  }

  if (manifest && manifestDirty) {
    manifest.dependencies = Object.fromEntries(
      Object.entries(manifest.dependencies).sort(([a], [b]) => a.localeCompare(b)),
    );
    await fsp.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  }

  const triple =
    core.currentHostTargetTriple(targetEnv) ?? `${targetEnv.platform}-${targetEnv.arch}`;
  if (missing.length > 0) {
    const msg =
      `plugin target dep tarball(s) missing for ${triple}: ${missing.join(", ")}` +
      (tarballsDir ? ` in ${path.resolve(tarballsDir)}` : " (PENGUIN_PLUGIN_TARBALLS not set)");
    if (tarballsDir) throw new Error(msg);
    log(msg);
  }
  if (staged.length > 0 || pruned.length > 0) {
    log(
      `${triple}: staged [${staged.join(", ") || "none"}], pruned [${pruned.join(", ") || "none"}]`,
    );
  }
  return { matched: [...matched.keys()].sort(), staged, pruned, missing };
}

function resolveAppDir(context) {
  if (context.electronPlatformName === "darwin") {
    const appName = context.packager.appInfo.productFilename;
    return path.join(context.appOutDir, `${appName}.app`, "Contents", "Resources", "app");
  }
  return path.join(context.appOutDir, "resources", "app");
}

/**
 * 裁掉 `@zleap-ai/sag` 不属于本包 `(platform, arch)` 的 native 目录。两份副本都要处理：
 * app 根的 node_modules（依赖收集产物）与 plugins/ 前缀下的那份。被保留的平台目录必须
 * 存在，否则整个目录被裁空会打出坏包——直接失败，宁可打不完也不打错。
 */
async function pruneSagNative(appDir, targetEnv, log = () => {}) {
  const keep = `${targetEnv.platform}-${targetEnv.arch}`;
  const roots = [
    path.join(appDir, "node_modules", ...SAG_PACKAGE.split("/"), "native"),
    path.join(appDir, "plugins", "node_modules", ...SAG_PACKAGE.split("/"), "native"),
  ];
  for (const nativeDir of roots) {
    if (!fs.existsSync(nativeDir)) continue;
    if (!fs.existsSync(path.join(nativeDir, keep))) {
      throw new Error(
        `sag native missing target ${keep} under ${nativeDir}; refusing to prune to an empty set`,
      );
    }
    const removed = [];
    for (const entry of fs.readdirSync(nativeDir).sort()) {
      const full = path.join(nativeDir, entry);
      if (entry === keep || !fs.statSync(full).isDirectory()) continue;
      await fsp.rm(full, { recursive: true, force: true });
      removed.push(entry);
    }
    if (removed.length > 0) {
      log(
        `[sag-native] ${path.relative(REPO_ROOT, nativeDir)}: kept ${keep}, removed [${removed.join(", ")}]`,
      );
    }
  }
}

async function syncDesktopPluginDeps(context) {
  const appDir = resolveAppDir(context);
  const targetEnv = desktopTargetEnv(context.electronPlatformName, context.arch);
  const log = (line) => console.log(`[plugin-deps] ${line}`);
  const prefixDir = path.join(appDir, "plugins");
  if (fs.existsSync(prefixDir)) {
    await syncTargetPluginDeps({
      prefixDir,
      targetEnv,
      tarballsDir: process.env.PENGUIN_PLUGIN_TARBALLS || null,
      log,
    });
  }
  await pruneSagNative(appDir, targetEnv, log);
}

syncDesktopPluginDeps.desktopTargetEnv = desktopTargetEnv;
syncDesktopPluginDeps.syncTargetPluginDeps = syncTargetPluginDeps;
syncDesktopPluginDeps.pruneSagNative = pruneSagNative;
module.exports = syncDesktopPluginDeps;
