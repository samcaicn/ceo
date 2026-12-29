#!/usr/bin/env bash
# End-to-end verification (Playwright + mock LLM): build plugins/core/server/web -> start mock Anthropic SSE ->
# start server (temp data root) -> run Playwright with the requested filters. SKIP_BUILD=1 skips the build.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
DATA="$(mktemp -d)"
MOCK_PORT="${MOCK_PORT:-8931}"
SRV_PORT="${SRV_PORT:-8930}"
# localhost, not 127.0.0.1: since the Workspace-preview split the server canonicalizes the
# App onto localhost and reserves 127.0.0.1 as the preview host, where /api answers 401.
export BASE_URL="http://localhost:$SRV_PORT"
export MOCK_URL="http://127.0.0.1:$MOCK_PORT"

cleanup() {
  [ -n "${MOCK_PID:-}" ] && kill "$MOCK_PID" 2>/dev/null
  [ -n "${SRV_PID:-}" ] && kill "$SRV_PID" 2>/dev/null
  # agent-sag's service is its own process with its own autostart entry; stopping the server
  # leaves it indexing, holding the database open against rm -rf below. Stop the instance this
  # data root registered first.
  if [ -f "$DATA/data/sag/sag-service.json" ]; then
    SAG_PID="$(grep -o '"pid":[0-9]*' "$DATA/data/sag/sag-service.json" | head -1 | cut -d: -f2)"
    if [ -n "$SAG_PID" ]; then
      # The service holds its sqlite database until it has really exited, and a rm that races
      # the close fails with "Device or resource busy" and leaves the temp root behind. It is
      # a native Windows process: give the polite signal a moment, then force it — a msys
      # signal does not reliably reach it, and kill -0 cannot be trusted to report its death.
      kill "$SAG_PID" 2>/dev/null
      sleep 2
      taskkill //PID "$SAG_PID" //F >/dev/null 2>&1
      sleep 1
    fi
  fi
  rm -rf "$DATA"
}
trap cleanup EXIT

if [ "${SKIP_BUILD:-0}" != "1" ]; then
  echo "== build core/server/web =="
  (cd "$ROOT" \
    && pnpm --filter @prismshadow/penguin-core build \
    && pnpm --filter @prismshadow/penguin-server build \
    && pnpm --filter @penguinharness/browser-automation build \
    && pnpm --filter @penguinharness/computer-use build \
    && pnpm --filter @penguinharness/storage build \
    && pnpm --filter @penguinharness/backup build \
    && pnpm --filter @prismshadow/penguin-web build) || { echo "BUILD FAILED"; exit 1; }
fi

# The preinstalled plugins' server modules (the agent browser's among them) load from the builtin
# prefix beside the server's entry, which an installed server ships and this checkout stages.
node "$ROOT/scripts/stage-dev-plugins.mjs" || { echo "STAGING THE BUILTIN PLUGINS FAILED"; exit 1; }

echo "== start mock LLM =="
MOCK_PORT=$MOCK_PORT node "$HERE/mock-llm.mjs" &
MOCK_PID=$!

echo "== start server =="
# PENGUIN_SEED_ADMIN_PASSWORD pins the otherwise-random seeded admin password to the
# constant the specs use (ADMIN_PASSWORD in auth.mjs).
# The mock module loads through a file:// URL, not a bare path: node's ESM loader reads
# "C:\..." as scheme "c:" and refuses it, and Git Bash hands its msys paths straight to
# the native binary.
PENGUIN_HOME="$DATA" PORT=$SRV_PORT HOST=127.0.0.1 PENGUIN_WEB_DB="$DATA/web.db" \
  PENGUIN_WEB_DIST="$ROOT/packages/web/dist" \
  PENGUIN_SEED_ADMIN_PASSWORD=penguin-2026 \
  node --import "file:///$(cygpath -m "$HERE")/mock-penguin-go.mjs" "$ROOT/packages/server/dist/index.js" &
SRV_PID=$!

echo "== wait for server =="
for _ in $(seq 1 40); do
  curl -sf "$BASE_URL/" >/dev/null 2>&1 && break
  sleep 0.5
done

echo "== run playwright =="
cd "$ROOT/packages/web"
npx playwright test -c "$HERE/playwright.config.mjs" "$@"
