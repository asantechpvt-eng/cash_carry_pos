#!/usr/bin/env bash
# Phase 1 (Menu & Settings) test suite for STAGING.
#   HTTP assertions 1-9            -> scripts/phase1-http.mjs
#   SQL assertions 10-12 (+control)-> psql as pos_app against db_staging
# Prereqs: staging stack is up, scripts/seed-staging.sh has been run, and
# migration 003 has been applied to the staging database.
set -uo pipefail
cd "$(dirname "$0")/.."

set -a; . ./.env; set +a
USERS_FILE="$PWD/STAGING_TEST_USERS.txt"
STAGING_DB="${POSTGRES_DB_STAGING:-asantech_pos_staging}"
FAIL=0

echo "== HTTP assertions (against app_staging over the compose network) =="
docker run --rm \
  --network asantech_posnet \
  -v "$PWD/scripts:/src:ro" \
  -v "$USERS_FILE:/run/test-users.txt:ro" \
  -e APP_BASE="http://app_staging:3000" \
  node:20-alpine \
  node /src/phase1-http.mjs /run/test-users.txt || FAIL=1

echo "== SQL assertions (RLS as pos_app on Phase 1 tables) =="
A_TENANT_ID=$(grep '^A_TENANT_ID=' "$USERS_FILE" | cut -d= -f2)
B_TENANT_ID=$(grep '^B_TENANT_ID=' "$USERS_FILE" | cut -d= -f2)

DB_CONTAINER=$(docker ps --format '{{.Names}}' | grep 'db_staging' | head -1)
if [ -z "$DB_CONTAINER" ]; then
  echo "FAIL  db_staging container not found"
  exit 1
fi

sql_as_app() {
  # $1 = tenant id context (or NONE), $2 = SQL
  docker exec -e PGPASSWORD="${POS_APP_PASSWORD}" "$DB_CONTAINER" \
    psql -U pos_app -d "$STAGING_DB" -tAc \
    "BEGIN; SELECT set_config('app.tenant_id', '$1', true); $2; COMMIT;" \
    | grep -xE '[0-9]+' | tail -1
}

COUNT_B=$(sql_as_app "$B_TENANT_ID" "SELECT count(*) FROM menu_items WHERE name LIKE 'P1 %'")
if [ "$COUNT_B" = "0" ]; then
  echo "PASS  10. as pos_app with tenant=B, menu_items returns 0 of A's rows (count=$COUNT_B)"
else
  echo "FAIL  10. tenant=B saw A's menu_items (count=$COUNT_B)"
  FAIL=1
fi

COUNT_A=$(sql_as_app "$A_TENANT_ID" "SELECT count(*) FROM menu_items WHERE name LIKE 'P1 %'")
if [ -n "$COUNT_A" ] && [ "$COUNT_A" -ge 2 ]; then
  echo "PASS  11. control: with tenant=A the Phase 1 items are visible (count=$COUNT_A)"
else
  echo "FAIL  11. control: tenant=A expected >=2 Phase 1 items, got $COUNT_A"
  FAIL=1
fi

COUNT_NONE=$(docker exec -e PGPASSWORD="${POS_APP_PASSWORD}" "$DB_CONTAINER" \
  psql -U pos_app -d "$STAGING_DB" -tAc "SELECT count(*) FROM menu_items;" | tail -1)
if [ "$COUNT_NONE" = "0" ]; then
  echo "PASS  12. with NO tenant context, pos_app sees 0 menu_items (count=$COUNT_NONE)"
else
  echo "FAIL  12. no-context expected 0, got $COUNT_NONE"
  FAIL=1
fi

PRICE=$(sql_as_app "$A_TENANT_ID" "SELECT price_paisa FROM menu_items WHERE name LIKE 'P1 Zinger%' ORDER BY created_at LIMIT 1")
if [ "$PRICE" = "38050" ]; then
  echo "PASS  13. SQL check: P1 Zinger price_paisa is exactly 38050 (count=$PRICE)"
else
  echo "FAIL  13. SQL check: expected price_paisa 38050, got $PRICE"
  FAIL=1
fi

if [ "$FAIL" = "0" ]; then
  echo "== PHASE 1 SUITE: ALL PASSED =="
else
  echo "== PHASE 1 SUITE: FAILURES PRESENT =="
fi
exit $FAIL
