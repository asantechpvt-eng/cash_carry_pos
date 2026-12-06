#!/usr/bin/env bash
# Phase 5 (Offline & Hardening) test suite for STAGING.
#   Part 1 -> scripts/phase5-offline.mjs — the acceptance gate run
#             literally: 10 sales are queued with NO server contact
#             through the production outbox module, then synced;
#             replay proves idempotency; a mid-queue price change
#             proves the variance policy; tenant B proves isolation.
#   SQL    -> the same facts re-checked from the raw tables as
#             pos_app (RLS): the 10 client_refs exist exactly once,
#             the acceptance change is stored, the variance is stored,
#             tickets exist, tenant B / no-context see nothing.
# Prereqs: staging stack is up with migration 006 applied and the app
# rebuilt, scripts/seed-staging.sh has been run.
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

echo "== Part 1: offline acceptance harness (real outbox + real engine) =="
HTTP_OUT=$(mktemp)
docker run --rm \
  --network asantech_posnet \
  -v "$PWD/scripts:/src:ro" \
  -v "$PWD/apps/app/lib:/applib:ro" \
  -v "$PWD/packages/billing/src:/billinglib:ro" \
  -v "$USERS_FILE:/run/test-users.txt:ro" \
  -e APP_BASE="http://app_staging:3000" \
  node:20-alpine \
  sh -c "cd /tmp && npm install --no-save --no-audit --no-fund tsx >/dev/null 2>&1 && /tmp/node_modules/.bin/tsx /src/phase5-offline.mjs /run/test-users.txt" \
  | tee "$HTTP_OUT" || FAIL=1

ACCEPTANCE_ID=$(grep '^RESULT ACCEPTANCE_ORDER_ID=' "$HTTP_OUT" | tail -1 | cut -d= -f2)
VARIANCE_ID=$(grep '^RESULT VARIANCE_ORDER_ID=' "$HTTP_OUT" | tail -1 | cut -d= -f2)
CLIENT_REFS=$(grep '^RESULT CLIENT_REFS=' "$HTTP_OUT" | tail -1 | cut -d= -f2)
VARIANCE_REF=$(grep '^RESULT VARIANCE_REF=' "$HTTP_OUT" | tail -1 | cut -d= -f2)
rm -f "$HTTP_OUT"
if [ -z "$ACCEPTANCE_ID" ] || [ -z "$CLIENT_REFS" ] || [ -z "$VARIANCE_ID" ]; then
  echo "FAIL  harness did not report the expected RESULT ids"
  exit 1
fi
REFS_SQL=$(echo "$CLIENT_REFS" | sed "s/[^,]*/'&'/g")
ALL_REFS_SQL="$REFS_SQL,'$VARIANCE_REF'"

echo "== SQL assertions (raw tables, RLS as pos_app) =="
sql_as_app() {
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

N10=$(sql_as_app "$A_TENANT_ID" "SELECT count(*) FROM orders WHERE client_ref IN ($REFS_SQL) AND synced_from_offline = true")
if [ "$N10" = "10" ]; then
  echo "PASS  S1. SQL: exactly the 10 offline orders exist under their client_refs, flagged synced_from_offline"
else
  echo "FAIL  S1. SQL: expected 10 orders for the run's client_refs, got $N10"
  FAIL=1
fi

CHANGE=$(sql_as_app "$A_TENANT_ID" "SELECT change_paisa FROM order_payments WHERE order_id = '$ACCEPTANCE_ID'")
if [ "$CHANGE" = "39800" ]; then
  echo "PASS  S2. SQL: offline acceptance payment stored change 39800 (Rs 398 from Rs 1,000)"
else
  echo "FAIL  S2. SQL: acceptance change expected 39800, got $CHANGE"
  FAIL=1
fi

VAR=$(sql_as_app "$A_TENANT_ID" "SELECT price_variance_paisa FROM orders WHERE id = '$VARIANCE_ID'")
if [ "$VAR" = "11800" ]; then
  echo "PASS  S3. SQL: price-changed order carries price_variance_paisa = 11800"
else
  echo "FAIL  S3. SQL: variance expected 11800, got $VAR"
  FAIL=1
fi

TICKETS=$(sql_as_app "$A_TENANT_ID" "SELECT count(DISTINCT order_id) FROM kot_tickets WHERE order_id IN (SELECT id FROM orders WHERE client_ref IN ($ALL_REFS_SQL))")
if [ "$TICKETS" = "11" ]; then
  echo "PASS  S4. SQL: all 11 synced orders (10 + variance) have KOT tickets"
else
  echo "FAIL  S4. SQL: expected tickets on 11 orders, got $TICKETS"
  FAIL=1
fi

TB=$(sql_as_app "$B_TENANT_ID" "SELECT count(*) FROM orders WHERE client_ref IN ($ALL_REFS_SQL)")
TN=$(sql_as_app "NONE" "SELECT count(*) FROM orders WHERE client_ref IN ($ALL_REFS_SQL)")
if [ "$TB" = "0" ] && [ "$TN" = "0" ]; then
  echo "PASS  S5. RLS: tenant B and no-context both see 0 of A's offline orders"
else
  echo "FAIL  S5. RLS counts: B=$TB none=$TN (expected 0/0)"
  FAIL=1
fi

if [ "$FAIL" = "0" ]; then
  echo "== PHASE 5 SUITE: ALL PASSED =="
else
  echo "== PHASE 5 SUITE: FAILURES PRESENT =="
fi
exit $FAIL
