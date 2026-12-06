#!/usr/bin/env bash
# Phase 8 (Full Reports M11 + Storefront M12) test suite for STAGING.
#   Part 1 -> scripts/phase8-http.mjs: reports fixture day (discount
#             with approval, manual+line decomposition, refund, void,
#             two routed stations with ack/ready, repeat customer) and
#             every M11 headline figure asserted across report APIs.
#   SQL     -> backdates: R0 (Returning's first order) to yesterday,
#             the stale-probe ticket 30 minutes into the past.
#   Part 2 -> scripts/phase8-reports.mjs: stale count, customer
#             new/returning split, trading-day move of R0.
#   Part 3 -> scripts/phase8-storefront.mjs: public payload isolation,
#             tampered-price placement, pending -> accept (tickets
#             born) -> pay -> rider, reject path, gates, rate limit.
#   SQL     -> scripts/phase8-sql.sql as pos_app under RLS + shell RLS
#             spot-checks (B context / no context).
# Prereqs: staging stack up with migration 009 applied + app rebuilt
# and scripts/seed-staging.sh has been run. (SQL S3's backfill check
# relies on historical Phase 6 waiter orders existing on staging; the
# rider used here is this suite's own seed — see phase8-seed.mjs for
# why shared riders must not be assigned by other suites.)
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
P8_BRANCH_ID=$(sql_super "INSERT INTO branches (tenant_id, name, code) VALUES ('$A_TENANT_ID', 'P8 Branch $RUN_TS', 'P8-$RUN_TS') RETURNING id")
if [ -z "$P8_BRANCH_ID" ]; then
  echo "FAIL  could not create the fixture branch"
  exit 1
fi
echo "fixture branch: $P8_BRANCH_ID"

echo "== Setup: dedicated P8 rider user for tenant A =="
FRAG=$(mktemp)
docker run --rm \
  --network asantech_posnet \
  -v "$PWD/scripts:/src:ro" \
  -v "$FRAG:/out/frag.txt" \
  -e DATABASE_URL="postgres://${PGUSER}:${POSTGRES_PASSWORD}@db_staging:5432/${STAGING_DB}" \
  -e A_TENANT_ID="$A_TENANT_ID" \
  -e P8_BRANCH_ID="$P8_BRANCH_ID" \
  -e FRAGMENT_FILE=/out/frag.txt \
  node:20-alpine \
  sh -c "cp -r /src /tmp/work && cd /tmp/work && npm install --no-save --no-audit --no-fund pg >/dev/null 2>&1 && node phase8-seed.mjs" \
  || { echo "FAIL  p8 rider seed failed"; exit 1; }

COMBINED=$(mktemp)
cat "$USERS_FILE" > "$COMBINED"
cat "$FRAG" >> "$COMBINED"
echo "P8_BRANCH_ID=$P8_BRANCH_ID" >> "$COMBINED"
chmod 600 "$COMBINED"
rm -f "$FRAG"

echo "== Part 1: reports fixture + M11 assertions =="
HTTP_OUT=$(mktemp)
docker run --rm \
  --network asantech_posnet \
  -v "$PWD/scripts:/src:ro" \
  -v "$COMBINED:/run/test-users.txt:ro" \
  -e APP_BASE="http://app_staging:3000" \
  node:20-alpine \
  node /src/phase8-http.mjs /run/test-users.txt \
  | tee "$HTTP_OUT" || FAIL=1
if [ ! -s "$HTTP_OUT" ]; then
  echo "FAIL  part 1 produced no output"
  exit 1
fi
get_result() { grep "^RESULT $1=" "$2" | tail -1 | cut -d= -f2; }
K1_ID=$(get_result K1_ID "$HTTP_OUT")
K2_ID=$(get_result K2_ID "$HTTP_OUT")
K4_ID=$(get_result K4_ID "$HTTP_OUT")
STALE_TICKET_ID=$(get_result STALE_TICKET_ID "$HTTP_OUT")
R0_ID=$(get_result R0_ID "$HTTP_OUT")
TOP_ID=$(get_result TOP_ID "$HTTP_OUT")
GRILL_ID=$(get_result GRILL_ID "$HTTP_OUT")
BAR_ID=$(get_result BAR_ID "$HTTP_OUT")
DAILY_GROSS_P1=$(get_result DAILY_GROSS_P1 "$HTTP_OUT")
ZINGER_NAME=$(grep '^RESULT ZINGER_NAME=' "$HTTP_OUT" | tail -1 | cut -d= -f2-)
RUN_TS="${ZINGER_NAME#P8 Zinger }"
rm -f "$HTTP_OUT"
for v in K1_ID K2_ID K4_ID STALE_TICKET_ID R0_ID TOP_ID GRILL_ID BAR_ID DAILY_GROSS_P1; do
  if [ -z "${!v}" ]; then
    echo "FAIL  part 1 did not report $v — skipping the rest"
    exit 1
  fi
done

echo "== Backdates: R0 -> yesterday; stale ticket -> 30 minutes ago =="
sql_super "UPDATE orders SET created_at = created_at - interval '1 day' WHERE id = '$R0_ID'" >/dev/null
sql_super "UPDATE kot_tickets SET created_at = created_at - interval '30 minutes' WHERE id = '$STALE_TICKET_ID'" >/dev/null

echo "== Part 2: kitchen stale + customer report (post-backdate) =="
REP_OUT=$(mktemp)
docker run --rm \
  --network asantech_posnet \
  -v "$PWD/scripts:/src:ro" \
  -v "$COMBINED:/run/test-users.txt:ro" \
  -e APP_BASE="http://app_staging:3000" \
  -e P8_GRILL_ID="$GRILL_ID" \
  -e P8_BAR_ID="$BAR_ID" \
  -e P8_DAILY_GROSS_P1="$DAILY_GROSS_P1" \
  node:20-alpine \
  node /src/phase8-reports.mjs /run/test-users.txt \
  | tee "$REP_OUT" || FAIL=1
KP_GRILL_ACK=$(get_result KP_GRILL_AVG_ACK "$REP_OUT")
KP_GRILL_READY=$(get_result KP_GRILL_AVG_READY "$REP_OUT")
KP_BAR_ACK=$(get_result KP_BAR_AVG_ACK "$REP_OUT")
rm -f "$REP_OUT"
KP_GRILL_ACK="${KP_GRILL_ACK:-null}"
KP_GRILL_READY="${KP_GRILL_READY:-null}"
KP_BAR_ACK="${KP_BAR_ACK:-null}"

echo "== Part 3: storefront end-to-end =="
SF_OUT=$(mktemp)
docker run --rm \
  --network asantech_posnet \
  -v "$PWD/scripts:/src:ro" \
  -v "$COMBINED:/run/test-users.txt:ro" \
  -e APP_BASE="http://app_staging:3000" \
  -e P8_RUN_TS="$RUN_TS" \
  node:20-alpine \
  node /src/phase8-storefront.mjs /run/test-users.txt \
  | tee "$SF_OUT" || FAIL=1
ONLINE_ORDER_ID=$(get_result ONLINE_ORDER_ID "$SF_OUT")
REJECTED_ORDER_ID=$(get_result REJECTED_ORDER_ID "$SF_OUT")
ONLINE_PHONE_NORM=$(get_result ONLINE_PHONE_NORM "$SF_OUT")
rm -f "$SF_OUT"
if [ -z "$ONLINE_ORDER_ID" ] || [ -z "$REJECTED_ORDER_ID" ] || [ -z "$ONLINE_PHONE_NORM" ]; then
  echo "FAIL  part 3 did not report the online order ids — skipping SQL assertions"
  exit 1
fi

echo "== SQL assertions (RLS as pos_app) =="
SQL_OUT=$(mktemp)
docker exec -i -e PGPASSWORD="${POS_APP_PASSWORD}" "$DB_CONTAINER" \
  psql -U pos_app -d "$STAGING_DB" -v ON_ERROR_STOP=0 \
    -v tenant_a="$A_TENANT_ID" \
    -v tenant_b="$B_TENANT_ID" \
    -v branch_id="$P8_BRANCH_ID" \
    -v k1_id="$K1_ID" \
    -v k2_id="$K2_ID" \
    -v k4_id="$K4_ID" \
    -v top_id="$TOP_ID" \
    -v grill_id="$GRILL_ID" \
    -v bar_id="$BAR_ID" \
    -v online_order_id="$ONLINE_ORDER_ID" \
    -v rejected_order_id="$REJECTED_ORDER_ID" \
    -v online_phone="$ONLINE_PHONE_NORM" \
    -v kp_grill_ack="$KP_GRILL_ACK" \
    -v kp_grill_ready="$KP_GRILL_READY" \
    -v kp_bar_ack="$KP_BAR_ACK" \
  < scripts/phase8-sql.sql 2>&1 | tee "$SQL_OUT" | grep -E 'PASS|FAIL|ERROR' || true
if grep -q 'FAIL' "$SQL_OUT"; then FAIL=1; fi
if ! grep -q 'PASS S12' "$SQL_OUT"; then
  echo "FAIL  SQL assertions did not run to completion"
  FAIL=1
fi
rm -f "$SQL_OUT"

echo "== RLS spot-checks (shell) =="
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
TB_SET=$(sql_as_app "$B_TENANT_ID" "SELECT count(*) FROM storefront_settings WHERE tenant_id = '$A_TENANT_ID'")
TB_ORD=$(sql_as_app "$B_TENANT_ID" "SELECT count(*) FROM orders WHERE branch_id = '$P8_BRANCH_ID'")
NONE_SET=$(sql_as_app "NONE" "SELECT count(*) FROM storefront_settings")
LOOKUP_B=$(sql_as_app "NONE" "SELECT tenant_id = '$B_TENANT_ID' FROM storefront_lookup('test-b')")
LOOKUP_NONE=$(sql_as_app "NONE" "SELECT count(*) FROM storefront_lookup('no-such-place')")
if [ "$TB_SET" = "0" ] && [ "$TB_ORD" = "0" ] && [ "$NONE_SET" = "0" ] && [ "$LOOKUP_B" = "t" ] && [ "$LOOKUP_NONE" = "0" ]; then
  echo "PASS  R1. RLS: B sees none of A's settings/orders; no-context sees no settings; storefront_lookup resolves exactly one slug and nothing else"
else
  echo "FAIL  R1. RLS counts: B_settings=$TB_SET B_orders=$TB_ORD none_settings=$NONE_SET lookup_b=$LOOKUP_B lookup_none=$LOOKUP_NONE (expected 0/0/0/t/0)"
  FAIL=1
fi

rm -f "$COMBINED"
if [ "$FAIL" -eq 0 ]; then
  echo "== PHASE 8 SUITE: ALL PASSED =="
else
  echo "== PHASE 8 SUITE: FAILURES =="
fi
exit $FAIL
