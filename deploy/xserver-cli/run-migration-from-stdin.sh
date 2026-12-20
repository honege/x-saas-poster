#!/usr/bin/env bash
# Remote helper invoked by deploy/xserver-cli/run-xserver-db-migration.ps1
# Reads base64 JSON credentials strictly from STDIN (never argv, never logged, never saved to bash history).

set -euo pipefail

APP="/home/tkdzap/apps/x-driver"
BACKUP_DIR="/home/tkdzap/backups/x-driver"
NODE_BIN="${APP}/runtime/node/bin/node"
export PATH="${APP}/runtime/node/bin:$PATH"

echo "=== [1/4] Verifying MySQL 5.7 connection & ensuring tkdzap_xdriver is EMPTY ==="
"$NODE_BIN" -e '
const fs = require("fs");
const mysql = require("/home/tkdzap/apps/x-driver/cli/node_modules/mysql2/promise");
const b64 = fs.readFileSync(0, "utf8").trim();
if (!b64) {
  console.error("ABORT: Empty stdin payload.");
  process.exit(1);
}
const cfg = JSON.parse(Buffer.from(b64, "base64").toString("utf8"));
const encodedPass = encodeURIComponent(cfg.dbPass);
const dbUrl = `mysql://${encodeURIComponent(cfg.dbUser)}:${encodedPass}@${cfg.dbHost}:3306/${cfg.dbName}`;

(async () => {
  const conn = await mysql.createConnection({ uri: dbUrl, timezone: "Z" });
  const [[info]] = await conn.query(
    "SELECT VERSION() AS version, DATABASE() AS db, @@character_set_database AS charset, @@innodb_large_prefix AS largePrefix, @@innodb_default_row_format AS rowFormat"
  );
  const [tables] = await conn.query("SHOW TABLES");
  await conn.end();

  console.log(JSON.stringify({
    connected: true,
    database: info.db,
    version: info.version,
    charset: info.charset,
    innodbLargePrefix: info.largePrefix,
    innodbDefaultRowFormat: info.rowFormat,
    tableCount: tables.length,
  }, null, 2));

  if (info.db !== "tkdzap_xdriver") {
    console.error("ABORT: Connected database is not tkdzap_xdriver.");
    process.exit(2);
  }
  if (tables.length !== 0) {
    console.error(`ABORT: Database tkdzap_xdriver is NOT empty (${tables.length} tables found). Refusing overwrite.`);
    process.exit(3);
  }

  const envPath = "/home/tkdzap/apps/x-driver/.env";
  let envText = fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf8").replace(/\r\n?/g, "\n") : "";
  const upsert = (k, v) => {
    const line = `${k}="${String(v).replace(/\\/g, "\\\\").replace(/"/g, "\\\"")}"`;
    const re = new RegExp(`^${k}=.*$`, "m");
    envText = re.test(envText) ? envText.replace(re, line) : (envText.trimEnd() + "\n" + line + "\n");
  };
  upsert("DATABASE_URL", dbUrl);
  if (cfg.r2Ak) upsert("R2_ACCESS_KEY_ID", cfg.r2Ak);
  if (cfg.r2Sk) upsert("R2_SECRET_ACCESS_KEY", cfg.r2Sk);
  upsert("X_API_DISPATCH_ENABLED", "false");
  upsert("LINE_DISPATCH_ENABLED", "false");
  upsert("X_TEST_POST_ENABLED", "false");
  upsert("X_SCOPED_STOCK_DISPATCH_ENABLED", "false");
  upsert("X_SCOPED_QUOTE_DISPATCH_ENABLED", "false");
  fs.writeFileSync(envPath, envText, { mode: 0o600 });
  fs.chmodSync(envPath, 0o600);
  console.log("ENV_UPDATED_OK (chmod 600, all 5 dispatch switches = false)");
})().catch((e) => {
  console.error("DB_PRECHECK_FAILED:", e.code || e.message);
  process.exit(1);
});
'

echo "=== [2/4] Applying Prisma MySQL 5.7 schema & restoring Phase 2 final backup ==="
/bin/bash "${APP}/cli/migrate-to-xserver-mariadb.sh" \
  "${BACKUP_DIR}/xdriver_mariadb_ready_20261219_final.json.enc.json" \
  "${BACKUP_DIR}/BACKUP_DECRYPTION_KEY_LOCAL_ONLY.key"

echo "=== [3/4] Removing temporary backup decryption key from Xserver ==="
rm -f "${BACKUP_DIR}/BACKUP_DECRYPTION_KEY_LOCAL_ONLY.key"

echo "=== [4/4] Verifying PHP 8.3 PDO connectivity (READ-ONLY) ==="
php8.3 -r '
require "/home/tkdzap/apps/x-driver/web-release/lib/Env.php";
require "/home/tkdzap/apps/x-driver/web-release/lib/Db.php";
XDriverEnv::load();
$pdo = XDriverDb::connectFromEnv();
$counts = [
  "User" => (int)$pdo->query("SELECT COUNT(*) FROM `User`")->fetchColumn(),
  "XAccount" => (int)$pdo->query("SELECT COUNT(*) FROM `XAccount`")->fetchColumn(),
  "NormalPostStock" => (int)$pdo->query("SELECT COUNT(*) FROM `NormalPostStock`")->fetchColumn(),
  "PostJob" => (int)$pdo->query("SELECT COUNT(*) FROM `PostJob`")->fetchColumn(),
  "PostLog" => (int)$pdo->query("SELECT COUNT(*) FROM `PostLog`")->fetchColumn(),
  "TargetAccount" => (int)$pdo->query("SELECT COUNT(*) FROM `TargetAccount`")->fetchColumn(),
];
echo "PHP_PDO_VERIFY_OK: " . json_encode($counts) . "\n";
'
echo "ALL_MIGRATION_STEPS_COMPLETED_SAFELY"
