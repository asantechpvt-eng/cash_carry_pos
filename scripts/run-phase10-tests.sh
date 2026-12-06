#!/usr/bin/env bash
# Phase 10 acceptance suite (STAGING ONLY): Payroll/HR (M14),
# Loyalty & Coupons (M15), Platform Admin (M16).
#
# Payroll fixture: Rs 30,000 salary, basis 30, 2 absent -> deduction
# exactly 200,000; net 2,755,000; finalize posts Dr 5300 / Cr 2040.
# Loyalty: the Rs 602 order earns exactly 6 points; redeem/refund/
# void/offline all move the ledger exactly. Coupons: every refusal
# its own code; the Discount Report identity survives. Platform:
# tenant C onboarded ENTIRELY via the platform API, suspended and
# reactivated, with both session types refused by the other's door.
#
# Its own fixture branch, dedicated employee user + platform admin
# (seeded per run; credentials only in the mode-600 users file).
#
# Run from the repo root ON THE SERVER. Passwords come from the
# environment / the server env file, never from this script.
set -euo pipefail
cd "$(dirname "$0")/.."

USERS_FILE="${STAGING_USERS_FILE:-/opt/asantech-pos/STAGING_TEST_USERS.txt}"
ENV_FILE="${SERVER_ENV_FILE:-/opt/asantech-pos/.env}"
APP_CONTAINER="${APP_CONTAINER_STAGING:-asantech-pos-app_staging-1}"
DB_CONTAINER="${DB_CONTAINER_STAGING:-asantech-pos-db_staging-1}"
NETWORK="${COMPOSE_NETWORK:-asantech_posnet}"
NODE_IMAGE="${NODE_IMAGE:-node:20-alpine}"

fail() { echo "FAIL  $*" >&2; exit 1; }
get_kv() { grep -E "^$1=" "$2" | tail -1 | cut -d= -f2-; }

[ -f "$USERS_FILE" ] || fail "staging users file not found: $USERS_FILE"
[ -f "$ENV_FILE" ] || fail "server env file not found: $ENV_FILE"
POS_APP_PASSWORD="$(get_kv POS_APP_PASSWORD "$ENV_FILE")"
[ -n "$POS_APP_PASSWORD" ] || fail "POS_APP_PASSWORD missing from $ENV_FILE"
PGUSER_NAME="$(get_kv POSTGRES_USER "$ENV_FILE")"; PGUSER_NAME="${PGUSER_NAME:-pos}"
STAGING_DB="$(get_kv POSTGRES_DB_STAGING "$ENV_FILE")"; STAGING_DB="${STAGING_DB:-asantech_pos_staging}"

psql_app() {
  docker exec -e PGPASSWORD="$POS_APP_PASSWORD" "$DB_CONTAINER" \
    psql -U pos_app -d "$STAGING_DB" -v ON_ERROR_STOP=1 "$@"
}
psql_admin() {
  docker exec "$DB_CONTAINER" psql -U "$PGUSER_NAME" -d "$STAGING_DB" -v ON_ERROR_STOP=1 "$@"
}

A_ID="$(get_kv A_TENANT_ID "$USERS_FILE")"
B_ID="$(get_kv B_TENANT_ID "$USERS_FILE")"
[ -n "$A_ID" ] && [ -n "$B_ID" ] || fail "tenant ids missing from $USERS_FILE"

# --- 0. Fixture branch for tenant A (unique code per run, plain
#        INSERT — the pattern the Phase 9 runner established) --------
RUN_TS="$(date +%H%M%S)"
BRANCH_ID="$(psql_admin -tA -c "
  INSERT INTO branches (tenant_id, name, code)
  VALUES ('$A_ID', 'Phase 10 Fixture Branch $RUN_TS', 'P10-$RUN_TS')
  RETURNING id;" | grep -E '^[0-9a-f-]{36}$' | head -1)"
[ -n "$BRANCH_ID" ] || fail "could not create the fixture branch"
echo "fixture branch: $BRANCH_ID"

# --- 1. Seeds: dedicated employee user + the first platform admin ---
# (Same container pattern as the Phase 9 seed: scripts copied into a
# work dir, pg + bcryptjs installed THERE — ESM ignores NODE_PATH.
# The fragment file is bind-mounted; the employee seed writes it,
# the platform seed appends.)
POSTGRES_PASSWORD="$(get_kv POSTGRES_PASSWORD "$ENV_FILE")"
[ -n "$POSTGRES_PASSWORD" ] || fail "POSTGRES_PASSWORD missing from $ENV_FILE"
SEED_DB_URL="postgres://${PGUSER_NAME}:${POSTGRES_PASSWORD}@db_staging:5432/${STAGING_DB}"
FRAGMENT="$(mktemp)"
COMBINED="$(mktemp)"
HTTP_LOG="$(mktemp)"
SQL_LOG="$(mktemp)"
trap 'rm -f "$FRAGMENT" "$COMBINED" "$HTTP_LOG" "$SQL_LOG"' EXIT
docker run --rm --network "$NETWORK" \
  -v "$PWD/scripts:/src:ro" -v "$FRAGMENT:/out/frag.txt" \
  -e DATABASE_URL="$SEED_DB_URL" -e A_TENANT_ID="$A_ID" -e FRAGMENT_FILE=/out/frag.txt \
  "$NODE_IMAGE" \
  sh -c "cp -r /src /tmp/work && cd /tmp/work && npm install --no-save --no-audit --no-fund pg bcryptjs >/dev/null 2>&1 && node phase10-seed.mjs" \
  || fail "phase10 seed failed"
grep -qE '^P10_EMP1_ID=' "$FRAGMENT" || fail "seed fragment missing the employee"
docker run --rm --network "$NETWORK" \
  -v "$PWD/scripts:/src:ro" -v "$FRAGMENT:/out/frag.txt" \
  -e DATABASE_URL="$SEED_DB_URL" -e FRAGMENT_FILE=/out/frag.txt \
  "$NODE_IMAGE" \
  sh -c "cp -r /src /tmp/work && cd /tmp/work && npm install --no-save --no-audit --no-fund pg bcryptjs >/dev/null 2>&1 && node phase10-platform-seed.mjs" \
  || fail "phase10 platform seed failed"
grep -qE '^PLATFORM_EMAIL=' "$FRAGMENT" || fail "seed fragment missing the platform admin"

# --- 2. Combined users file ------------------------------------------
cat "$USERS_FILE" > "$COMBINED"
echo "P10_BRANCH_ID=$BRANCH_ID" >> "$COMBINED"
cat "$FRAGMENT" >> "$COMBINED"
chmod 600 "$COMBINED"

# --- 3. HTTP acceptance ----------------------------------------------
docker run --rm --network "$NETWORK" -v "$PWD":/repo -v "$COMBINED":/tmp/users.txt:ro \
  -w /repo -e APP_BASE="http://app_staging:3000" "$NODE_IMAGE" \
  node scripts/phase10-http.mjs /tmp/users.txt | tee "$HTTP_LOG"
grep -q "PHASE10_HTTP_ALL_PASSED" "$HTTP_LOG" || fail "phase10 HTTP suite reported failures"

kv() { grep -E "^RESULT $1=" "$HTTP_LOG" | tail -1 | cut -d= -f2-; }
SHEET_ID="$(kv SHEET_ID)"; JOURNAL_ENTRY_ID="$(kv JOURNAL_ENTRY_ID)"
LC_ID="$(kv LC_ID)"; C_ID="$(kv C_TENANT_ID)"
[ -n "$SHEET_ID" ] && [ -n "$JOURNAL_ENTRY_ID" ] && [ -n "$LC_ID" ] && [ -n "$C_ID" ] \
  || fail "missing RESULT ids from the HTTP suite"

# --- 4. SQL assertions ------------------------------------------------
docker exec -i -e PGPASSWORD="$POS_APP_PASSWORD" "$DB_CONTAINER" \
  psql -tA -U pos_app -d "$STAGING_DB" -v ON_ERROR_STOP=0 \
  -v tenant_a="$A_ID" -v tenant_b="$B_ID" -v tenant_c="$C_ID" \
  -v sheet_id="$SHEET_ID" -v journal_entry_id="$JOURNAL_ENTRY_ID" \
  -v lc_id="$LC_ID" -v branch_id="$BRANCH_ID" \
  < scripts/phase10-sql.sql | tee "$SQL_LOG"
if grep -qE 'S FAIL|ERROR:' "$SQL_LOG"; then
  echo "PHASE 10 SQL FAILED"; exit 1
fi
SQL_N=$(grep -cE 'S PASS' "$SQL_LOG")
echo "SQL assertions passed: $SQL_N"
[ "$SQL_N" = "8" ] || { echo "PHASE 10 SQL FAILED (expected 8 assertions, got $SQL_N)"; exit 1; }

assert_eq() { # label actual expected
  if [ "$2" = "$3" ]; then echo "PASS  $1 ($2)"; else fail "$1 — got '$2', want '$3'"; fi
}

# --- 5. platform_admins is unreachable for the app role ---------------
if docker exec -e PGPASSWORD="$POS_APP_PASSWORD" "$DB_CONTAINER" \
     psql -U pos_app -d "$STAGING_DB" -c "SELECT COUNT(*) FROM platform_admins" \
     >/dev/null 2>&1; then
  fail "pos_app could read platform_admins — the platform store must stay unreachable"
else
  echo "PASS  sql: pos_app is DENIED on platform_admins (platform data only via SECURITY DEFINER fns)"
fi
# ...and the definer lookup behaves: the seeded admin is found,
# an unknown email finds nothing (password compare happens in-app).
LOOKUP_OK="$(docker exec -e PGPASSWORD="$POS_APP_PASSWORD" "$DB_CONTAINER" \
  psql -U pos_app -d "$STAGING_DB" -tA -c "
  SELECT (SELECT count(*) FROM platform_lookup('platform@phase10.test')),
         (SELECT count(*) FROM platform_lookup('nobody@nowhere.test'));")"
assert_eq "platform_lookup finds the admin; unknown email finds nothing" \
  "$(echo "$LOOKUP_OK" | tr -d ' ')" "1|0"
# auth_lookup now reports tenant status (suspension check path).
STATUS_OK="$(docker exec -e PGPASSWORD="$POS_APP_PASSWORD" "$DB_CONTAINER" \
  psql -U pos_app -d "$STAGING_DB" -tA -c "
  SELECT tenant_status FROM auth_lookup('$(get_kv A_EMAIL "$USERS_FILE")');")"
assert_eq "auth_lookup reports tenant A status active" \
  "$(echo "$STATUS_OK" | tr -d ' ')" "active"

echo "PHASE10_SUITE_DONE"
