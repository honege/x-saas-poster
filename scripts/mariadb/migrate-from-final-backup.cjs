/**
 * X-Driver Phase 3: Lossless Migration from Encrypted Phase 2 Final Backup into MariaDB 10.5+ / 10.11+
 * - Strictly reads ONLY from the frozen Phase 2 encrypted backup (ZERO access to production Supabase!)
 * - Preserves exact UUIDs, DATETIME(3) UTC, JSON payloads, NULLs, booleans, ENUMs, string Post IDs,
 *   idempotencyKey uniqueness, and AES-256-GCM enc:v1: auth ciphertexts.
 * - Verifies row counts, 0 FK orphans, Post ID string precision, and 37/37 BYOK decryption after import.
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const mysql = require("mysql2/promise");

const BACKUP_DIR =
  process.env.XDRIVER_BACKUP_DIR ||
  "C:\\kaihatu2026.3\\_migration_backups\\x-driver\\20261219_final_stop";
const KEY_PATH =
  process.env.XDRIVER_BACKUP_KEY_PATH ||
  "C:\\Users\\Owner\\.xdriver_migration_keys\\20261219\\BACKUP_DECRYPTION_KEY_LOCAL_ONLY.key";

const MARIADB_URL = process.env.DATABASE_URL;
if (!MARIADB_URL) {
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

function toMariaDbDateTime(isoVal) {
  if (isoVal === null || isoVal === undefined) return null;
  const d = new Date(isoVal);
  if (Number.isNaN(d.getTime())) return isoVal;
  // Format as YYYY-MM-DD HH:MM:SS.mmm in UTC
  return d.toISOString().replace("T", " ").replace("Z", "");
}

function tryDecryptByok(cipherText, byokSecret) {
  if (!cipherText || typeof cipherText !== "string" || !cipherText.startsWith("enc:v1:")) {
    return null;
  }
  try {
    const key = crypto.createHash("sha256").update(byokSecret).digest();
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
  const mariaArchivePath = path.join(
    BACKUP_DIR,
    "encrypted",
    "xdriver_mariadb_ready_20261219_final.json.enc.json"
  );
  const envArchivePath = path.join(
    BACKUP_DIR,
    "encrypted",
    "xdriver_envs_and_byok_key_20261219_final.json.enc.json"
  );

  const exportData = decryptArchive(mariaArchivePath, keyHex);
  const envBundle = decryptArchive(envArchivePath, keyHex);
  const byokSecret = envBundle["BYOK_ENCRYPTION_KEY_PRODUCTION"] || "";

  const conn = await mysql.createConnection({
    uri: MARIADB_URL,
    timezone: "Z",
    multipleStatements: false,
  });

  await conn.execute("SET time_zone = '+00:00'");
  await conn.execute("SET NAMES utf8mb4");

  const importSummary = [];

  await conn.beginTransaction();
  try {
    // Clear existing rows in reverse FK order for idempotent re-run in isolated test DB
    for (const t of [...BUSINESS_TABLES].reverse()) {
      await conn.execute(`DELETE FROM \`${t}\``);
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
              return toMariaDbDateTime(v);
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
        mariaDbCount: insertedCnt,
        match: insertedCnt === rows.length,
      });
    }

    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  }

  // Post-migration verification inside MariaDB
  const [verRow] = await conn.execute("SELECT VERSION() AS v");

  // 1. FK integrity check (0 orphans)
  const [orphanRows] = await conn.execute(`
    SELECT
      (SELECT COUNT(*) FROM XAccount x LEFT JOIN User u ON u.id = x.userId WHERE u.id IS NULL) AS a,
      (SELECT COUNT(*) FROM NormalPostStock s LEFT JOIN XAccount x ON x.id = s.xAccountId WHERE x.id IS NULL) AS b,
      (SELECT COUNT(*) FROM PostJob j LEFT JOIN XAccount x ON x.id = j.xAccountId WHERE x.id IS NULL) AS c,
      (SELECT COUNT(*) FROM PostLog l LEFT JOIN XAccount x ON x.id = l.xAccountId WHERE x.id IS NULL) AS d,
      (SELECT COUNT(*) FROM TargetAccount t LEFT JOIN XAccount x ON x.id = t.xAccountId WHERE x.id IS NULL) AS e
  `);
  const o = orphanRows[0];
  const fkOrphans = Number(o.a) + Number(o.b) + Number(o.c) + Number(o.d) + Number(o.e);

  // 2. idempotencyKey uniqueness
  const [idemRows] = await conn.execute(
    "SELECT COUNT(*) AS total, COUNT(DISTINCT idempotencyKey) AS uniq FROM PostJob"
  );

  // 3. Post ID string precision (compare exact PostLog.newPostId set vs backup)
  const [postIdRows] = await conn.execute(
    "SELECT id, newPostId FROM PostLog WHERE newPostId IS NOT NULL ORDER BY id"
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

  // 4. 37/37 BYOK decryption inside MariaDB (ZERO plaintext printed!)
  const [xAccRows] = await conn.execute(
    "SELECT handle, apiKey, apiSecret, accessToken, accessSecret, twitterApisApiKey, twitterApiIoApiKey, lineNotifyToken FROM XAccount"
  );
  const [userRows] = await conn.execute(
    "SELECT id, globalTwitterApisApiKey, globalTwitterApiIoApiKey FROM User"
  );
  let byokOk = 0;
  let byokFail = 0;
  for (const r of xAccRows) {
    for (const f of [
      "apiKey",
      "apiSecret",
      "accessToken",
      "accessSecret",
      "twitterApisApiKey",
      "twitterApiIoApiKey",
      "lineNotifyToken",
    ]) {
      const res = tryDecryptByok(r[f], byokSecret);
      if (res === true) byokOk++;
      else if (res === false) byokFail++;
    }
  }
  for (const r of userRows) {
    for (const f of ["globalTwitterApisApiKey", "globalTwitterApiIoApiKey"]) {
      const res = tryDecryptByok(r[f], byokSecret);
      if (res === true) byokOk++;
      else if (res === false) byokFail++;
    }
  }

  // 5. EXPLAIN query plans on key MariaDB indexes!
  const explainQueries = [
    {
      name: "Worker O(1) due PENDING check",
      sql: "EXPLAIN SELECT id FROM PostJob WHERE status = 'PENDING' AND scheduledAt <= UTC_TIMESTAMP(3) LIMIT 1",
    },
    {
      name: "Worker stale PROCESSING check",
      sql: "EXPLAIN SELECT id FROM PostJob WHERE status = 'PROCESSING' AND lockedAt <= UTC_TIMESTAMP(3) LIMIT 1",
    },
    {
      name: "Auto-Reply pending CSV self-reply check",
      sql: "EXPLAIN SELECT id, xAccountId FROM PostLog WHERE postType = 'NORMAL_POST' AND status = 'SUCCESS' AND replyPosted = 0 LIMIT 50",
    },
    {
      name: "Active ON accounts filter",
      sql: "EXPLAIN SELECT id FROM XAccount WHERE isActive = 1 AND normalPostEnabled = 1",
    },
    {
      name: "Stock pagination by account & isPosted",
      sql: "EXPLAIN SELECT id, content FROM NormalPostStock WHERE xAccountId = 'dummy' AND isPosted = 0 ORDER BY createdAt ASC LIMIT 5",
    },
    {
      name: "Timeline batch PostJob lookup",
      sql: "EXPLAIN SELECT id, publishedTweetId FROM PostJob WHERE xAccountId = 'dummy' AND publishedTweetId IN ('2130952581606228109')",
    },
  ];
  const explainResults = [];
  for (const q of explainQueries) {
    const [rows] = await conn.execute(q.sql);
    explainResults.push({
      name: q.name,
      type: rows[0]?.type,
      possible_keys: rows[0]?.possible_keys,
      key: rows[0]?.key,
      rows: rows[0]?.rows,
      Extra: rows[0]?.Extra,
    });
  }

  await conn.end();

  console.log(
    JSON.stringify(
      {
        mariaDbVersion: verRow[0].v,
        allTablesMatch: importSummary.every((x) => x.match),
        importSummary,
        fkOrphans,
        idempotencyKeyUnique:
          Number(idemRows[0].total) === Number(idemRows[0].uniq) && Number(idemRows[0].total) === 183,
        postIdPrecisionOk,
        verifiedPostIdCount: postIdRows.length,
        byokDecryptOk: byokOk,
        byokDecryptFail: byokFail,
        explainResults,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error("MIGRATION_ERROR:", err);
  process.exit(1);
});
