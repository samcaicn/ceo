import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { parse } from "yaml";
import signatures from "../build/verify-windows-signature.cjs";

const pkgDir = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);
const builderRequire = createRequire(require.resolve("electron-builder"));
const { buildBlockMap } = builderRequire("app-builder-lib/out/targets/blockmap/blockmap.js");

// Versioned installer name (electron-builder artifactName): ceobuddy-desktop-<version>-win-<arch>.exe
const INSTALLER_PATTERN = /^ceobuddy-desktop-.+-win-(x64|arm64)\.exe$/;

/**
 * The one Windows installer in `outDir`; versioned names mean it is found, not hardcoded.
 * An absent installer falls back to the name the package version predicts, so the missing
 * artifact is reported by its own name rather than as an empty directory.
 */
async function findInstaller(outDir, expectedName) {
  const matches = (await readdir(outDir)).filter((name) => INSTALLER_PATTERN.test(name)).sort();
  if (matches.length > 1) {
    throw new Error(`Ambiguous Windows installers under ${outDir}: ${matches.join(", ")}`);
  }
  return matches[0] ?? expectedName;
}

/** The release gate: signed final artifacts, and update metadata bound to their bytes. */
export async function verifyWindowsArtifacts(
  outDir = path.join(pkgDir, "out"),
  { requireSigning = process.env.EVSIGN_REQUIRE === "true" } = {},
) {
  outDir = path.resolve(outDir);
  const pkg = JSON.parse(await readFile(path.join(pkgDir, "package.json"), "utf8"));
  const installerName = await findInstaller(outDir, `ceobuddy-desktop-${pkg.version}-win-x64.exe`);
  const SIGNED = [installerName, "win-unpacked/CEOBuddy.exe", "win-unpacked/resources/elevate.exe"];
  const REQUIRED = [
    ...SIGNED,
    `${installerName}.blockmap`,
    "latest.yml",
    // electron-updater reads the client's cache directory name from it.
    "win-unpacked/resources/app-update.yml",
  ];

  for (const relative of REQUIRED) {
    const file = await stat(path.join(outDir, relative)).catch(() => null);
    if (!file?.isFile()) throw new Error(`Missing Windows artifact: ${relative}`);
  }
  const reports = SIGNED.map((relative) =>
    signatures.verifyWindowsSignature(path.join(outDir, relative), {
      allowUnsigned: !requireSigning,
    }),
  );

  const installer = path.join(outDir, installerName);
  const metadata = parse(await readFile(path.join(outDir, "latest.yml"), "utf8"));
  assert.equal(metadata?.version, pkg.version, "latest.yml version");
  assert.equal(metadata?.path, installerName, "latest.yml path");
  assert.ok(Array.isArray(metadata?.files) && metadata.files.length === 1, "latest.yml file count");
  assert.equal(metadata.files[0]?.url, installerName, "latest.yml file URL");

  const scratch = await mkdtemp(path.join(os.tmpdir(), "ceobuddy-update-blockmap-"));
  try {
    const rebuilt = path.join(scratch, "installer.blockmap");
    // An explicit output path keeps blockmap generation from appending to the signed bytes.
    const { sha512, size } = await buildBlockMap(installer, "gzip", rebuilt);
    assert.equal(metadata.sha512, sha512, "latest.yml SHA-512");
    assert.equal(metadata.files[0].sha512, sha512, "latest.yml file SHA-512");
    assert.equal(metadata.files[0].size, size, "latest.yml file size");
    assert.deepEqual(
      JSON.parse(gunzipSync(await readFile(`${installer}.blockmap`)).toString("utf8")),
      JSON.parse(gunzipSync(await readFile(rebuilt)).toString("utf8")),
      "blockmap must describe the final installer bytes",
    );
    return {
      installer,
      version: metadata.version,
      sha512,
      size,
      blockmap: "matched",
      reports,
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(await verifyWindowsArtifacts(process.argv[2]), null, 2));
}
