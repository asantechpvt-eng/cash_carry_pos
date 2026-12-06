#!/usr/bin/env bash
# Phase 6 (Waiter & Delivery) test suite for STAGING.
#   Setup  -> fresh fixture branch for tenant A (psql) + waiter/rider
#             users seeded via scripts/phase6-seed.mjs
#   HTTP   -> scripts/phase6-http.mjs (waiter flow, delivery lifecycle,
#             settlement, isolation)
#   SQL    -> scripts/phase6-sql.sql as pos_app under RLS (settlement
#             snapshot re-derived from raw payments/assignments)
# Prereqs: staging stack up with migration 007 applied + app rebuilt,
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

echo "== Setup: fixture branch + waiter/rider users for tenant A =="
RUN_TS=$(date +%s)
P6_BRANCH_ID=$(sql_super "INSERT INTO branches (tenant_id, name, code) VALUES ('$A_TENANT_ID', 'P6 Branch $RUN_TS', 'P6-$RUN_TS') RETURNING id")
if [ -z "$P6_BRANCH_ID" ]; then
  echo "FAIL  could not create the fixture branch"
  exit 1
fi
echo "fixture branch: $P6_BRANCH_ID"

FRAG=$(mktemp)
docker run --rm \
  --network asantech_posnet \
  -v "$PWD/scripts:/src:ro" \
  -v "$FRAG:/out/frag.txt" \
  -e DATABASE_URL="postgres://${PGUSER}:${POSTGRES_PASSWORD}@db_staging:5432/${STAGING_DB}" \
  -e TENANT_ID="$A_TENANT_ID" \
  -e FRAGMENT_FILE=/out/frag.txt \
  node:20-alpine \
  sh -c "cp -r /src /tmp/work && cd /tmp/work && npm install --no-save --no-audit --no-fund pg bcryptjs >/dev/null 2>&1 && node phase6-seed.mjs" \
  || { echo "FAIL  phase6 seed failed"; exit 1; }

COMBINED=$(mktemp)
cat "$USERS_FILE" "$FRAG" > "$COMBINED"
echo "P6_BRANCH_ID=$P6_BRANCH_ID" >> "$COMBINED"
chmod 600 "$COMBINED"
RIDER_A_ID=$(grep '^P6_RIDERA_ID=' "$COMBINED" | cut -d= -f2)

run_node() {
  docker run --rm \
    --network asantech_posnet \
    -v "$PWD/scripts:/src:ro" \
    -v "$COMBINED:/run/test-users.txt:ro" \
    --env-file "$COMBINED" \
    -e APP_BASE="http://app_staging:3000" \
    node:20-alpine \
    sh -c "cp -r /src /tmp/work && cd /tmp/work && npm install --no-save --no-audit --no-fund pg bcryptjs >/dev/null 2>&1 && node $1"
}

echo "== HTTP assertions (waiter flow + delivery lifecycle + settlement) =="
run_node phase6-http.mjs || FAIL=1

echo "== SQL assertions (RLS as pos_app) =="
SQL_OUT=$(mktemp)
docker exec -i -e PGPASSWORD="${POS_APP_PASSWORD}" "$DB_CONTAINER" \
  psql -U pos_app -d "$STAGING_DB" -v ON_ERROR_STOP=0 \
    -v tenant_a="$A_TENANT_ID" \
    -v tenant_b="$B_TENANT_ID" \
    -v rider_a="$RIDER_A_ID" \
  < scripts/phase6-sql.sql 2>&1 | tee "$SQL_OUT" | grep -E 'PASS|FAIL|ERROR' || true
if grep -q 'FAIL' "$SQL_OUT"; then FAIL=1; fi
if ! grep -q 'PASS S9' "$SQL_OUT"; then
  echo "FAIL  SQL assertions did not run to completion"
  FAIL=1
fi

rm -f "$FRAG" "$COMBINED" "$SQL_OUT"
if [ "$FAIL" -eq 0 ]; then
  echo "== PHASE 6 SUITE: ALL PASSED =="
else
  echo "== PHASE 6 SUITE: FAILURES =="
fi
exit $FAIL
