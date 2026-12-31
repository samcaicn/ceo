# Company mode by default, Settings naming, and the CEOBuddy brand surface

- **Date:** 2026-12-28
- **Type:** feature
- **Scope:** `web`, `desktop`, `ui`, `organization`, `assets`

[中文版](2026-12-28-company-default-and-brand-surface.zh.md)

A fresh install now opens in company mode, the former development mode is named Settings, and the product surface carries the CEOBuddy identity end to end: a new briefcase mark replaces the penguin everywhere an icon is drawn, and the GitHub and penguin entries that used to sit in the menus, dialogs and command palette are gone.

## Work mode

- Company mode is the default. `initialWorkMode` treats only an explicit stored `"dev"` as development; an absent, unrecognized or throwing storage read lands on company, and `effectiveWorkMode` still settles to development while company mode is unavailable (the admin master switch or the user's own switch off).
- A company preference the server cannot honour is settled inside `applyPrefs`, so the mirror and the stored copy are written once instead of being adopted and written back a line later.
- The switch in the sidebar lists the contributed modes first — company on the left — and appends Settings; its labels are 公司 | 配置 in Chinese and Company | Settings in English.

## Brand surface

- The logo is a briefcase mark on a navy gradient tile, shipped as `packages/web/public/ceobuddy-logo.svg` (favicon, login page and the about dialog) and rendered by `packages/desktop/scripts/render-icon.mjs` into the nine committed desktop masters: the window icons, the macOS safe-area master, the Linux set and the tray images. The macOS tray template stays a pure-black silhouette with enough ink coverage to read in the menu bar.
- The PWA manifest's launcher label (`short_name`) is `CEOBuddy`, not `Penguin`.
- Press-kit icons follow the same mark (`assets/logo/ceobuddy-icon*`); the horizontal lockups are unchanged because their font source is not vendored.

## Removed surfaces

- Desktop: the Help menu (docs and repository), the dock menu's Project on GitHub item, and the updater's Open Releases button. The GitHub release feed remains the update source.
- Web: the command palette's Project on GitHub entry, and the homepage/repository/release-notes links in the about and update dialogs.
- Report copy in `ui`/`web` no longer names GitHub as the place to file a defect.
