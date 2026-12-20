/**
 * X-Driver Phase 3/5: Lossless Migration from Encrypted Phase 2 Final Backup into MySQL 5.7+ / MariaDB 10.5+
 * - Reads strictly from the frozen Phase 2 encrypted backup (ZERO access to production Supabase!)
 * - Supports both CLI flags (`--backup=<path> --key-file=<path>`) and env vars (`XDRIVER_BACKUP_DIR`, `XDRIVER_BACKUP_KEY_PATH`)
 * - Refuses to overwrite non-empty target tables unless `--allow-overwrite-isolated-test` is explicitly specified
 * - Preserves exact UUIDs, DATETIME(3) UTC, JSON payloads, NULLs, booleans, ENUMs, string Post IDs,
 *   idempotencyKey uniqueness, and AES-256-GCM enc:v1: auth ciphertexts.
 * - Verifies row counts, 0 FK orphans, Post ID string precision, and 37/37 BYOK decryption after import.
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const mysql = require("mysql2/promise");

function parseArg(prefix) {
  const hit = process.argv.slice(2).find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length).trim() : "";
}

const CLI_BACKUP_FILE = parseArg("--backup=");
const CLI_KEY_FILE = parseArg("--key-file=");
const ALLOW_OVERWRITE = process.argv.slice(2).includes("--allow-overwrite-isolated-test");

const BACKUP_DIR =
  process.env.XDRIVER_BACKUP_DIR ||
  "C:\\kaihatu2026.3\\_migration_backups\\x-driver\\20261219_final_stop";
const KEY_PATH =
  CLI_KEY_FILE ||
  process.env.XDRIVER_BACKUP_KEY_PATH ||
  "C:\\Users\\Owner\\.xdriver_migration_keys\\20261219\\BACKUP_DECRYPTION_KEY_LOCAL_ONLY.key";

const DB_URL = process.env.DATABASE_URL;
if (!DB_URL) {
  console.error("ERROR: DATABASE_URL (mysql://...) is required.");
  process.exit(1);
}

// FK-safe insertion order for the 11 X-Driver business tables (excludes PostgreSQL _prisma_migrations)
const BUSINESS_TABLES = [
  "User",
  "Account",
  "Session",
  "VerificationToken",
  "XAccount",
  "CommentStock",
  "NormalPostStock",
  "TargetAccount",
  "TargetTweetStock",
  "PostJob",
  "PostLog",
];

function sha256(bufOrStr) {
  return crypto.createHash("sha256").update(bufOrStr).digest("hex");
}

function decryptArchive(encPath, keyHex) {
  const encObj = JSON.parse(fs.readFileSync(encPath, "utf8"));
  const key = Buffer.from(keyHex, "hex");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(encObj.ivHex, "hex"));
  decipher.setAuthTag(Buffer.from(encObj.authTagHex, "hex"));
  const plain = Buffer.concat([
    decipher.update(Buffer.from(encObj.ciphertextBase64, "base64")),
    decipher.final(),
  ]);
  if (sha256(plain) !== encObj.plainSha256) {
    throw new Error(`SHA-256 mismatch decrypting ${encPath}`);
  }
  return JSON.parse(plain.toString("utf8"));
}

function toMySqlDateTime(isoVal) {
  if (isoVal === null || isoVal === undefined) return null;
  const d = new Date(isoVal);
  if (Number.isNaN(d.getTime())) return isoVal;
  return d.toISOString().replace("T", " ").replace("Z", "");
}

function tryDecryptByok(cipherText, byokSecret) {
  if (!cipherText || typeof cipherText !== "string" || !cipherText.startsWith("enc:v1:")) {
    return null;
  }
  try {
    const key = crypto.createHash("sha256").update(byokSecret.trim()).digest();
    const [ivHex, tagHex, encHex] = cipherText.slice("enc:v1:".length).split(":");
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivHex, "hex"));
    decipher.setAuthTag(Buffer.from(tagHex, "hex"));
    const out = decipher.update(encHex, "hex", "utf8") + decipher.final("utf8");
    return out.length > 0;
  } catch {
    return false;
  }
}

async function main() {
  const keyHex = fs.readFileSync(KEY_PATH, "utf8").trim();
  const archivePath =
    CLI_BACKUP_FILE ||
    path.join(BACKUP_DIR, "encrypted", "xdriver_mariadb_ready_20261219_final.json.enc.json");

  const exportData = decryptArchive(archivePath, keyHex);

  // Resolve BYOK key from process.env first (Xserver .env), or fallback to encrypted env bundle
  let byokSecret = (process.env.BYOK_ENCRYPTION_KEY || "").trim();
  if (!byokSecret) {
    const envArchivePath = path.join(
      BACKUP_DIR,
      "encrypted",
      "xdriver_envs_and_byok_key_20261219_final.json.enc.json"
    );
    if (fs.existsSync(envArchivePath)) {
      const envBundle = decryptArchive(envArchivePath, keyHex);
      byokSecret = String(envBundle["BYOK_ENCRYPTION_KEY_PRODUCTION"] || "").trim();
    }
  }
  if (!byokSecret) {
    throw new Error("BYOK_ENCRYPTION_KEY is required in env for 37/37 post-import verification.");
  }

  const conn = await mysql.createConnection({
    uri: DB_URL,
    timezone: "Z",
    multipleStatements: false,
  });

  await conn.execute("SET time_zone = '+00:00'");
  await conn.execute("SET NAMES utf8mb4");

  // Safety guard: Verify target tables are empty before writing (unless isolated overwrite flag set)
  let existingRowTotal = 0;
  for (const t of BUSINESS_TABLES) {
    const [r] = await conn.execute(`SELECT COUNT(*) AS cnt FROM \`${t}\``);
    existingRowTotal += Number(r[0].cnt);
  }
  if (existingRowTotal > 0 && !ALLOW_OVERWRITE) {
    await conn.end();
    throw new Error(
      `ABORT: Target database already contains ${existingRowTotal} business rows. Refusing to overwrite without --allow-overwrite-isolated-test.`
    );
  }

  const importSummary = [];

  await conn.beginTransaction();
  try {
    if (ALLOW_OVERWRITE && existingRowTotal > 0) {
      for (const t of [...BUSINESS_TABLES].reverse()) {
        await conn.execute(`DELETE FROM \`${t}\``);
      }
    }

    for (const table of BUSINESS_TABLES) {
      const tObj = exportData.tables[table];
      if (!tObj) throw new Error(`Missing table ${table} in backup JSON`);
      const cols = tObj.columns;
      const rows = tObj.rows;

      if (rows.length > 0) {
        const colNamesSql = cols.map((c) => `\`${c.name}\``).join(", ");
        const placeholders = cols.map(() => "?").join(", ");
        const insertSql = `INSERT INTO \`${table}\` (${colNamesSql}) VALUES (${placeholders})`;

        for (const row of rows) {
          const params = cols.map((c) => {
            const v = row[c.name];
            if (v === null || v === undefined) return null;
            if (c.dataType && c.dataType.startsWith("timestamp")) {
              return toMySqlDateTime(v);
            }
            if (c.udtName === "jsonb" || c.udtName === "json") {
              return typeof v === "string" ? v : JSON.stringify(v);
            }
            if (c.dataType === "boolean") {
              return v ? 1 : 0;
            }
            return v;
          });
          await conn.execute(insertSql, params);
        }
      }

      const [cntRows] = await conn.execute(`SELECT COUNT(*) AS cnt FROM \`${table}\``);
      const insertedCnt = Number(cntRows[0].cnt);
      importSummary.push({
        table,
        expectedCount: rows.length,
        restoredCount: insertedCnt,
        match: insertedCnt === rows.length,
      });
    }

    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  }

  // Post-migration verification inside MySQL 5.7+ / MariaDB
  const [[verRow]] = await conn.execute("SELECT VERSION() AS v, DATABASE() AS db");

  const [[o]] = await conn.execute(`
    SELECT
      (SELECT COUNT(*) FROM \`XAccount\` x LEFT JOIN \`User\` u ON u.\`id\` = x.\`userId\` WHERE u.\`id\` IS NULL) AS a,
      (SELECT COUNT(*) FROM \`NormalPostStock\` s LEFT JOIN \`XAccount\` x ON x.\`id\` = s.\`xAccountId\` WHERE x.\`id\` IS NULL) AS b,
      (SELECT COUNT(*) FROM \`PostJob\` j LEFT JOIN \`XAccount\` x ON x.\`id\` = j.\`xAccountId\` WHERE x.\`id\` IS NULL) AS c,
      (SELECT COUNT(*) FROM \`PostLog\` l LEFT JOIN \`XAccount\` x ON x.\`id\` = l.\`xAccountId\` WHERE x.\`id\` IS NULL) AS d,
      (SELECT COUNT(*) FROM \`TargetAccount\` t LEFT JOIN \`XAccount\` x ON x.\`id\` = t.\`xAccountId\` WHERE x.\`id\` IS NULL) AS e
  `);
  const fkOrphans = Number(o.a) + Number(o.b) + Number(o.c) + Number(o.d) + Number(o.e);

  const [[idemRow]] = await conn.execute(
    "SELECT COUNT(*) AS total, COUNT(DISTINCT `idempotencyKey`) AS uniq FROM `PostJob`"
  );

  const [postIdRows] = await conn.execute(
    "SELECT `id`, `newPostId` FROM `PostLog` WHERE `newPostId` IS NOT NULL ORDER BY `id`"
  );
  const expectedPostIds = new Map(
    exportData.tables["PostLog"].rows
      .filter((r) => r.newPostId !== null)
      .map((r) => [r.id, String(r.newPostId)])
  );
  let postIdPrecisionOk = postIdRows.length === expectedPostIds.size;
  for (const r of postIdRows) {
    if (String(r.newPostId) !== expectedPostIds.get(r.id)) {
      postIdPrecisionOk = false;
    }
  }

  // Verify 37/37 BYOK encrypted credentials decrypt cleanly (NEVER log plaintext)
  const [userEncRows] = await conn.execute(
    "SELECT `globalTwitterApisApiKey`, `globalTwitterApiIoApiKey` FROM `User`"
  );
  const [xaEncRows] = await conn.execute(
    "SELECT `apiKey`, `apiSecret`, `accessToken`, `accessSecret`, `twitterApisApiKey`, `twitterApiIoApiKey`, `lineNotifyToken` FROM `XAccount`"
  );
  let byokTotal = 0;
  let byokOk = 0;
  let byokFail = 0;
  for (const r of [...userEncRows, ...xaEncRows]) {
    for (const val of Object.values(r)) {
      const res = tryDecryptByok(val, byokSecret);
      if (res === true) {
        byokTotal++;
        byokOk++;
      } else if (res === false) {
        byokTotal++;
        byokFail++;
      }
    }
  }

  await conn.end();

  const allCountMatch = importSummary.every((s) => s.match);
  const ok =
    allCountMatch &&
    fkOrphans === 0 &&
    Number(idemRow.total) === Number(idemRow.uniq) &&
    postIdPrecisionOk &&
    byokFail === 0;

  console.log(
    JSON.stringify(
      {
        success: ok,
        database: verRow.db,
        dbVersion: verRow.v,
        tables: importSummary,
        fkOrphans,
        idempotencyUniqueOk: Number(idemRow.total) === Number(idemRow.uniq),
        postIdPrecisionOk,
        byokVerified: { total: byokTotal, ok: byokOk, fail: byokFail },
      },
      null,
      2
    )
  );

  if (!ok) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("MIGRATION_FAILED:", err.message || err);
  process.exit(1);
});
