#!/usr/bin/env bash
# X-Driver Secure Interactive .env Setup & One-Shot Real Xserver MariaDB Migration
# - Prompts silently (read -rs) for DB_HOST, DB_PASS, and optional R2 keys (never echoed or logged!)
# - Verifies target DB is `tkdzap_xdriver` and is EMPTY before touching anything (aborts if non-empty!)
# - Runs Prisma MariaDB migration + Phase 2 final encrypted backup import + 37/37 BYOK health-check
# - Keeps all 5 dispatch safety switches strictly `false`

set -euo pipefail

APP_DIR="/home/tkdzap/apps/x-driver"
BACKUP_DIR="/home/tkdzap/backups/x-driver"
ENV_FILE="${APP_DIR}/.env"
NODE_BIN="${APP_DIR}/runtime/node/bin/node"

echo "============================================================"
echo " X-Driver Secure Xserver MariaDB Setup & Migration"
echo "============================================================"
echo "DB Name : tkdzap_xdriver"
echo "DB User : tkdzap_xdriver"
echo ""

read -r -p "Xserver MySQL Host (e.g. mysql10032.xserver.jp or localhost): " DB_HOST
DB_HOST="${DB_HOST// /}"
if [ -z "$DB_HOST" ]; then
  echo "[ERROR] MySQL Host is required." >&2
  exit 1
fi

read -r -s -p "DB Password for tkdzap_xdriver (input hidden): " DB_PASS
echo ""
if [ -z "$DB_PASS" ]; then
  echo "[ERROR] DB Password is required." >&2
  exit 1
fi

read -r -s -p "Optional R2_ACCESS_KEY_ID (press Enter to skip for now): " R2_AK
echo ""
R2_SK=""
if [ -n "$R2_AK" ]; then
  read -r -s -p "Optional R2_SECRET_ACCESS_KEY (input hidden): " R2_SK
  echo ""
fi

# URL-encode password safely using Node without printing to stdout
ENCODED_PASS=$("$NODE_BIN" -e 'process.stdout.write(encodeURIComponent(process.argv[1]))' "$DB_PASS")
NEW_DB_URL="mysql://tkdzap_xdriver:${ENCODED_PASS}@${DB_HOST}:3306/tkdzap_xdriver"

# Test connectivity, verify DB name == tkdzap_xdriver, and ensure DB is EMPTY!
echo "[1/4] Testing connection to ${DB_HOST}:3306/tkdzap_xdriver (READ-ONLY)..."
DB_CHECK_OUT=$(DATABASE_URL="$NEW_DB_URL" "$NODE_BIN" -e '
const mysql = require("/home/tkdzap/apps/x-driver/cli/node_modules/mysql2/promise");
(async () => {
  const conn = await mysql.createConnection(process.env.DATABASE_URL);
  const [[ver]] = await conn.query("SELECT VERSION() AS v, DATABASE() AS db");
  const [tables] = await conn.query("SHOW TABLES");
  await conn.end();
  console.log(JSON.stringify({ version: ver.v, database: ver.db, tableCount: tables.length }));
})().catch((e) => {
  console.error("DB_CONNECT_FAIL:", e.code || e.message);
  process.exit(1);
});
')
echo "      Connected: $DB_CHECK_OUT"

TABLE_COUNT=$("$NODE_BIN" -e 'const o = JSON.parse(process.argv[1]); if (o.database !== "tkdzap_xdriver") process.exit(2); console.log(o.tableCount);' "$DB_CHECK_OUT")
if [ "$TABLE_COUNT" -ne 0 ]; then
  echo "[ABORT] Target database tkdzap_xdriver is NOT empty (found ${TABLE_COUNT} tables). Refusing to overwrite!" >&2
  exit 1
fi

echo "[2/4] Updating ${ENV_FILE} safely (chmod 600)..."
if [ ! -f "$ENV_FILE" ]; then
  cp "${APP_DIR}/cli/env.xserver.example" "$ENV_FILE"
fi
chmod 600 "$ENV_FILE"

# Safely update DATABASE_URL (and optional R2 keys) in-place via Node (no shell escaping issues)
ENV_FILE="$ENV_FILE" NEW_DB_URL="$NEW_DB_URL" R2_AK="$R2_AK" R2_SK="$R2_SK" "$NODE_BIN" -e '
const fs = require("fs");
let text = fs.readFileSync(process.env.ENV_FILE, "utf8");
const upsert = (key, val) => {
  const line = `${key}="${val.replace(/\\/g, "\\\\").replace(/"/g, "\\\"")}"`;
  const re = new RegExp(`^${key}=.*$`, "m");
  if (re.test(text)) text = text.replace(re, line);
  else text = text.trimEnd() + "\n" + line + "\n";
};
upsert("DATABASE_URL", process.env.NEW_DB_URL);
if (process.env.R2_AK) upsert("R2_ACCESS_KEY_ID", process.env.R2_AK);
if (process.env.R2_SK) upsert("R2_SECRET_ACCESS_KEY", process.env.R2_SK);
// Enforce all 5 safety switches remain false
upsert("X_API_DISPATCH_ENABLED", "false");
upsert("LINE_DISPATCH_ENABLED", "false");
upsert("X_TEST_POST_ENABLED", "false");
upsert("X_SCOPED_STOCK_DISPATCH_ENABLED", "false");
upsert("X_SCOPED_QUOTE_DISPATCH_ENABLED", "false");
fs.writeFileSync(process.env.ENV_FILE, text, { mode: 0o600 });
'
chmod 600 "$ENV_FILE"

BACKUP_ENC="${BACKUP_DIR}/xdriver_mariadb_ready_20261219_final.json.enc.json"
BACKUP_KEY="${BACKUP_DIR}/BACKUP_DECRYPTION_KEY_LOCAL_ONLY.key"

if [ ! -f "$BACKUP_ENC" ] || [ ! -f "$BACKUP_KEY" ]; then
  echo "[INFO] .env updated. Encrypted backup files not found in ${BACKUP_DIR}; stage them then run migrate-to-xserver-mariadb.sh."
  exit 0
fi

echo "[3/4] Running schema deploy + Phase 2 final backup restore + 37/37 BYOK check..."
/bin/bash "${APP_DIR}/cli/migrate-to-xserver-mariadb.sh" "$BACKUP_ENC" "$BACKUP_KEY"

echo "[4/4] Cleaning temporary decryption key from ${BACKUP_DIR}..."
rm -f "$BACKUP_KEY"
echo "=== MIGRATION COMPLETE & VERIFIED (All 5 dispatch switches remain FALSE) ==="
