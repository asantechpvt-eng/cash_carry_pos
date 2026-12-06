#!/usr/bin/env bash
# AsanTech POS watchdog — the monitoring/alerting path until Uptime
# Kuma is given an admin account by the owner (Kuma ships in the
# stack and is healthy, but it was never initialized, and an agent
# must not invent credentials for it).
#
# Runs every 30 minutes from root's cron and checks:
#   1. the latest production backup in /var/backups/asantech is
#      younger than 26 hours (the backup cron runs daily at 03:00)
#   2. the offsite-failure flag /var/backups/.OFFSITE_FAILED (written
#      by asantech-backup.sh when the Google Drive sync fails) is
#      absent
#   3. production /login answers HTTP 200 locally through Caddy
#   4. every production container is running
# Every run appends one line to /var/log/asantech-watchdog.log; a
# failing run also exits non-zero (cron surfaces it) and logs one
# FAIL line per problem. That log + exit code ARE the alert for now.
#
# Paths/thresholds are env-overridable (used to test the failure
# branch): WATCHDOG_BACKUP_DIR, WATCHDOG_FLAG_FILE, WATCHDOG_LOG_FILE,
# WATCHDOG_APP_URL, WATCHDOG_APP_RESOLVE, WATCHDOG_MAX_BACKUP_AGE_HOURS,
# WATCHDOG_COMPOSE_DIR.
set -uo pipefail

BACKUP_DIR="${WATCHDOG_BACKUP_DIR:-/var/backups/asantech}"
FLAG_FILE="${WATCHDOG_FLAG_FILE:-/var/backups/.OFFSITE_FAILED}"
LOG_FILE="${WATCHDOG_LOG_FILE:-/var/log/asantech-watchdog.log}"
APP_URL="${WATCHDOG_APP_URL:-https://app.asantech.local/login}"
APP_RESOLVE="${WATCHDOG_APP_RESOLVE:-app.asantech.local:443:127.0.0.1}"
MAX_BACKUP_AGE_HOURS="${WATCHDOG_MAX_BACKUP_AGE_HOURS:-26}"
COMPOSE_DIR="${WATCHDOG_COMPOSE_DIR:-/opt/asantech-pos}"

problems=()
age_hours="?"
latest=$(ls -t "$BACKUP_DIR"/asantech_pos-*.sql.gz 2>/dev/null | head -1)
if [ -z "${latest:-}" ]; then
  problems+=("no production backup found in $BACKUP_DIR")
else
  age_hours=$(( ($(date +%s) - $(stat -c %Y "$latest")) / 3600 ))
  if [ "$age_hours" -ge "$MAX_BACKUP_AGE_HOURS" ]; then
    problems+=("latest backup is ${age_hours}h old (>= ${MAX_BACKUP_AGE_HOURS}h): $latest")
  fi
fi

if [ -e "$FLAG_FILE" ]; then
  problems+=("offsite backup failure flag present: $FLAG_FILE")
fi

code=$(curl -sk --noproxy '*' --resolve "$APP_RESOLVE" -o /dev/null -w '%{http_code}' --max-time 15 "$APP_URL" || echo "000")
if [ "$code" != "200" ]; then
  problems+=("prod /login returned $code (expected 200)")
fi

down=$(cd "$COMPOSE_DIR" && docker compose -f docker-compose.yml ps --format '{{.Service}} {{.State}}' 2>/dev/null | awk '$2 != "running" {print $1}' | paste -sd, -)
if [ -n "${down:-}" ]; then
  problems+=("containers not running: $down")
fi

ts=$(date '+%Y-%m-%d %H:%M:%S %Z')
if [ "${#problems[@]}" -eq 0 ]; then
  echo "$ts OK backup_age=${age_hours}h login=200 containers=up" >> "$LOG_FILE"
  exit 0
fi
for p in "${problems[@]}"; do
  echo "$ts FAIL $p" >> "$LOG_FILE"
  echo "watchdog: $p" >&2
done
exit 1
