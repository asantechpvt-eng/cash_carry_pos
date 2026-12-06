#!/bin/bash
# AsanTech POS - daily DB backup (Blueprint section 4, 3-2-1)
# Local: daily files, 7-day retention. Monthly copy on the 1st, kept ~6 months.
# Offsite: whole folder mirrored to Google Drive through encrypted rclone remote (backupcrypt).
set -euo pipefail
cd /opt/asantech-pos
set -a; . ./.env; set +a
BACKUP_DIR=/var/backups/asantech
mkdir -p "$BACKUP_DIR/monthly"
TS=$(date +%Y%m%d-%H%M%S)
OUT="$BACKUP_DIR/asantech_pos-$TS.sql.gz"
docker compose exec -T db pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" | gzip > "$OUT"
if [ "$(date +%d)" = "01" ]; then cp "$OUT" "$BACKUP_DIR/monthly/"; fi
find "$BACKUP_DIR" -maxdepth 1 -name "asantech_pos-*.sql.gz" -mtime +7 -delete
find "$BACKUP_DIR/monthly" -name "asantech_pos-*.sql.gz" -mtime +186 -delete
echo "backup written: $OUT ($(du -h "$OUT" | cut -f1))"
if rclone sync "$BACKUP_DIR" backupcrypt: --transfers 2 --log-level NOTICE; then
  rm -f /var/backups/.OFFSITE_FAILED
  echo "offsite sync OK: Google Drive (encrypted)"
else
  touch /var/backups/.OFFSITE_FAILED
  echo "offsite sync FAILED - see flag /var/backups/.OFFSITE_FAILED" >&2
fi
