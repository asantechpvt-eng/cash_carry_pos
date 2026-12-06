#!/usr/bin/env bash
# Tenant-isolation test suite for STAGING.
#   HTTP assertions 1, 2, 4, 5 -> scripts/isolation-http.mjs
#   SQL  assertion  3 (+3b control) -> psql as pos_app against db_staging
# Prereqs: staging stack is up and scripts/seed-staging.sh has been run.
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
  node /src/isolation-http.mjs /run/test-users.txt || FAIL=1

echo "== SQL assertion 3 (RLS as pos_app, tenant context = B) =="
# Source the seeded ids without printing any credentials.
A_TENANT_ID=$(grep '^A_TENANT_ID=' "$USERS_FILE" | cut -d= -f2)
B_TENANT_ID=$(grep '^B_TENANT_ID=' "$USERS_FILE" | cut -d= -f2)
A_BRANCH=$(grep '^A_BRANCH_NAME=' "$USERS_FILE" | cut -d= -f2)

DB_CONTAINER=$(docker ps --format '{{.Names}}' | grep 'db_staging' | head -1)
if [ -z "$DB_CONTAINER" ]; then
  echo "FAIL  3. db_staging container not found"
  exit 1
fi

sql_as_app() {
  # $1 = tenant id context, $2 = SQL to run after setting the context
  # Output lines: the set_config value, the query result, then COMMIT —
  # keep only purely numeric lines and take the last one (the count).
  docker exec -e PGPASSWORD="${POS_APP_PASSWORD}" "$DB_CONTAINER" \
    psql -U pos_app -d "$STAGING_DB" -tAc \
    "BEGIN; SELECT set_config('app.tenant_id', '$1', true); $2; COMMIT;" \
    | grep -xE '[0-9]+' | tail -1
}

COUNT_B=$(sql_as_app "$B_TENANT_ID" "SELECT count(*) FROM branches WHERE name = '${A_BRANCH}'")
if [ "$COUNT_B" = "0" ]; then
  echo "PASS  3. as pos_app with tenant=B, SELECT branches returns 0 of A's rows (count=$COUNT_B)"
else
  echo "FAIL  3. as pos_app with tenant=B, SELECT branches returned A's rows (count=$COUNT_B)"
  FAIL=1
fi

COUNT_A=$(sql_as_app "$A_TENANT_ID" "SELECT count(*) FROM branches WHERE name = '${A_BRANCH}'")
if [ "$COUNT_A" = "1" ]; then
  echo "PASS  3b. control: with tenant=A the same query returns A's branch (count=$COUNT_A)"
else
  echo "FAIL  3b. control: with tenant=A expected count 1, got $COUNT_A"
  FAIL=1
fi

COUNT_NONE=$(docker exec -e PGPASSWORD="${POS_APP_PASSWORD}" "$DB_CONTAINER" \
  psql -U pos_app -d "$STAGING_DB" -tAc "SELECT count(*) FROM branches;" | tail -1)
if [ "$COUNT_NONE" = "0" ]; then
  echo "PASS  3c. with NO tenant context set, pos_app sees 0 branches (count=$COUNT_NONE)"
else
  echo "FAIL  3c. with no tenant context expected 0, got $COUNT_NONE"
  FAIL=1
fi

if [ "$FAIL" = "0" ]; then
  echo "== ISOLATION SUITE: ALL PASSED =="
else
  echo "== ISOLATION SUITE: FAILURES PRESENT =="
fi
exit $FAIL
