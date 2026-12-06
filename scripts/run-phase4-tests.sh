#!/usr/bin/env bash
# Phase 4 (Core Reports, M7) test suite for STAGING.
#   Setup   -> a dedicated fixture branch for tenant A (psql) and a
#              second cashier user (scripts/phase4-seed.mjs)
#   Part 1  -> scripts/phase4-http.mjs builds a scripted fixture day
#              (two cashiers, two sessions; acceptance sale, split pay,
#              approval discount, refund, void, variant + deal sale)
#              and asserts every report against hand-computed figures
#   Part 2  -> two probe orders are backdated via SQL to 03:59 / 04:01
#              PKT (either side of the trading-day boundary) and
#              scripts/phase4-boundary.mjs asserts the split
#   SQL     -> expectations recomputed from the raw orders / payments /
#              voids tables and compared; RLS spot-check as pos_app
# Prereqs: staging stack is up, scripts/seed-staging.sh has been run.
# NOTE: run during PKT daytime — the boundary probes are pinned to
# 03:59 / 04:01 PKT of the current PKT calendar day.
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

echo "== Setup: fixture branch + cashier 2 for tenant A =="
RUN_TS=$(date +%s)
P4_BRANCH_ID=$(sql_super "INSERT INTO branches (tenant_id, name, code) VALUES ('$A_TENANT_ID', 'P4 Branch $RUN_TS', 'P4-$RUN_TS') RETURNING id")
if [ -z "$P4_BRANCH_ID" ]; then
  echo "FAIL  could not create the fixture branch"
  exit 1
fi
echo "fixture branch: $P4_BRANCH_ID"

FRAG=$(mktemp)
docker run --rm \
  --network asantech_posnet \
  -v "$PWD/scripts:/src:ro" \
  -v "$FRAG:/out/frag.txt" \
  -e DATABASE_URL="postgres://${PGUSER}:${POSTGRES_PASSWORD}@db_staging:5432/${STAGING_DB}" \
  -e A_TENANT_ID="$A_TENANT_ID" \
  -e P4_BRANCH_ID="$P4_BRANCH_ID" \
  -e FRAGMENT_FILE=/out/frag.txt \
  node:20-alpine \
  sh -c "cp -r /src /tmp/work && cd /tmp/work && npm install --no-save --no-audit --no-fund pg bcryptjs >/dev/null 2>&1 && node phase4-seed.mjs" \
  || { echo "FAIL  cashier2 seed failed"; exit 1; }

COMBINED=$(mktemp)
cp "$USERS_FILE" "$COMBINED"
cat "$FRAG" >> "$COMBINED"
echo "P4_BRANCH_ID=$P4_BRANCH_ID" >> "$COMBINED"
chmod 600 "$COMBINED"

run_node() {
  docker run --rm \
    --network asantech_posnet \
    -v "$PWD/scripts:/src:ro" \
    -v "$COMBINED:/run/test-users.txt:ro" \
    -e APP_BASE="http://app_staging:3000" \
    node:20-alpine \
    node "/src/$1" /run/test-users.txt
}

echo "== HTTP part 1: fixture day + report assertions =="
HTTP_OUT=$(mktemp)
run_node phase4-http.mjs | tee "$HTTP_OUT" || FAIL=1
O8_ID=$(grep '^RESULT O8_ID=' "$HTTP_OUT" | tail -1 | cut -d= -f2)
O9_ID=$(grep '^RESULT O9_ID=' "$HTTP_OUT" | tail -1 | cut -d= -f2)
S1_ID=$(grep '^RESULT S1_ID=' "$HTTP_OUT" | tail -1 | cut -d= -f2)
ZINGER_NAME=$(grep '^RESULT ZINGER_NAME=' "$HTTP_OUT" | tail -1 | cut -d= -f2-)
rm -f "$HTTP_OUT"
if [ -z "$O8_ID" ] || [ -z "$O9_ID" ] || [ -z "$S1_ID" ]; then
  echo "FAIL  part 1 did not report the expected RESULT ids"
  exit 1
fi

echo "== Boundary: backdate probes to 03:59 / 04:01 PKT =="
sql_super "UPDATE orders SET created_at = (((now() AT TIME ZONE 'Asia/Karachi')::date + interval '3 hours 59 minutes') AT TIME ZONE 'Asia/Karachi') WHERE id = '$O8_ID'" >/dev/null
sql_super "UPDATE orders SET created_at = (((now() AT TIME ZONE 'Asia/Karachi')::date + interval '4 hours 1 minute') AT TIME ZONE 'Asia/Karachi') WHERE id = '$O9_ID'" >/dev/null
run_node phase4-boundary.mjs || FAIL=1

echo "== SQL assertions (raw sums, independent of report code) =="
DAY_EXPR="((created_at AT TIME ZONE 'Asia/Karachi') - interval '4 hours')::date"
TODAY_SQL=$(sql_super "SELECT ((now() AT TIME ZONE 'Asia/Karachi') - interval '4 hours')::date")

S1_GROSS=$(sql_super "SELECT COALESCE(sum(grand_total_paisa),0) FROM orders WHERE till_session_id = '$S1_ID' AND status = 'paid'")
S1_CASH=$(sql_super "SELECT COALESCE(sum(p.amount_paisa),0) FROM order_payments p JOIN orders o ON o.id = p.order_id WHERE o.till_session_id = '$S1_ID' AND o.status = 'paid' AND p.method_type_snapshot = 'cash'")
S1_STORED=$(sql_super "SELECT expected_paisa || '/' || blind_count_paisa || '/' || variance_paisa FROM till_sessions WHERE id = '$S1_ID'")
if [ "$S1_GROSS" = "352600" ] && [ "$S1_CASH" = "141900" ] && [ "$S1_STORED" = "191900/192400/500" ]; then
  echo "PASS  S1. SQL: session 1 raw gross 352600, raw cash 141900, stored close 191900/192400/+500"
else
  echo "FAIL  S1. SQL: gross=$S1_GROSS cash=$S1_CASH stored=$S1_STORED (expected 352600/141900/191900/192400/500)"
  FAIL=1
fi

DAY_GROSS=$(sql_super "SELECT COALESCE(sum(grand_total_paisa),0) FROM orders WHERE branch_id = '$P4_BRANCH_ID' AND status = 'paid' AND $DAY_EXPR = DATE '$TODAY_SQL'")
DAY_REFUNDS=$(sql_super "SELECT COALESCE(sum(v.amount_paisa),0) FROM order_voids v JOIN orders o ON o.id = v.order_id WHERE o.branch_id = '$P4_BRANCH_ID' AND v.kind = 'refund' AND ((o.created_at AT TIME ZONE 'Asia/Karachi') - interval '4 hours')::date = DATE '$TODAY_SQL'")
if [ "$DAY_GROSS" = "467500" ] && [ "$DAY_REFUNDS" = "44500" ]; then
  echo "PASS  S2. SQL: fixture branch raw gross today 467500, raw refunds 44500 (refunded order not in gross)"
else
  echo "FAIL  S2. SQL: gross=$DAY_GROSS refunds=$DAY_REFUNDS (expected 467500/44500)"
  FAIL=1
fi

ZINGER_SUM=$(sql_super "SELECT COALESCE(sum(oi.unit_price_paisa * oi.qty),0) FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.status = 'paid' AND oi.name_snapshot = '$ZINGER_NAME'")
PAY_SUM=$(sql_super "SELECT COALESCE(sum(p.amount_paisa),0) FROM order_payments p JOIN orders o ON o.id = p.order_id WHERE o.branch_id = '$P4_BRANCH_ID' AND o.status = 'paid' AND ((o.created_at AT TIME ZONE 'Asia/Karachi') - interval '4 hours')::date = DATE '$TODAY_SQL'")
if [ "$ZINGER_SUM" = "190000" ] && [ "$PAY_SUM" = "467500" ]; then
  echo "PASS  S3. SQL: zinger lines raw 190000; payments raw today 467500 == gross (modes reconcile)"
else
  echo "FAIL  S3. SQL: zinger=$ZINGER_SUM payments=$PAY_SUM (expected 190000/467500)"
  FAIL=1
fi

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
TB=$(sql_as_app "$B_TENANT_ID" "SELECT count(*) FROM orders WHERE branch_id = '$P4_BRANCH_ID'")
TA=$(sql_as_app "$A_TENANT_ID" "SELECT count(*) FROM orders WHERE branch_id = '$P4_BRANCH_ID' AND status = 'paid'")
NONE=$(sql_as_app "NONE" "SELECT count(*) FROM orders WHERE branch_id = '$P4_BRANCH_ID'")
if [ "$TB" = "0" ] && [ "$TA" = "7" ] && [ "$NONE" = "0" ]; then
  echo "PASS  S4. RLS: B sees 0 fixture orders, A sees its 7 paid, no-context sees 0"
else
  echo "FAIL  S4. RLS counts: B=$TB A=$TA none=$NONE (expected 0/7/0)"
  FAIL=1
fi

rm -f "$COMBINED" "$FRAG"
if [ "$FAIL" = "0" ]; then
  echo "== PHASE 4 SUITE: ALL PASSED =="
else
  echo "== PHASE 4 SUITE: FAILURES PRESENT =="
fi
exit $FAIL
