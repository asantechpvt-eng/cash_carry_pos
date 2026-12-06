#!/usr/bin/env bash
# Phase 3 (KDS + Boards + Customers) test suite for STAGING.
#   Setup              -> a rider user for tenant A, seeded via psql
#                         (no team-management API exists yet; the board
#                         only needs a user with the rider role)
#   HTTP assertions    -> scripts/phase3-http.mjs
#   Stale assertions   -> ticket backdated via SQL, judged by
#                         scripts/phase3-stale.mjs
#   Realtime           -> scripts/phase3-socket.mjs (raw Engine.IO)
#   SQL assertions     -> psql as pos_app against db_staging
# Prereqs: staging stack is up, scripts/seed-staging.sh has been run, and
# migration 005 has been applied to the staging database.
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
  # -q suppresses command tags (INSERT 0 1) so RETURNING ids stay clean.
  docker exec "$DB_CONTAINER" psql -q -U "$PGUSER" -d "$STAGING_DB" -tAc "$1" | tail -1
}

echo "== Setup: rider user for tenant A =="
BRANCH_A=$(sql_super "SELECT id FROM branches WHERE tenant_id = '$A_TENANT_ID' ORDER BY created_at LIMIT 1")
sql_super "INSERT INTO roles (tenant_id, name, permissions) VALUES ('$A_TENANT_ID', 'rider', '{}'::jsonb) ON CONFLICT (tenant_id, name) DO NOTHING" >/dev/null
sql_super "DELETE FROM users WHERE email = 'rider-a@test.local'" >/dev/null
RIDER_ID=$(sql_super "INSERT INTO users (tenant_id, branch_id, role_id, full_name, email) SELECT '$A_TENANT_ID', '$BRANCH_A', id, 'P3 Rider', 'rider-a@test.local' FROM roles WHERE tenant_id = '$A_TENANT_ID' AND name = 'rider' RETURNING id")
if [ -z "$RIDER_ID" ]; then
  echo "FAIL  could not seed rider user"
  exit 1
fi
echo "rider seeded: $RIDER_ID"

COMBINED=$(mktemp)
cp "$USERS_FILE" "$COMBINED"
echo "RIDER_ID=$RIDER_ID" >> "$COMBINED"

run_node() {
  # $1 = script, extra env via env vars already exported
  docker run --rm \
    --network asantech_posnet \
    -v "$PWD/scripts:/src:ro" \
    -v "$COMBINED:/run/test-users.txt:ro" \
    -e APP_BASE="http://app_staging:3000" \
    -e RT_BASE="http://realtime:4000" \
    -e STALE_TICKET_ID="${STALE_TICKET_ID:-}" \
    -e STALE_ORDER_ID="${STALE_ORDER_ID:-}" \
    node:20-alpine \
    node "/src/$1" /run/test-users.txt
}

echo "== HTTP assertions =="
HTTP_OUT=$(mktemp)
run_node phase3-http.mjs | tee "$HTTP_OUT" || FAIL=1
ORDER_ID=$(grep '^RESULT ORDER_ID=' "$HTTP_OUT" | tail -1 | cut -d= -f2)
CUSTOMER_ID=$(grep '^RESULT CUSTOMER_ID=' "$HTTP_OUT" | tail -1 | cut -d= -f2)
CUSTOMER2_ID=$(grep '^RESULT CUSTOMER2_ID=' "$HTTP_OUT" | tail -1 | cut -d= -f2)
STALE_TICKET_ID=$(grep '^RESULT STALE_TICKET_ID=' "$HTTP_OUT" | tail -1 | cut -d= -f2)
STALE_ORDER_ID=$(grep '^RESULT STALE_ORDER_ID=' "$HTTP_OUT" | tail -1 | cut -d= -f2)
rm -f "$HTTP_OUT"
if [ -z "$ORDER_ID" ] || [ -z "$STALE_TICKET_ID" ]; then
  echo "FAIL  HTTP suite did not report the expected RESULT ids"
  exit 1
fi

echo "== Stale assertions (ticket backdated 30 minutes via SQL) =="
sql_super "UPDATE kot_tickets SET created_at = now() - interval '30 minutes' WHERE id = '$STALE_TICKET_ID'" >/dev/null
export STALE_TICKET_ID STALE_ORDER_ID
run_node phase3-stale.mjs || FAIL=1

echo "== Realtime assertions (Engine.IO polling, tenant rooms) =="
run_node phase3-socket.mjs || FAIL=1

echo "== SQL assertions (RLS as pos_app on Phase 3 tables) =="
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

TICKETS_A=$(sql_as_app "$A_TENANT_ID" "SELECT count(*) FROM kot_tickets WHERE order_id = '$ORDER_ID' AND kot_round = 1")
ITEMS_A=$(sql_as_app "$A_TENANT_ID" "SELECT count(*) FROM kot_ticket_items ti JOIN kot_tickets t ON t.id = ti.ticket_id WHERE t.order_id = '$ORDER_ID' AND t.kot_round = 1")
if [ "$TICKETS_A" = "3" ] && [ "$ITEMS_A" = "3" ]; then
  echo "PASS  S4. SQL: order has exactly 3 round-1 tickets covering all 3 lines"
else
  echo "FAIL  S4. SQL: expected 3 tickets / 3 ticket items, got $TICKETS_A / $ITEMS_A"
  FAIL=1
fi

CUST_LINK=$(sql_as_app "$A_TENANT_ID" "SELECT count(*) FROM orders WHERE id = '$ORDER_ID' AND customer_id = '$CUSTOMER_ID'")
MERGED=$(sql_as_app "$A_TENANT_ID" "SELECT count(*) FROM customers WHERE id = '$CUSTOMER2_ID' AND merged_into_id = '$CUSTOMER_ID'")
if [ "$CUST_LINK" = "1" ] && [ "$MERGED" = "1" ]; then
  echo "PASS  S5. SQL: order carries the customer; merged record points at the survivor"
else
  echo "FAIL  S5. SQL: customer link=$CUST_LINK merged=$MERGED (expected 1/1)"
  FAIL=1
fi

TB=$(sql_as_app "$B_TENANT_ID" "SELECT count(*) FROM kot_tickets WHERE order_id = '$ORDER_ID'")
CB=$(sql_as_app "$B_TENANT_ID" "SELECT count(*) FROM customers WHERE id = '$CUSTOMER_ID'")
TA=$(sql_as_app "$A_TENANT_ID" "SELECT count(*) FROM kot_tickets WHERE order_id = '$ORDER_ID' AND kot_round = 1")
NONE=$(sql_as_app "NONE" "SELECT count(*) FROM kot_tickets")
if [ "$TB" = "0" ] && [ "$CB" = "0" ] && [ "$TA" = "3" ] && [ "$NONE" = "0" ]; then
  echo "PASS  S6. RLS: B sees 0 of A's tickets/customers, A sees its own, no-context sees 0"
else
  echo "FAIL  S6. RLS counts: B-tickets=$TB B-customer=$CB A-tickets=$TA none=$NONE (expected 0/0/3/0)"
  FAIL=1
fi

rm -f "$COMBINED"
if [ "$FAIL" = "0" ]; then
  echo "== PHASE 3 SUITE: ALL PASSED =="
else
  echo "== PHASE 3 SUITE: FAILURES PRESENT =="
fi
exit $FAIL
