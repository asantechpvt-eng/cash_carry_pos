#!/usr/bin/env bash
# Phase 7 (Inventory, M10) test suite for STAGING.
#   Setup -> fresh fixture branch for tenant A (psql, superuser)
#   HTTP  -> scripts/phase7-http.mjs under tsx (it drives the REAL
#            offline outbox + billing engine for the sync-path sale):
#            recipes/coverage, purchases, the Rs 602 sale, variant
#            override, deal components, unmapped flagging, offline
#            deduction + replay, wastage, refund reversal, COGS,
#            low-stock (+ home badge), count -> variance, isolation.
#   SQL   -> scripts/phase7-sql.sql as pos_app under RLS (ledger sums,
#            deduction/reversal symmetry, value integrity, isolation).
# Prereqs: staging stack up with migration 008 applied + app rebuilt,
# scripts/seed-staging.sh has been run.
set -uo pipefail
cd "$(dirname "$0")/.."

set -a; . ./.env; set +a
USERS_FILE="$PWD/STAGING_TEST_USERS.txt"
STAGING_DB="${POSTGRES_DB_STAGING:-asantech_pos_staging}"
PGUSER="${POSTGRES_USER:-pos}"
FAIL=0

A_TENANT_ID=$(grep '^A_TENANT_ID=' "$USERS_FILE" | cut -d= -f2)
B_TENANT_ID=$(grep '^B_TENANT_ID=' "$USERS_FILE" | cut -d= -f2)

DB_CONTAINER=$(docker ps --format '{{.Names}}' | grep 'db_staging' | head -1)
if [ -z "$DB_CONTAINER" ]; then
  echo "FAIL  db_staging container not found"
  exit 1
fi

sql_super() {
  docker exec "$DB_CONTAINER" psql -q -U "$PGUSER" -d "$STAGING_DB" -tAc "$1" | tail -1
}

echo "== Setup: fixture branch for tenant A =="
RUN_TS=$(date +%s)
P7_BRANCH_ID=$(sql_super "INSERT INTO branches (tenant_id, name, code) VALUES ('$A_TENANT_ID', 'P7 Branch $RUN_TS', 'P7-$RUN_TS') RETURNING id")
if [ -z "$P7_BRANCH_ID" ]; then
  echo "FAIL  could not create the fixture branch"
  exit 1
fi
echo "fixture branch: $P7_BRANCH_ID"

COMBINED=$(mktemp)
cat "$USERS_FILE" > "$COMBINED"
echo "P7_BRANCH_ID=$P7_BRANCH_ID" >> "$COMBINED"
chmod 600 "$COMBINED"

echo "== HTTP assertions (recipes, sales deduction, offline sync, variance, COGS) =="
HTTP_OUT=$(mktemp)
docker run --rm \
  --network asantech_posnet \
  -v "$PWD/scripts:/src:ro" \
  -v "$PWD/apps/app/lib:/applib:ro" \
  -v "$PWD/packages/billing/src:/billinglib:ro" \
  -v "$COMBINED:/run/test-users.txt:ro" \
  --env-file "$COMBINED" \
  -e APP_BASE="http://app_staging:3000" \
  -e P7_BRANCH_ID="$P7_BRANCH_ID" \
  node:20-alpine \
  sh -c "cd /tmp && npm install --no-save --no-audit --no-fund tsx >/dev/null 2>&1 && /tmp/node_modules/.bin/tsx /src/phase7-http.mjs /run/test-users.txt" \
  | tee "$HTTP_OUT" || FAIL=1
if [ ! -s "$HTTP_OUT" ]; then
  echo "FAIL  phase7 HTTP suite produced no output"
  FAIL=1
fi

get_result() { grep "^RESULT $1=" "$HTTP_OUT" | tail -1 | cut -d= -f2; }
SALE1_ID=$(get_result SALE1_ID)
MYSTERY_ORDER_ID=$(get_result MYSTERY_ORDER_ID)
MYSTERY_ITEM_ID=$(get_result MYSTERY_ITEM_ID)
OFFLINE_ORDER_ID=$(get_result OFFLINE_ORDER_ID)
VOIDED_ORDER_ID=$(get_result VOIDED_ORDER_ID)
COUNT_ID=$(get_result COUNT_ID)
BUN_ID=$(get_result BUN_ID)
CHICKEN_ID=$(get_result CHICKEN_ID)
MILK_ID=$(get_result MILK_ID)
MANGO_ID=$(get_result MANGO_ID)
POTATO_ID=$(get_result POTATO_ID)
FRIES_ID=$(get_result FRIES_ID)
rm -f "$HTTP_OUT"

for v in SALE1_ID MYSTERY_ORDER_ID OFFLINE_ORDER_ID VOIDED_ORDER_ID COUNT_ID BUN_ID CHICKEN_ID; do
  if [ -z "${!v}" ]; then
    echo "FAIL  HTTP suite did not report $v — skipping SQL assertions"
    exit 1
  fi
done

echo "== SQL assertions (RLS as pos_app) =="
SQL_OUT=$(mktemp)
docker exec -i -e PGPASSWORD="${POS_APP_PASSWORD}" "$DB_CONTAINER" \
  psql -U pos_app -d "$STAGING_DB" -v ON_ERROR_STOP=0 \
    -v tenant_a="$A_TENANT_ID" \
    -v tenant_b="$B_TENANT_ID" \
    -v branch_id="$P7_BRANCH_ID" \
    -v sale1_id="$SALE1_ID" \
    -v mystery_order_id="$MYSTERY_ORDER_ID" \
    -v mystery_item_id="$MYSTERY_ITEM_ID" \
    -v offline_order_id="$OFFLINE_ORDER_ID" \
    -v voided_order_id="$VOIDED_ORDER_ID" \
    -v count_id="$COUNT_ID" \
    -v bun_id="$BUN_ID" \
    -v chicken_id="$CHICKEN_ID" \
    -v milk_id="$MILK_ID" \
    -v mango_id="$MANGO_ID" \
    -v potato_id="$POTATO_ID" \
    -v fries_id="$FRIES_ID" \
  < scripts/phase7-sql.sql 2>&1 | tee "$SQL_OUT" | grep -E 'PASS|FAIL|ERROR' || true
if grep -q 'FAIL' "$SQL_OUT"; then FAIL=1; fi
if ! grep -q 'PASS S12' "$SQL_OUT"; then
  echo "FAIL  SQL assertions did not run to completion"
  FAIL=1
fi

rm -f "$COMBINED" "$SQL_OUT"
if [ "$FAIL" -eq 0 ]; then
  echo "== PHASE 7 SUITE: ALL PASSED =="
else
  echo "== PHASE 7 SUITE: FAILURES =="
fi
exit $FAIL
