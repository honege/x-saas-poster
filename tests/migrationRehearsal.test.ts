import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "pg";
import { encryptSecret, decryptSecret } from "../src/lib/crypto";
import { DEFAULT_SCHEDULE_SLOTS, normalizeScheduleSlots } from "../src/lib/queue/scheduleTypes";

const PG_PORT = 5434;
const REHEARSAL_DB = "test_xdriver_migration_rehearsal";

test("X-Driver Production DB Migration Rehearsal Suite", async (t) => {
  // Connect to postgres system db to set up isolated rehearsal db
  const adminClient = new Client({
    user: "postgres",
    password: "password",
    port: PG_PORT,
    host: "localhost",
    database: "postgres",
  });
  await adminClient.connect();
  await adminClient.query(`DROP DATABASE IF EXISTS ${REHEARSAL_DB};`);
  await adminClient.query(`CREATE DATABASE ${REHEARSAL_DB};`);
  await adminClient.end();

  const client = new Client({
    user: "postgres",
    password: "password",
    port: PG_PORT,
    host: "localhost",
    database: REHEARSAL_DB,
  });
  await client.connect();

  // Step 1: Initialize PRE-MIGRATION Supabase state (matching production audit)
  await t.test("1. 本番Supabase現行スキーマの再現（PostJob不在・平文キー・旧XAccount）", async () => {
    await client.query(`
      CREATE TABLE "User" (
        "id" TEXT PRIMARY KEY,
        "email" TEXT UNIQUE,
        "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE "XAccount" (
        "id" TEXT PRIMARY KEY,
        "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
        "handle" TEXT NOT NULL,
        "apiKey" TEXT,
        "apiSecret" TEXT,
        "accessToken" TEXT,
        "accessSecret" TEXT,
        "isActive" BOOLEAN DEFAULT true,
        "dailyPostCount" INT DEFAULT 0,
        "dailyApiLimit" INT DEFAULT 45,
        "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE "TargetAccount" (
        "id" TEXT PRIMARY KEY,
        "xAccountId" TEXT NOT NULL REFERENCES "XAccount"("id") ON DELETE CASCADE,
        "handle" TEXT NOT NULL,
        "isActive" BOOLEAN DEFAULT true,
        "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE "PostLog" (
        "id" TEXT PRIMARY KEY,
        "xAccountId" TEXT NOT NULL REFERENCES "XAccount"("id") ON DELETE CASCADE,
        "postType" TEXT NOT NULL,
        "targetHandle" TEXT,
        "originalPostId" TEXT,
        "newPostId" TEXT,
        "status" TEXT NOT NULL,
        "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP
      );

      -- Insert production-like seed: User cjp490114@gmail.com and account @iroiro0029 with plain text API keys
      INSERT INTO "User" ("id", "email") VALUES ('user-prod-001', 'cjp490114@gmail.com');
      INSERT INTO "XAccount" ("id", "userId", "handle", "apiKey", "apiSecret", "accessToken", "accessSecret")
      VALUES ('acc-iroiro-001', 'user-prod-001', 'iroiro0029', 'plain_key_abc123', 'plain_sec_def456', 'plain_tok_ghi789', 'plain_asec_jkl012');
      INSERT INTO "TargetAccount" ("id", "xAccountId", "handle") VALUES ('tgt-001', 'acc-iroiro-001', 'elonmusk');
    `);

    // Verify pre-migration state
    const postJobCheck = await client.query(`
      SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'PostJob';
    `);
    assert.equal(postJobCheck.rows.length, 0, "Pre-migration: PostJob table must NOT exist");

    const slotsCheck = await client.query(`
      SELECT column_name FROM information_schema.columns WHERE table_name = 'XAccount' AND column_name = 'scheduleSlots';
    `);
    assert.equal(slotsCheck.rows.length, 0, "Pre-migration: scheduleSlots column must NOT exist");

    const userCheck = await client.query(`SELECT email FROM "User" WHERE id = 'user-prod-001';`);
    assert.equal(userCheck.rows[0].email, "cjp490114@gmail.com");
  });

  // Step 2: Apply Migration DDL Transactionally
  await t.test("2. トランザクション内での安全なDDLマイグレーション適用", async () => {
    const migrationSql = `
      BEGIN;

      -- 1. Create Enums if not exist
      DO $$ BEGIN
        CREATE TYPE "JobType" AS ENUM ('NORMAL_POST', 'NORMAL_REPLY', 'QUOTE_POST', 'BUZZ_REPLY', 'VIDEO_POST');
      EXCEPTION
        WHEN duplicate_object THEN null;
      END $$;

      DO $$ BEGIN
        CREATE TYPE "JobStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'SKIPPED');
      EXCEPTION
        WHEN duplicate_object THEN null;
      END $$;

      -- 2. Add missing columns safely
      ALTER TABLE "XAccount" ADD COLUMN IF NOT EXISTS "scheduleSlots" TEXT;
      ALTER TABLE "TargetAccount" ADD COLUMN IF NOT EXISTS "xUserId" TEXT;

      -- 3. Create PostJob table
      CREATE TABLE IF NOT EXISTS "PostJob" (
        "id" TEXT PRIMARY KEY,
        "xAccountId" TEXT NOT NULL REFERENCES "XAccount"("id") ON DELETE CASCADE,
        "jobType" "JobType" NOT NULL,
        "status" "JobStatus" NOT NULL DEFAULT 'PENDING',
        "scheduledAt" TIMESTAMP(3) NOT NULL,
        "publishedAt" TIMESTAMP(3),
        "idempotencyKey" TEXT UNIQUE NOT NULL,
        "workerId" TEXT,
        "lockedAt" TIMESTAMP(3),
        "attemptCount" INT NOT NULL DEFAULT 0,
        "maxAttempts" INT NOT NULL DEFAULT 3,
        "nextRetryAt" TIMESTAMP(3),
        "errorCode" TEXT,
        "errorMessage" TEXT,
        "publishedTweetId" TEXT,
        "sourceStockId" TEXT,
        "parentJobId" TEXT,
        "payload" JSONB NOT NULL,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      -- 4. Create Indexes
      CREATE INDEX IF NOT EXISTS "PostJob_status_scheduledAt_idx" ON "PostJob"("status", "scheduledAt");
      CREATE INDEX IF NOT EXISTS "PostJob_status_lockedAt_idx" ON "PostJob"("status", "lockedAt");
      CREATE INDEX IF NOT EXISTS "PostJob_xAccountId_status_idx" ON "PostJob"("xAccountId", "status");

      COMMIT;
    `;

    await client.query(migrationSql);

    // Verify DDL applied successfully
    const postJobRes = await client.query(`SELECT table_name FROM information_schema.tables WHERE table_name = 'PostJob';`);
    assert.equal(postJobRes.rows.length, 1, "PostJob table must now exist");

    const slotsCol = await client.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'XAccount' AND column_name = 'scheduleSlots';`);
    assert.equal(slotsCol.rows.length, 1, "scheduleSlots column must now exist");

    const xUserIdCol = await client.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'TargetAccount' AND column_name = 'xUserId';`);
    assert.equal(xUserIdCol.rows.length, 1, "xUserId column must now exist");
  });

  // Step 3: Plaintext API Keys Encryption Migration
  await t.test("3. 既存平文APIキーの安全な暗号化移行 (AES-256-GCM)", async () => {
    // Read accounts with plaintext keys (not starting with 'enc:v1:')
    const accountsRes = await client.query(`
      SELECT "id", "apiKey", "apiSecret", "accessToken", "accessSecret"
      FROM "XAccount"
      WHERE "apiKey" IS NOT NULL AND "apiKey" NOT LIKE 'enc:v1:%';
    `);

    assert.equal(accountsRes.rows.length, 1);
    const row = accountsRes.rows[0];
    assert.equal(row.apiKey, "plain_key_abc123");

    // Perform encryption migration with strict round-trip pre-flight validation
    const encApiKey = encryptSecret(row.apiKey);
    const encApiSec = encryptSecret(row.apiSecret);
    const encAccTok = encryptSecret(row.accessToken);
    const encAccSec = encryptSecret(row.accessSecret);

    assert.ok(encApiKey.startsWith("enc:v1:"));
    assert.ok(encApiSec.startsWith("enc:v1:"));

    // Pre-flight validation: Verify round-trip decryption MUST succeed before updating DB
    const verified =
      decryptSecret(encApiKey) === row.apiKey &&
      decryptSecret(encApiSec) === row.apiSecret &&
      decryptSecret(encAccTok) === row.accessToken &&
      decryptSecret(encAccSec) === row.accessSecret;

    assert.ok(verified, "Pre-flight decryption check MUST succeed before DB update");

    await client.query(`
      UPDATE "XAccount"
      SET "apiKey" = $1, "apiSecret" = $2, "accessToken" = $3, "accessSecret" = $4
      WHERE "id" = $5;
    `, [encApiKey, encApiSec, encAccTok, encAccSec, row.id]);

    // Verify encrypted in DB and decrypts to original
    const updated = await client.query(`SELECT "apiKey", "apiSecret" FROM "XAccount" WHERE "id" = $1;`, [row.id]);
    assert.ok(updated.rows[0].apiKey.startsWith("enc:v1:"));
    assert.equal(decryptSecret(updated.rows[0].apiKey), "plain_key_abc123");
    assert.equal(decryptSecret(updated.rows[0].apiSecret), "plain_sec_def456");
  });

  // Step 3-B: Failure Protection during Encryption Migration
  await t.test("3-B. 復号検証失敗時にDBを絶対に書き換えない安全弁の検証", async () => {
    // Insert a dummy account with plaintext key
    await client.query(`
      INSERT INTO "XAccount" ("id", "userId", "handle", "apiKey")
      VALUES ('acc-fail-test', 'user-prod-001', 'fail_test_handle', 'plain_critical_token');
    `);

    // Simulate corrupted ciphertext or key mismatch during pre-flight check
    const badCipher = "enc:v1:corrupt:tag:payload";
    let dbUpdated = false;
    try {
      // Pre-flight check will throw DecryptionError
      decryptSecret(badCipher);
      // If it didn't throw, updating DB would be dangerous
      await client.query(`UPDATE "XAccount" SET "apiKey" = $1 WHERE "id" = 'acc-fail-test'`, [badCipher]);
      dbUpdated = true;
    } catch {
      // Expected to catch DecryptionError
    }

    assert.equal(dbUpdated, false, "DB must NOT be updated when decryption check fails");
    const checkRow = await client.query(`SELECT "apiKey" FROM "XAccount" WHERE "id" = 'acc-fail-test'`);
    assert.equal(checkRow.rows[0].apiKey, "plain_critical_token", "Original plaintext key must remain untouched");

    // Clean up dummy account
    await client.query(`DELETE FROM "XAccount" WHERE "id" = 'acc-fail-test'`);
  });

  // Step 4: Schedule Slots Migration
  await t.test("4. 既存アカウントへの初期スケジュールスロット安全付与", async () => {
    // Populate scheduleSlots for accounts where it is null
    const defaultJson = JSON.stringify(DEFAULT_SCHEDULE_SLOTS);
    await client.query(`
      UPDATE "XAccount"
      SET "scheduleSlots" = $1
      WHERE "scheduleSlots" IS NULL OR "scheduleSlots" = '';
    `, [defaultJson]);

    const acc = await client.query(`SELECT "scheduleSlots" FROM "XAccount" WHERE "id" = 'acc-iroiro-001';`);
    assert.ok(acc.rows[0].scheduleSlots);
    const parsed = JSON.parse(acc.rows[0].scheduleSlots);
    const normalized = normalizeScheduleSlots(parsed, true);
    assert.ok(normalized.length > 0);
    assert.ok(normalized.every((s: any) => typeof s.postType === "string" && s.postType.length > 0));
  });

  // Step 5: Verify existing data preserved
  await t.test("5. 既存ユーザー・Xアカウント・TargetAccountの完全保持検証", async () => {
    const userRes = await client.query(`SELECT "id", "email" FROM "User" WHERE "id" = 'user-prod-001';`);
    assert.equal(userRes.rows.length, 1);
    assert.equal(userRes.rows[0].email, "cjp490114@gmail.com");

    const accRes = await client.query(`SELECT "id", "handle" FROM "XAccount" WHERE "id" = 'acc-iroiro-001';`);
    assert.equal(accRes.rows.length, 1);
    assert.equal(accRes.rows[0].handle, "iroiro0029");

    const tgtRes = await client.query(`SELECT "id", "handle" FROM "TargetAccount" WHERE "id" = 'tgt-001';`);
    assert.equal(tgtRes.rows.length, 1);
    assert.equal(tgtRes.rows[0].handle, "elonmusk");
  });

  // Step 6: PostJob insertion and query on newly migrated table
  await t.test("6. 新規PostJobテーブルへのJob作成とJSONB整合性の検証", async () => {
    await client.query(`
      INSERT INTO "PostJob" ("id", "xAccountId", "jobType", "status", "scheduledAt", "idempotencyKey", "payload")
      VALUES ('job-rehearsal-1', 'acc-iroiro-001', 'NORMAL_POST', 'PENDING', NOW(), 'idem-reh-1', '{"content":"移行後初投稿"}');
    `);

    const jobRes = await client.query(`SELECT * FROM "PostJob" WHERE "id" = 'job-rehearsal-1';`);
    assert.equal(jobRes.rows.length, 1);
    assert.equal(jobRes.rows[0].status, "PENDING");
    assert.equal(jobRes.rows[0].payload.content, "移行後初投稿");
  });

  // Step 7: Rollback / Reversal safety check
  await t.test("7. マイグレーション失敗時の安全なロールバック検証", async () => {
    let transactionRolledBack = false;
    try {
      await client.query(`
        BEGIN;
        -- Intentional error in transaction
        INSERT INTO "PostJob" ("id", "xAccountId", "jobType", "status", "scheduledAt", "idempotencyKey", "payload")
        VALUES ('job-err', 'non_existing_account_id_9999', 'NORMAL_POST', 'PENDING', NOW(), 'idem-err', '{}');
        COMMIT;
      `);
    } catch {
      await client.query("ROLLBACK;");
      transactionRolledBack = true;
    }

    assert.ok(transactionRolledBack, "Transaction failure must safely rollback");
    const checkErrJob = await client.query(`SELECT * FROM "PostJob" WHERE "id" = 'job-err';`);
    assert.equal(checkErrJob.rows.length, 0, "Rolled back row must NOT exist in DB");
  });

  // Teardown: Disconnect and clean up rehearsal db
  await t.test("Teardown: リハーサル用DBのクリーンアップ", async () => {
    await client.end();
    const admin = new Client({
      user: "postgres",
      password: "password",
      port: PG_PORT,
      host: "localhost",
      database: "postgres",
    });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${REHEARSAL_DB};`);
    await admin.end();
  });
});
