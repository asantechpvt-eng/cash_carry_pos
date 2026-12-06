#!/usr/bin/env bash
# Phase 9 (Accounting + FBR) staging test runner.
#
# Creates a DEDICATED fixture branch for tenant A (the accounting
# fixture needs a branch whose books start empty — shared branches
# carry earlier suites' sales), seeds two dedicated riders (their own
# users: delivery transitions need the rider's own login), runs the
# HTTP suite, then the SQL assertions as pos_app under tenant A's RLS
# context, plus two runner-level RLS spot-checks (tenant B sees none
# of A's books; no context sees nothing).
#
# Expects to run ON the server from the project root (/opt/asantech-pos)
# with the staging stack up. Never touches production.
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
P9_BRANCH_ID=$(sql_super "INSERT INTO branches (tenant_id, name, code) VALUES ('$A_TENANT_ID', 'P9 Branch $RUN_TS', 'P9-$RUN_TS') RETURNING id")
if [ -z "$P9_BRANCH_ID" ]; then
  echo "FAIL  could not create the fixture branch"
  exit 1
fi
echo "fixture branch: $P9_BRANCH_ID"

echo "== Setup: dedicated P9 rider users for tenant A =="
FRAG=$(mktemp)
SEED_DB_URL="postgres://${PGUSER}:${POSTGRES_PASSWORD}@db_staging:5432/${STAGING_DB}"
docker run --rm \
  --network asantech_posnet \
  -v "$PWD/scripts:/src:ro" \
  -v "$FRAG:/out/frag.txt" \
  -e DATABASE_URL="$SEED_DB_URL" \
  -e A_TENANT_ID="$A_TENANT_ID" \
  -e P9_BRANCH_ID="$P9_BRANCH_ID" \
  -e FRAGMENT_FILE=/out/frag.txt \
  node:20-alpine \
  sh -c "cp -r /src /tmp/work && cd /tmp/work && npm install --no-save --no-audit --no-fund pg bcryptjs >/dev/null 2>&1 && node phase9-seed.mjs" \
  || { echo "FAIL  p9 rider seed failed"; exit 1; }

COMBINED=$(mktemp)
cat "$USERS_FILE" > "$COMBINED"
cat "$FRAG" >> "$COMBINED"
echo "P9_BRANCH_ID=$P9_BRANCH_ID" >> "$COMBINED"
chmod 600 "$COMBINED"
rm -f "$FRAG"

echo "== Phase 9 HTTP suite =="
HTTP_OUT=$(mktemp)
docker run --rm \
  --network asantech_posnet \
  -v "$PWD/scripts:/src:ro" \
  -v "$COMBINED:/run/test-users.txt:ro" \
  -e APP_BASE=http://app_staging:3000 \
  node:20-alpine node /src/phase9-http.mjs /run/test-users.txt | tee "$HTTP_OUT"
HTTP_RC=${PIPESTATUS[0]}
if [ "$HTTP_RC" -ne 0 ]; then
  echo "PHASE 9 HTTP FAILED (rc=$HTTP_RC)"
  exit 1
fi

LEDGER=$(grep -oE 'RESULT LEDGER=.*' "$HTTP_OUT" | sed 's/^RESULT LEDGER=//')
gv() { echo "$LEDGER" | sed -E "s/.*\"$1\":([0-9]+).*/\1/"; }
EXP_CASH=$(gv cash); EXP_CARD=$(gv card); EXP_CREDIT=$(gv credit)
EXP_TAX=$(gv tax); EXP_COGS=$(gv cogs); EXP_SUBTOTAL=$(gv subtotal)
EXP_SERVICE=$(gv service); EXP_DELIVERY=$(gv delivery); EXP_DISCOUNT=$(gv discount)
ENTRY_ID=$(grep -oE 'RESULT ACTIVE_ENTRY=.*' "$HTTP_OUT" | cut -d= -f2)
C1_ID=$(grep -oE 'RESULT C1_ID=.*' "$HTTP_OUT" | cut -d= -f2)
C1_BALANCE=$(grep -oE 'RESULT C1_BALANCE=.*' "$HTTP_OUT" | cut -d= -f2)
SNAPSHOT_NET=$(grep -oE 'RESULT SNAPSHOT_NET=.*' "$HTTP_OUT" | cut -d= -f2)
TODAY=$(grep -oE 'RESULT TODAY=.*' "$HTTP_OUT" | cut -d= -f2)
MONTH=$(grep -oE 'RESULT MONTH=.*' "$HTTP_OUT" | cut -d= -f2)
echo "posting buckets from the HTTP ledger: cash=$EXP_CASH card=$EXP_CARD credit=$EXP_CREDIT tax=$EXP_TAX cogs=$EXP_COGS fees=10000 (both riders settled by the final posting)"

echo "== Phase 9 SQL assertions (as pos_app, tenant A context) =="
SQL_OUT=$(mktemp)
docker exec -i -e PGPASSWORD="${POS_APP_PASSWORD}" "$DB_CONTAINER" \
  psql -tA -U pos_app -d "$STAGING_DB" -v ON_ERROR_STOP=0 \
  -v tenant="$A_TENANT_ID" -v fixture_branch="$P9_BRANCH_ID" -v entry_id="$ENTRY_ID" \
  -v today="$TODAY" -v month="$MONTH" -v c1_id="$C1_ID" -v c1_balance="$C1_BALANCE" \
  -v snapshot_net="$SNAPSHOT_NET" \
  -v exp_cash="$EXP_CASH" -v exp_card="$EXP_CARD" -v exp_credit="$EXP_CREDIT" \
  -v exp_tax="$EXP_TAX" -v exp_cogs="$EXP_COGS" -v exp_fees=10000 \
  -v exp_subtotal="$EXP_SUBTOTAL" -v exp_service="$EXP_SERVICE" \
  -v exp_delivery="$EXP_DELIVERY" -v exp_discount="$EXP_DISCOUNT" \
  < scripts/phase9-sql.sql | tee "$SQL_OUT"
if grep -qE 'S FAIL|ERROR:' "$SQL_OUT"; then
  echo "PHASE 9 SQL FAILED"
  exit 1
fi
SQL_N=$(grep -cE 'S PASS' "$SQL_OUT")
echo "SQL assertions passed: $SQL_N"
[ "$SQL_N" = "7" ] || { echo "PHASE 9 SQL FAILED (expected 7 assertions, got $SQL_N)"; exit 1; }

echo "== Phase 9 RLS spot-checks =="
B_SEES=$(docker exec -e PGPASSWORD="${POS_APP_PASSWORD}" "$DB_CONTAINER" psql -q -U pos_app -d "$STAGING_DB" -tAc \
  "BEGIN; SELECT set_config('app.tenant_id', '$B_TENANT_ID', true); SELECT (SELECT count(*) FROM journal_entries) + (SELECT count(*) FROM expenses) + (SELECT count(*) FROM khata_entries); COMMIT;" | grep -E '^[0-9]+$' | tail -1)
echo "tenant B context sees journal/expenses/khata rows (want 0 — A has many, B has none): $B_SEES"
[ "$B_SEES" = "0" ] || { echo "RLS SPOT-CHECK FAILED (B)"; exit 1; }
NONE_SEES=$(docker exec -e PGPASSWORD="${POS_APP_PASSWORD}" "$DB_CONTAINER" \
  psql -U pos_app -d "$STAGING_DB" -tAc "SELECT count(*) FROM journal_entries" | tail -1)
echo "no tenant context (pos_app) sees journal entries (want 0): $NONE_SEES"
[ "$NONE_SEES" = "0" ] || { echo "RLS SPOT-CHECK FAILED (none)"; exit 1; }

echo "PHASE 9 TESTS: ALL PASSED"
