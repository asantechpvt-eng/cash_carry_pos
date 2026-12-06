#!/bin/bash
# Cashcarry instance env generation — runs ON THE VPS.
# Reads the DB passwords from the RUNNING shared app container's env and
# writes /opt/cashcarry-pos/.env. NEVER prints a secret value — output is only
# OK/FAIL markers and t/f privilege flags.
set -euo pipefail

ENV_JSON=$(docker inspect asantech-pos-app-1 --format '{{json .Config.Env}}')
DB_URL=$(echo "$ENV_JSON" | python3 -c "import sys,json; e=json.load(sys.stdin); print([v.split('=',1)[1] for v in e if v.startswith('DATABASE_URL=')][0])")
DB_URL_APP=$(echo "$ENV_JSON" | python3 -c "import sys,json; e=json.load(sys.stdin); print([v.split('=',1)[1] for v in e if v.startswith('DATABASE_URL_APP=')][0])")

# Swap the database name asantech_pos -> asantech_pos_cashcarry (trailing path only)
CASHCARRY_DATABASE_URL="${DB_URL%asantech_pos}asantech_pos_cashcarry"
CASHCARRY_DATABASE_URL_APP="${DB_URL_APP%asantech_pos}asantech_pos_cashcarry"

AUTH_SECRET=$(openssl rand -hex 32)
PUBLISH_KEY=$(openssl rand -hex 16)

mkdir -p /opt/cashcarry-pos
cat > /opt/cashcarry-pos/.env <<EOF
NEXT_PUBLIC_REALTIME_URL=https://cashcarry-realtime.asanaipos.com
CASHCARRY_DATABASE_URL=${CASHCARRY_DATABASE_URL}
CASHCARRY_DATABASE_URL_APP=${CASHCARRY_DATABASE_URL_APP}
CASHCARRY_AUTH_SECRET=${AUTH_SECRET}
CASHCARRY_REALTIME_PUBLISH_KEY=$PUBLISH_KEY
EOF
chmod 600 /opt/cashcarry-pos/.env
echo "ENV_OK"

# pos_app privileges on the cashcarry DB (grant anything missing — idempotent)
docker exec -i asantech-pos-db-1 psql -U pos -d asantech_pos_cashcarry -q -v ON_ERROR_STOP=1 <<'SQL'
GRANT CONNECT ON DATABASE asantech_pos_cashcarry TO pos_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO pos_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO pos_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO pos_app;
SQL
echo "GRANTS_OK"

# Privilege flags (t/f only, no values)
docker exec asantech-pos-db-1 psql -U pos -d asantech_pos_cashcarry -tA -c "SELECT 'connect=' || has_database_privilege('pos_app','asantech_pos_cashcarry','CONNECT') || ' menu_items=' || has_table_privilege('pos_app','menu_items','SELECT,INSERT,UPDATE,DELETE') || ' orders=' || has_table_privilege('pos_app','orders','SELECT,INSERT,UPDATE,DELETE') || ' auth_lookup=' || has_function_privilege('pos_app','auth_lookup(text)','EXECUTE');"

# Live read probe as pos_app (password passed via env, never printed)
APP_PASS="${DB_URL_APP#*://pos_app:}"
APP_PASS="${APP_PASS%%@*}"
docker exec -e PGPASSWORD="$APP_PASS" asantech-pos-db-1 psql -U pos_app -d asantech_pos_cashcarry -tA -c "SELECT 'pos_app_read_tenants=' || count(*) FROM tenants;"
docker exec -e PGPASSWORD="$APP_PASS" asantech-pos-db-1 psql -U pos_app -d asantech_pos_cashcarry -tA -c "SELECT 'pos_app_read_items=' || count(*) FROM menu_items;"
echo "PROBE_DONE"
