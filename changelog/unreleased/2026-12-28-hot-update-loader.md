# Hot update loader for the desktop shell

- **Date:** 2026-12-28
- **Type:** feature
- **Scope:** `desktop`

[中文](2026-12-28-hot-update-loader.zh.md)

The desktop shell can now apply front-end hot updates without reinstalling the whole app. A small, signed manifest describes a `web-dist` archive; the shell downloads it, verifies the digest and signature, and swaps it into place for the next launch.

## What changed

- New `src/hot-update.ts`: manifest parsing/validation, Ed25519 verification over the SHA-256 of the manifest text with the `sig` field removed (same convention as the `ceobuddy` kernel client), semver comparison, dependency-free `tar.gz` extraction with path-traversal rejection, and a staging layout (`hot/staging` → `hot/current`, previous copy kept at `hot/previous`) guarded by `hot-state.json`.
- `main.ts` mounts `hot/current/web-dist` over the packaged web assets on startup; an explicit `PENGUIN_WEB_DIST` still wins.
- `updater.ts` silently checks `${feed}/hot/stable.json` after each update check, but only when the active feed origin is the CEOBuddy update service and `PENGUIN_HOT_PUBLIC_KEY` is set.
- The companion worker exposes `/hot/<channel>.json`, proxying the release manifest asset and inlining its `.sig`.

## Migration

No action for existing installs. Hot updates only activate once the release pipeline publishes a signed `ceobuddy-hot-manifest-<version>.json` asset and the build injects `PENGUIN_HOT_PUBLIC_KEY`.
