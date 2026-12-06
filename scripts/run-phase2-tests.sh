#!/usr/bin/env bash
# Phase 2 (POS Till) test suite for STAGING.
#   HTTP assertions 1-18  -> scripts/phase2-http.mjs (incl. the Rs 602
#                            acceptance sale, reproduced end-to-end)
#   SQL assertions 19-23  -> psql as pos_app against db_staging
# Prereqs: staging stack is up, scripts/seed-staging.sh has been run, and
# migration 004 has been applied to the staging database.
set -uo pipefail
cd "$(dirname "$0")/.."

set -a; . ./.env; set +a
USERS_FILE="$PWD/STAGING_TEST_USERS.txt"
STAGING_DB="${POSTGRES_DB_STAGING:-asantech_pos_staging}"
FAIL=0

echo "== HTTP assertions (against app_staging over the compose network) =="
HTTP_OUT=$(mktemp)
docker run --rm \
  --network asantech_posnet \
  -v "$PWD/scripts:/src:ro" \
  -v "$USERS_FILE:/run/test-users.txt:ro" \
  -e APP_BASE="http://app_staging:3000" \
  node:20-alpine \
  node /src/phase2-http.mjs /run/test-users.txt | tee "$HTTP_OUT" || FAIL=1

ACCEPTANCE_ID=$(grep '^RESULT ACCEPTANCE_ORDER_ID=' "$HTTP_OUT" | tail -1 | cut -d= -f2)
rm -f "$HTTP_OUT"
if [ -z "$ACCEPTANCE_ID" ]; then
  echo "FAIL  no acceptance order id reported by the HTTP suite"
  exit 1
fi

echo "== SQL assertions (RLS as pos_app on Phase 2 tables) =="
A_TENANT_ID=$(grep '^A_TENANT_ID=' "$USERS_FILE" | cut -d= -f2)
B_TENANT_ID=$(grep '^B_TENANT_ID=' "$USERS_FILE" | cut -d= -f2)

DB_CONTAINER=$(docker ps --format '{{.Names}}' | grep 'db_staging' | head -1)
if [ -z "$DB_CONTAINER" ]; then
  echo "FAIL  db_staging container not found"
  exit 1
fi

sql_as_app() {
  # $1 = tenant id context (or NONE), $2 = SQL
  if [ "$1" = "NONE" ]; then
    docker exec -e PGPASSWORD="${POS_APP_PASSWORD}" "$DB_CONTAINER" \
      psql -U pos_app -d "$STAGING_DB" -tAc "$2" | tail -1
  else
    docker exec -e PGPASSWORD="${POS_APP_PASSWORD}" "$DB_CONTAINER" \
      psql -U pos_app -d "$STAGING_DB" -tAc \
      "BEGIN; SELECT set_config('app.tenant_id', '$1', true); $2; COMMIT;" \
      | grep -vE '^(BEGIN|COMMIT|set_config)$' | tail -1
  fi
}

TOTALS=$(sql_as_app "$A_TENANT_ID" "SELECT subtotal_paisa || '/' || discount_total_paisa || '/' || service_total_paisa || '/' || tax_total_paisa || '/' || grand_total_paisa FROM orders WHERE id = '$ACCEPTANCE_ID'")
if [ "$TOTALS" = "56000/6700/1700/9200/60200" ]; then
  echo "PASS  19. SQL: acceptance order totals are exactly 56000/6700/1700/9200/60200"
else
  echo "FAIL  19. SQL: acceptance totals expected 56000/6700/1700/9200/60200, got $TOTALS"
  FAIL=1
fi

PAY=$(sql_as_app "$A_TENANT_ID" "SELECT COALESCE(sum(amount_paisa),0) || '/' || COALESCE(sum(change_paisa),0) FROM order_payments WHERE order_id = '$ACCEPTANCE_ID'")
if [ "$PAY" = "60200/39800" ]; then
  echo "PASS  20. SQL: acceptance payments sum to 60200 applied / 39800 change"
else
  echo "FAIL  20. SQL: payments expected 60200/39800, got $PAY"
  FAIL=1
fi

VOIDN=$(sql_as_app "$A_TENANT_ID" "SELECT count(*) FROM order_voids WHERE order_id = '$ACCEPTANCE_ID' AND kind = 'refund' AND approved_by IS NOT NULL")
if [ "$VOIDN" = "1" ]; then
  echo "PASS  21. SQL: refund recorded in order_voids with a named approver"
else
  echo "FAIL  21. SQL: expected 1 refund void row with approver, got $VOIDN"
  FAIL=1
fi

DUP=$(sql_as_app "$A_TENANT_ID" "SELECT count(*) - count(DISTINCT order_number) FROM orders WHERE (tenant_id, branch_id, trading_day) IN (SELECT tenant_id, branch_id, trading_day FROM orders WHERE id = '$ACCEPTANCE_ID')")
if [ "$DUP" = "0" ]; then
  echo "PASS  22. SQL: order numbers are unique per tenant+branch+trading day (duplicates=$DUP)"
else
  echo "FAIL  22. SQL: duplicate order numbers detected ($DUP)"
  FAIL=1
fi

COUNT_B=$(sql_as_app "$B_TENANT_ID" "SELECT count(*) FROM orders WHERE id = '$ACCEPTANCE_ID'")
COUNT_A=$(sql_as_app "$A_TENANT_ID" "SELECT count(*) FROM orders WHERE id = '$ACCEPTANCE_ID'")
COUNT_NONE=$(sql_as_app "NONE" "SELECT count(*) FROM orders")
if [ "$COUNT_B" = "0" ] && [ "$COUNT_A" = "1" ] && [ "$COUNT_NONE" = "0" ]; then
  echo "PASS  23. RLS: B sees 0 of A's orders, A sees its own, no-context sees 0"
else
  echo "FAIL  23. RLS counts: B=$COUNT_B A=$COUNT_A none=$COUNT_NONE (expected 0/1/0)"
  FAIL=1
fi

if [ "$FAIL" = "0" ]; then
  echo "== PHASE 2 SUITE: ALL PASSED =="
else
  echo "== PHASE 2 SUITE: FAILURES PRESENT =="
fi
exit $FAIL
