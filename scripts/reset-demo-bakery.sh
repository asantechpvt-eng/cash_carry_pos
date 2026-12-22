#!/usr/bin/env bash
# Demo Bakery nightly reset (owner Dec 22, 2026).
#
# demo1 is a proper owner with FULL access — nothing tenant-side
# is blocked in demo mode. This reset is the ONLY protection: it
# re-runs the idempotent demo seed, which deletes ONLY the demo
# tenant (slug demo-bakery, cascade — prospect-created users and
# data go with it) and rebuilds the fresh sample demo with the
# demo1 login restored from env credentials. The seed runs in one
# transaction — a failure leaves yesterday's demo untouched.
#
# Install (coordinator, on the VPS after deploy):
#   cp scripts/reset-demo-bakery.sh /opt/demo-bakery-pos/
#   chmod +x /opt/demo-bakery-pos/reset-demo-bakery.sh
#   # root crontab — 05:00 PKT nightly (server TZ is PKT; verify
#   # with `date` first, and keep it away from the 03:00 backup
#   # and the 04:00/04:30 demo resets):
#   0 5 * * * flock -n /var/lock/demo-bakery-reset.lock /opt/demo-bakery-pos/reset-demo-bakery.sh >> /var/log/demo-bakery-reset.log 2>&1
#
# Required env (from /opt/demo-bakery-pos/.env, root-only 600):
#   DEMO_SEED_DATABASE_URL — superuser/pos-role URL for the DEMO
#     database only (asantech_pos_demo_bakery). The seed script
#     itself refuses a database whose name does not contain "demo".
#   DEMO_OWNER_PASSWORD / DEMO_PIN — owner-chosen demo1
#     credentials (env only, never in git; the seed refuses to
#     run without them).
# Optional: DEMO_APP_CONTAINER (default
# demo-bakery-pos-demo-bakery-app-1) — used when the host tree
# has no node_modules: the seed then runs inside the app
# container, whose image carries bcryptjs/pg.
set -euo pipefail

cd "$(dirname "$0")"

# One reset at a time; a second invocation exits quietly.
exec 9>/tmp/demo-bakery-reset.lock
if ! flock -n 9; then
  echo "$(date -Is) demo reset already running — skipping"
  exit 0
fi

if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
fi

: "${DEMO_SEED_DATABASE_URL:?Set DEMO_SEED_DATABASE_URL in .env (demo database only)}"
: "${DEMO_OWNER_PASSWORD:?Set DEMO_OWNER_PASSWORD in .env (owner-chosen, root-only)}"
: "${DEMO_PIN:?Set DEMO_PIN in .env (owner-chosen, root-only)}"

# Seed path: tree root (script copied beside the tree) or the
# scripts/ dir itself (run in place from a checkout).
if [ -f scripts/seed-demo-bakery.mjs ]; then
  SEED=scripts/seed-demo-bakery.mjs
elif [ -f seed-demo-bakery.mjs ]; then
  SEED=seed-demo-bakery.mjs
else
  echo "$(date -Is) demo reset FAILED: seed-demo-bakery.mjs not found" >&2
  exit 1
fi

export DATABASE_URL="$DEMO_SEED_DATABASE_URL"
export DEMO_SEED_CONFIRM=demo-bakery
export DEMO_OWNER_PASSWORD DEMO_PIN

echo "$(date -Is) demo reset starting"
if command -v node >/dev/null 2>&1 \
   && [ -d node_modules/bcryptjs ] && [ -d node_modules/pg ]; then
  node "$SEED"
else
  # Host tree without deps: run the seed inside the app container
  # (env passed through by name, never as argv values).
  CONTAINER="${DEMO_APP_CONTAINER:-demo-bakery-pos-demo-bakery-app-1}"
  docker exec -i -w /repo \
    -e DATABASE_URL -e DEMO_SEED_CONFIRM \
    -e DEMO_OWNER_PASSWORD -e DEMO_PIN \
    "$CONTAINER" node --input-type=module - < "$SEED"
fi
echo "$(date -Is) demo reset done"
