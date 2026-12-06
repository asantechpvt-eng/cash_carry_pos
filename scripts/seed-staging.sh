#!/usr/bin/env bash
# Seed the STAGING database with two test tenants (A/B) and write their
# credentials to STAGING_TEST_USERS.txt in the project root (chmod 600).
# Runs the seed in an ephemeral Node container on the compose network —
# nothing is installed on the host.
set -euo pipefail
cd "$(dirname "$0")/.."

set -a; . ./.env; set +a

docker run --rm \
  --network asantech_posnet \
  -v "$PWD/scripts:/src:ro" \
  -v "$PWD:/out" \
  -e DATABASE_URL="postgres://${POSTGRES_USER:-pos}:${POSTGRES_PASSWORD}@db_staging:5432/${POSTGRES_DB_STAGING:-asantech_pos_staging}" \
  -e TEST_USERS_FILE=/out/STAGING_TEST_USERS.txt \
  node:20-alpine \
  sh -c "cp -r /src /tmp/work && cd /tmp/work && npm install --no-save --no-audit --no-fund pg bcryptjs >/dev/null 2>&1 && node seed.mjs"

chmod 600 STAGING_TEST_USERS.txt
echo "seed complete (credentials in STAGING_TEST_USERS.txt, chmod 600)"
