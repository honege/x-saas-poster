#!/usr/bin/env bash
# X-Driver One-Shot Real Xserver MariaDB Migration & Verification Script
# Prerequisites:
#   1. User has created MariaDB DB `tkdzap_xdriver` and user `tkdzap_xdriver` in Xserver Server Panel
#   2. /home/tkdzap/apps/x-driver/.env has valid DATABASE_URL & BYOK_ENCRYPTION_KEY (chmod 600)
#   3. Encrypted backup JSON + decryption key are staged in /home/tkdzap/backups/x-driver/ (chmod 600)
#
# Usage:
#   /bin/bash /home/tkdzap/apps/x-driver/cli/migrate-to-xserver-mariadb.sh \
#     /home/tkdzap/backups/x-driver/xdriver_mariadb_ready_20261219_final.json.enc.json \
#     /home/tkdzap/backups/x-driver/BACKUP_DECRYPTION_KEY_LOCAL_ONLY.key

set -euo pipefail

BACKUP_FILE="${1:-}"
KEY_FILE="${2:-}"

if [ -z "$BACKUP_FILE" ] || [ -z "$KEY_FILE" ]; then
  echo "Usage: $0 <encrypted-backup-json> <backup-decryption-key-file>" >&2
  exit 2
fi

APP_DIR="/home/tkdzap/apps/x-driver"
NODE_BIN="${APP_DIR}/runtime/node/bin/node"
NPX_BIN="${APP_DIR}/runtime/node/bin/npx"
export PATH="${APP_DIR}/runtime/node/bin:$PATH"

if [ ! -f "${APP_DIR}/.env" ]; then
  echo "[ERROR] ${APP_DIR}/.env not found. Populate it from env.xserver.example first." >&2
  exit 1
fi

set -a
# shellcheck disable=SC1091
source "${APP_DIR}/.env"
set +a

if [ "${X_API_DISPATCH_ENABLED:-false}" = "true" ]; then
  echo "[ERROR] Refusing migration while X_API_DISPATCH_ENABLED=true. Set to false first." >&2
  exit 1
fi

cd "${APP_DIR}/cli"

echo "=== [1/3] Applying Prisma MariaDB Migration ==="
"$NPX_BIN" prisma migrate deploy --schema="${APP_DIR}/cli/prisma/schema.prisma"

echo "=== [2/3] Importing Phase 2 Final Encrypted Backup into Xserver MariaDB ==="
"$NODE_BIN" "${APP_DIR}/cli/migrate-from-final-backup.cjs" \
  --backup="$BACKUP_FILE" \
  --key-file="$KEY_FILE"

echo "=== [3/3] Running Strictly READ-ONLY Integrity & 37/37 BYOK Verification ==="
"$NODE_BIN" "${APP_DIR}/cli/xserver-cli-runner.cjs" --mode=health-check
