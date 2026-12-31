/**
 * Where hot-update manifests live (design document §5.4 / §9-B5).
 *
 * Layout on the feed host:
 *   <feed>/<version>/version.json
 *   <feed>/<version>/assets/**      (mirrors the H5 build tree)
 *
 * The app derives its own manifest URL from this prefix plus the running version, so every
 * release checks its matching feed entry with zero configuration. `VITE_UPDATE_MANIFEST`
 * remains an explicit override for staging feeds or an emergency host switch, and an empty
 * value disables the check entirely (used by tests and offline demos).
 */
export const UPDATE_FEED = "https://ceobuddy-updates.pages.dev/ceobuddy";
