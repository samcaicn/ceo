/**
 * The built Windows installer installs, and its uninstaller leaves nothing behind.
 *
 * verify-windows-artifacts.mjs checks the package as a file (hash, size, block map,
 * signature). This checks what it *does*: a silent install into a throwaway directory,
 * the files an installed app needs, then the uninstaller — which has to remove the whole
 * tree, including `resources\elevate.exe`. That helper is injected into the archive after
 * the program-file inventory was walked, so an installer whose list lost it would leave a
 * stale folder on disk; nothing else in the build or CI ever looks at the machine after an
 * uninstall, so the only witness is this run.
 *
 * The installer and the uninstaller are NSIS programs, so both take `/S`; the installer
 * also takes `/D=<absolute path>`, which keeps every file inside the throwaway directory.
 * A failure keeps the directory (its path is printed) so the tree can be inspected.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(pkgDir, "out");
// Versioned installer name (electron-builder artifactName): ceobuddy-desktop-<version>-win-<arch>.exe
const INSTALLER_PATTERN = /^ceobuddy-desktop-.+-win-(x64|arm64)\.exe$/;
const UNINSTALL_TIMEOUT_MS = 10 * 60 * 1000;
const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;

function usage(message) {
  console.error(message);
  console.error("Usage: node scripts/test-nsis-installer.mjs [--installer <path>] [--keep]");
  process.exit(2);
}

/** `--installer <path>` picks a package; `--keep` preserves a successful install tree. */
function parseArgs(argv) {
  let installer;
  let keep = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--installer") {
      installer = argv[++i];
      if (!installer) usage("--installer needs a path.");
    } else if (arg === "--keep") {
      keep = true;
    } else {
      usage(`Unknown argument: ${arg}`);
    }
  }
  return { installer, keep };
}

/** The newest matching package under out/, when no explicit path was given. */
function defaultInstaller() {
  const matches = fs
    .readdirSync(outDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && INSTALLER_PATTERN.test(entry.name))
    .map((entry) => path.join(outDir, entry.name))
    .sort();
  const match = matches.at(-1);
  if (!match) {
    usage(`No ceobuddy-desktop-*-win-*.exe under ${outDir}; run pnpm run pack:win first.`);
  }
  return match;
}

/** Runs one NSIS program, with its exit code and output. */
function run(program, args, timeoutMs) {
  const result = spawnSync(program, args, {
    encoding: "utf8",
    timeout: timeoutMs,
  });
  if (result.error) return { code: -1, output: String(result.error) };
  return {
    code: result.status ?? -1,
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
  };
}

/** Polls until `dir` is gone; the uninstaller copies itself before finishing. */
function waitGone(dir, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!fs.existsSync(dir)) return true;
    // A synchronous sleep, so the poll needs no timer loop of its own.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
  }
  return !fs.existsSync(dir);
}

/** Every remaining entry under `dir`, relative to it. */
function residual(dir) {
  const left = [];
  const walk = (directory, prefix) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}\\${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(directory, entry.name), relative);
      else left.push(relative);
    }
  };
  if (fs.existsSync(dir)) walk(dir, "");
  return left;
}

const started = Date.now();
const { installer = defaultInstaller(), keep } = parseArgs(process.argv.slice(2));
if (!fs.existsSync(installer)) usage(`Installer not found: ${installer}`);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ceobuddy-nsis-e2e-"));
console.log(`Installing ${installer} -> ${dir}`);
const install = run(installer, ["/S", `/D=${dir}`], INSTALL_TIMEOUT_MS);
console.log(`install exit=${install.code} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
if (install.output.trim()) console.log(install.output.trim());

const required = [
  "CEOBuddy.exe",
  path.join("resources", "app", "package.json"),
  path.join("resources", "app", "bin", "penguin.cmd"),
  path.join("resources", "elevate.exe"),
  "Uninstall CEOBuddy.exe",
];
const missing =
  install.code === 0
    ? required.filter((relative) => !fs.existsSync(path.join(dir, relative)))
    : required.map((relative) => `${relative} (install failed)`);

if (missing.length > 0) {
  console.error(`Missing from the installed tree: ${missing.join(", ")}`);
}
const uninstaller = path.join(dir, "Uninstall CEOBuddy.exe");
const uninstall =
  install.code === 0 && fs.existsSync(uninstaller)
    ? run(uninstaller, ["/S"], UNINSTALL_TIMEOUT_MS)
    : { code: -1, output: "uninstaller never ran" };
console.log(`uninstall exit=${uninstall.code}`);
if (uninstall.output.trim()) console.log(uninstall.output.trim());

const removed = uninstall.code === 0 && waitGone(dir, 60_000);
const left = removed ? [] : residual(dir);
const seconds = ((Date.now() - started) / 1000).toFixed(1);

let failed = false;
for (const [label, ok] of [
  ["install exit code", install.code === 0],
  ["required files present", missing.length === 0],
  ["uninstall exit code", uninstall.code === 0],
  ["install tree removed", removed],
]) {
  console.log(`${ok ? "PASS" : "FAIL"} ${label}`);
  if (!ok) failed = true;
}
if (left.length > 0) {
  console.error(`Residual files under ${dir}:`);
  for (const entry of left) console.error(`  ${entry}`);
}
if (failed || left.length > 0) {
  console.error(`Left the install tree at ${dir} for inspection.`);
  process.exitCode = 1;
} else {
  console.log(`Installed, verified and removed the tree in ${seconds}s.`);
  if (keep) console.log(`Kept the install tree at ${dir}.`);
  else fs.rmSync(dir, { recursive: true, force: true });
}
