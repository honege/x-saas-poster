#!/bin/bash
# X-Driver External Cron Runner for Xserver (Zero-Overlap + Bearer Auth)
# Usage:
#   /bin/bash /home/tkdzap/bin/xdriver-cron-runner.sh <job_name> <api_path> [max_time_sec]
# Example crontab entries (enable ONLY simultaneously with removing matching entries from Vercel vercel.json):
#   * * * * *   /bin/bash /home/tkdzap/bin/xdriver-cron-runner.sh worker /api/cron/worker 55
#   */5 * * * * /bin/bash /home/tkdzap/bin/xdriver-cron-runner.sh auto-reply /api/cron/auto-reply 120
#   0 3 * * *   /bin/bash /home/tkdzap/bin/xdriver-cron-runner.sh daily-schedule /api/cron/daily-schedule 60

set -u

JOB_NAME="${1:-}"
API_PATH="${2:-}"
MAX_TIME="${3:-55}"

if [ -z "$JOB_NAME" ] || [ -z "$API_PATH" ]; then
  echo "Usage: $0 <job_name> <api_path> [max_time_sec]" >&2
  exit 2
fi

ENV_FILE="/home/tkdzap/.xdriver-cron.env"
LOG_FILE="/home/tkdzap/logs/xdriver-${JOB_NAME}.log"
LOCK_FILE="/tmp/xdriver-cron-${JOB_NAME}.lock"
BASE_URL="https://x-driver.toolking.jp"

mkdir -p /home/tkdzap/logs

if [ -f "$ENV_FILE" ]; then
  # Must contain: CRON_SECRET="..." (chmod 600)
  # shellcheck disable=SC1090
  source "$ENV_FILE"
fi

if [ -z "${CRON_SECRET:-}" ]; then
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] ERROR: CRON_SECRET is missing" >> "$LOG_FILE"
  chmod 600 "$LOG_FILE" 2>/dev/null || true
  exit 1
fi

# Prevent overlapping execution
exec 9>"$LOCK_FILE"
if ! /usr/bin/flock -n 9; then
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] SKIPPED: previous ${JOB_NAME} run still active" >> "$LOG_FILE"
  exit 0
fi

NOW=$(date '+%Y-%m-%d %H:%M:%S')
HTTP_STATUS=$(/usr/bin/curl -sS -o /dev/null -w "%{http_code}" -X GET "${BASE_URL}${API_PATH}" \
  -H "Authorization: Bearer ${CRON_SECRET}" \
  --max-time "$MAX_TIME" 2>&1)

echo "[$NOW] job=${JOB_NAME} path=${API_PATH} status=${HTTP_STATUS}" >> "$LOG_FILE"
chmod 600 "$LOG_FILE" 2>/dev/null || true
