#!/usr/bin/env bash
# Reproduce the desktop smoke test locally (Linux/macOS) against the Next
# standalone build + the 8vance mock. Never touches a real 8vance host.
#
#   desktop/smoke/run-local.sh
#
# Env overrides: FT_PORT (3490), MOCK_PORT (4010), KEEP_TMP=1 (keep temp dir).
# RUN_BOB=1: realistic ecosystem dry-run instead (MOCK_SCENARIO=bob, @bob spec,
# feedback forwarded to the mock acting as the central web instance).
# Steps: mock → fresh DB from desktop/template.db → first-run admin bootstrap →
# server → @phase1 → restart server (same DB + keys) → @phase2 → cleanup.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
STANDALONE="$ROOT/.next/standalone"
FT_PORT="${FT_PORT:-3490}"
MOCK_PORT="${MOCK_PORT:-4010}"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/ft-smoke.XXXXXX")"
MOCK_PID=""
SERVER_PID=""

log() { printf '\n[run-local] %s\n' "$*"; }

cleanup() {
  local rc=$?
  for pid in "$SERVER_PID" "$MOCK_PID"; do
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
      wait "$pid" 2>/dev/null || true
    fi
  done
  if [ "$rc" -ne 0 ]; then
    log "FAILED (rc=$rc). Logs: $TMP/mock.log $TMP/server-1.log $TMP/server-2.log"
  elif [ "${KEEP_TMP:-0}" != "1" ]; then
    rm -rf "$TMP"
  fi
  exit "$rc"
}
trap cleanup EXIT INT TERM

# (node instead of bash /dev/tcp: a filtered loopback can hang that connect)
port_busy() {
  node -e 'const s=require("net").connect(+process.argv[1],"127.0.0.1");
    s.setTimeout(1500);s.on("connect",()=>process.exit(0));
    s.on("error",()=>process.exit(1));s.on("timeout",()=>process.exit(1));' "$1"
}
for p in "$FT_PORT" "$MOCK_PORT"; do
  if port_busy "$p"; then echo "port $p is already in use" >&2; exit 1; fi
done

wait_http() { # url, seconds
  local url="$1" deadline=$((SECONDS + $2))
  while [ "$SECONDS" -lt "$deadline" ]; do
    if curl -fsS -m 2 -o /dev/null "$url" 2>/dev/null; then return 0; fi
    sleep 0.5
  done
  echo "timeout waiting for $url" >&2
  return 1
}

# --- 0. standalone build present + static assets copied ----------------------
if [ ! -f "$STANDALONE/server.js" ] || [ ! -f "$STANDALONE/.next/BUILD_ID" ] \
  || ! cmp -s "$ROOT/.next/BUILD_ID" "$STANDALONE/.next/BUILD_ID"; then
  log "standalone build missing/stale → npm run build"
  DATABASE_URL=file:./prisma/ci.db \
  ENCRYPTION_KEY=ZGVza3RvcC1jaS1kdW1teS1rZXktMzItYnl0ZXMhISE= \
  AUTH_SECRET=desktop-ci-dummy-auth-secret-not-a-real-value \
  STRIPE_SECRET_KEY=sk_test_placeholder \
  STRIPE_WEBHOOK_SECRET=whsec_placeholder \
    npm run build
fi
if [ ! -d "$STANDALONE/.next/static" ]; then
  log "copying .next/static into standalone"
  cp -R "$ROOT/.next/static" "$STANDALONE/.next/static"
fi
if [ ! -d "$STANDALONE/public" ]; then
  log "copying public/ into standalone"
  cp -R "$ROOT/public" "$STANDALONE/public"
fi

# --- 1. mock ------------------------------------------------------------------
log "starting mock-8vance on :$MOCK_PORT"
MOCK_SCENARIO="$([ "${RUN_BOB:-0}" = 1 ] && echo bob || echo default)" PORT="$MOCK_PORT" node "$ROOT/desktop/smoke/mock-8vance.mjs" >"$TMP/mock.log" 2>&1 &
MOCK_PID=$!
wait_http "http://127.0.0.1:$MOCK_PORT/__mock/health" 15

# --- 2. fresh DB + keys ---------------------------------------------------------
cp "$ROOT/desktop/template.db" "$TMP/findtalent.db"
export NODE_ENV=production
export HOSTNAME=127.0.0.1
export PORT="$FT_PORT"
export DATABASE_URL="file:$TMP/findtalent.db"
export NEXTAUTH_URL="http://127.0.0.1:$FT_PORT"
ENCRYPTION_KEY="$(node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("base64"))')"
AUTH_SECRET="$(node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("base64"))')"
export ENCRYPTION_KEY AUTH_SECRET
export CRON_SECRET=x
export CANDIDATE_INTAKE=true

# --- 3. first-run admin -----------------------------------------------------------
log "bootstrapping first-run admin"
(cd "$STANDALONE" && FT_FIRST_RUN_FILE="$TMP/FIRST-RUN-LOGIN.txt" node "$ROOT/scripts/desktop-bootstrap.js")
FT_ADMIN_EMAIL="$(sed -n 's/^Email:[[:space:]]*//p' "$TMP/FIRST-RUN-LOGIN.txt" | head -1)"
FT_ADMIN_PASSWORD="$(sed -n 's/^Password:[[:space:]]*//p' "$TMP/FIRST-RUN-LOGIN.txt" | head -1)"
[ -n "$FT_ADMIN_EMAIL" ] && [ -n "$FT_ADMIN_PASSWORD" ] || { echo "could not parse first-run login" >&2; exit 1; }
echo "admin: $FT_ADMIN_EMAIL (password parsed, not shown)"
export FT_ADMIN_EMAIL FT_ADMIN_PASSWORD
export FT_BASE_URL="http://127.0.0.1:$FT_PORT"
export FT_MOCK_URL="http://127.0.0.1:$MOCK_PORT/public/v1"
export FT_SMOKE_STATE_FILE="$TMP/smoke-state.json"
OUT="${FT_SMOKE_OUT:-$TMP/test-results}"

start_server() { # log-suffix
  log "starting server (run $1) on :$FT_PORT"
  (cd "$STANDALONE" && exec node server.js) >"$TMP/server-$1.log" 2>&1 &
  SERVER_PID=$!
  wait_http "$FT_BASE_URL/api/health" 90
}
stop_server() {
  log "stopping server pid $SERVER_PID"
  kill "$SERVER_PID" 2>/dev/null || true
  wait "$SERVER_PID" 2>/dev/null || true
  SERVER_PID=""
}

PW="$ROOT/node_modules/.bin/playwright"
CFG="$ROOT/desktop/smoke/playwright.config.mjs"

if [ "${RUN_BOB:-0}" = 1 ]; then
  export FINDTALENT_DESKTOP=1 FEEDBACK_CENTRAL_URL="http://127.0.0.1:$MOCK_PORT" FT_EXPECT_CENTRAL_FEEDBACK=1
  start_server bob
  log "bob dry-run"
  FT_SMOKE_OUT="$OUT/bob" "$PW" test -c "$CFG" --grep @bob
  log "mock request summary:"
  curl -fsS "http://127.0.0.1:$MOCK_PORT/__mock/stats"; echo
  log "PASS (bob dry-run) — screenshots in $OUT/bob"
  exit 0
fi

# --- 4. phase 1 ---------------------------------------------------------------------
start_server 1
log "phase 1"
FT_SMOKE_OUT="$OUT/phase1" "$PW" test -c "$CFG" --grep @phase1

# --- 5. restart with the same DB + keys, phase 2 --------------------------------------
stop_server
start_server 2
log "phase 2"
FT_SMOKE_OUT="$OUT/phase2" "$PW" test -c "$CFG" --grep @phase2

log "mock request summary:"
curl -fsS "http://127.0.0.1:$MOCK_PORT/__mock/stats"; echo
log "PASS (phase1 + phase2)"
