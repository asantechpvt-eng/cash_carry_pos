#!/usr/bin/env bash
# Demo Cash & Carry nightly reset (owner Dec 21, 2026).
#
# Re-runs the idempotent demo seed: deletes ONLY the demo tenant
# (slug demo-retail) and rebuilds it with fresh sample data, so
# every morning's visitor gets the same clean demo. The seed runs
# in one transaction — a failure leaves yesterday's demo untouched.
#
# Install (coordinator, on the VPS after deploy):
#   cp scripts/reset-demo-retail.sh /opt/demo-retail-pos/
#   chmod +x /opt/demo-retail-pos/reset-demo-retail.sh
#   # root crontab — 04:30 PKT nightly (server TZ is PKT; verify
#   # with `date` first, and keep it away from the 03:00 backup):
#   30 4 * * * /opt/demo-retail-pos/reset-demo-retail.sh >> /var/log/demo-retail-reset.log 2>&1
#
# Required env (from /opt/demo-retail-pos/.env, root-only 600):
#   DEMO_SEED_DATABASE_URL — superuser/pos-role URL for the DEMO
#   database only (asantech_pos_demo_cashcarry). The seed script
#   itself refuses a database whose name does not contain "demo".
set -euo pipefail

cd "$(dirname "$0")"

# One reset at a time; a second invocation exits quietly.
exec 9>/tmp/demo-retail-reset.lock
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

echo "$(date -Is) demo reset starting"
DATABASE_URL="$DEMO_SEED_DATABASE_URL" \
DEMO_SEED_CONFIRM=demo-retail \
  node scripts/seed-demo-retail.mjs
echo "$(date -Is) demo reset done"
