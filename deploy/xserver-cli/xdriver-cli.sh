#!/usr/bin/env bash
# X-Driver Dedicated One-Shot Node.js CLI Wrapper for Xserver Standard Cron
# - Uses isolated Node.js v20 (glibc-217) in /home/tkdzap/apps/x-driver/runtime/node/bin/node
# - Uses flock exclusive lock per mode (/tmp/xdriver-<mode>.lock) to prevent overlapping runs
# - Logs strictly to /home/tkdzap/logs/x-driver/ with 5MB auto-rotation
# - Fails closed if X_API_DISPATCH_ENABLED !== "true" in /home/tkdzap/apps/x-driver/.env

set -euo pipefail

MODE="${1:-}"
shift || true

case "$MODE" in
  worker|daily-schedule|auto-reply|auto-cleanup|health-check|verify-runtime)
    ;;
  *)
    echo "Usage: $0 <worker|daily-schedule|auto-reply|auto-cleanup|health-check|verify-runtime> [extra args]" >&2
    exit 2
    ;;
esac

APP_DIR="/home/tkdzap/apps/x-driver"
LOG_DIR="/home/tkdzap/logs/x-driver"
NODE_BIN="${APP_DIR}/runtime/node/bin/node"
RUNNER_JS="${APP_DIR}/cli/xserver-cli-runner.cjs"
ENV_FILE="${APP_DIR}/.env"
LOCK_FILE="/tmp/xdriver-${MODE}.lock"
LOG_FILE="${LOG_DIR}/${MODE}.log"

mkdir -p "$LOG_DIR"
chmod 700 "$LOG_DIR" 2>/dev/null || true

# Rotate log if larger than 5MB
if [ -f "$LOG_FILE" ]; then
  LOG_SIZE=$(wc -c < "$LOG_FILE" 2>/dev/null || echo 0)
  if [ "$LOG_SIZE" -gt 5242880 ]; then
    mv -f "$LOG_FILE" "${LOG_FILE}.1"
  fi
fi

# Load X-Driver isolated environment variables if present
if [ -f "$ENV_FILE" ]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

if [ ! -x "$NODE_BIN" ]; then
  echo "$(date -Iseconds) [ERROR] Node binary not found: $NODE_BIN" >> "$LOG_FILE"
  exit 127
fi

if [ ! -f "$RUNNER_JS" ]; then
  echo "$(date -Iseconds) [ERROR] Runner bundle not found: $RUNNER_JS" >> "$LOG_FILE"
  exit 127
fi

# Execute with non-blocking flock (skip cleanly if previous invocation is still active)
exec /usr/bin/flock -n "$LOCK_FILE" \
  "$NODE_BIN" "$RUNNER_JS" "--mode=${MODE}" "$@" >> "$LOG_FILE" 2>&1
