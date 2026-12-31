# The desktop updater speaks to the CEOBuddy update service first

- **Date:** 2026-12-28
- **Type:** feature
- **Scope:** `desktop`

[中文版](2026-12-28-update-service-default-feed.zh.md)

Automatic updates now come from the CEOBuddy update service (a Cloudflare Pages worker) before any other source. The service resolves GitHub Actions artifacts and asset-only Releases to direct download links, so the desktop client never depends on github.com reachability for the package itself.

## What changed

- The default feed is the Pages origin `https://ceobuddy-update.pages.dev`, with a custom domain as fallback (`CEOBUDDY_UPDATE_FEED_FALLBACK`). If the primary origin does not answer `/healthz`, the two swap roles; if neither answers, the updater falls back to the previous GitHub/OSS speed test.
- The check keeps its existing behavior: silent automatic checks on the same schedule, manual checks that report every outcome, and the same fallback/retry mechanics when a download fails.
- The upstream GitHub/OSS selection is untouched and remains the last-resort path.

## Migration

No action is needed. Installations pick up the new feed on their next update check; deployments can override either origin with `CEOBUDDY_UPDATE_FEED_PRIMARY` / `CEOBUDDY_UPDATE_FEED_FALLBACK`.
