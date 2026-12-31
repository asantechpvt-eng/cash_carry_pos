#!/bin/sh
# Build the Offline POS package tarball for the Ubuntu counter PC.
# Run from the repo root:  sh offline/package.sh
# Output: offline/dist/cash-carry-offline-pos.tar.gz
set -eu
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if [ "${SKIP_BUILD:-0}" = "1" ]; then
  echo "Skipping app build (SKIP_BUILD=1), using existing .next"
else
  echo "Building POS app..."
  (cd apps/app && NODE_ENV=production ../../node_modules/.bin/next build)
fi

STAGE="$ROOT/offline/dist/cash-carry-offline-pos"
rm -rf "$STAGE"
mkdir -p "$STAGE/offline/sql" "$STAGE/infra/db" "$STAGE/app" "$STAGE/node_modules"

# App: Next standalone output + static assets + public files.
cp -a apps/app/.next/standalone/. "$STAGE/app/"
mkdir -p "$STAGE/app/apps/app/.next"
cp -a apps/app/.next/static "$STAGE/app/apps/app/.next/static"
cp -a apps/app/public "$STAGE/app/apps/app/public"

# Offline launcher, printer, seed, sync and docs.
cp offline/launcher.mjs offline/printer.mjs offline/seed.mjs offline/sync.mjs offline/sync-worker.mjs offline/sync-history.mjs offline/sync-compare.mjs offline/sync-config.mjs offline/live-import.mjs offline/sale-payload.mjs offline/money-queue.mjs offline/money-payload.mjs offline/branch-repair.mjs offline/local-login-repair.mjs offline/cash-extra-correction.mjs offline/server-account.mjs offline/user-name.mjs offline/sync-merge.mjs offline/sync-categories.mjs offline/master-queue.mjs offline/record-queue.mjs offline/record-payload.mjs offline/sync-settings-sync.mjs offline/sync-tombstones.mjs offline/backup.mjs \
   offline/README.md offline/SYNC.md "$STAGE/offline/"
cp offline/sql/*.sql "$STAGE/offline/sql/"

# Database structure files (applied on first start).
cp -a infra/db/init "$STAGE/infra/db/init"

# Modules the offline scripts import directly.
for mod in pg pg-pool pg-protocol pg-types pg-connection-string pgpass \
           pg-cloudflare pg-int8 postgres-array postgres-bytea \
           postgres-date postgres-interval split2 xtend bcryptjs; do
  if [ -d "node_modules/$mod" ]; then cp -a "node_modules/$mod" "$STAGE/node_modules/$mod"; fi
done

cat > "$STAGE/start-offline-pos.sh" <<'EOF'
#!/bin/sh
# Start the Offline POS: database + printer + app, one command.
cd "$(dirname "$0")"
exec node offline/launcher.mjs
EOF
chmod +x "$STAGE/start-offline-pos.sh"
cp offline/README.md "$STAGE/README.md"

cd "$ROOT/offline/dist"
tar -czf cash-carry-offline-pos.tar.gz cash-carry-offline-pos
echo "Package: offline/dist/cash-carry-offline-pos.tar.gz"
ls -lh cash-carry-offline-pos.tar.gz
sha256sum cash-carry-offline-pos.tar.gz
