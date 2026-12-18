import { Client } from "pg";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import assert from "node:assert/strict";

function getDirectUrl(): string {
  const envPath = path.resolve(".env.supabase.backup");
  if (!fs.existsSync(envPath)) {
    throw new Error(".env.supabase.backup does not exist");
  }
  const content = fs.readFileSync(envPath, "utf-8");
  const match = content.match(/DIRECT_URL="([^"]+)"/) || content.match(/DATABASE_URL="([^"]+)"/);
  if (!match) {
    throw new Error("Neither DIRECT_URL nor DATABASE_URL found in .env.supabase.backup");
  }
  return match[1];
}

function sha256(val: string | null): string {
  if (val === null || val === undefined) return "null";
  return crypto.createHash("sha256").update(val).digest("hex");
}

async function applyProductionDdl() {
  console.log("================================================================================");
  console.log("[PRODUCTION DDL MIGRATION] Starting DDL Application on Supabase");
  console.log("================================================================================");

  const directUrl = getDirectUrl();
  const parsed = new URL(directUrl.replace(/^postgresql:\/\//, "http://"));
  console.log(`[TARGET] Host: ${parsed.hostname}, Port: ${parsed.port}, DB: ${parsed.pathname.slice(1)}`);

  const client = new Client({
    connectionString: directUrl,
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 15000,
  });

  await client.connect();
  console.log("✔ Connected to Supabase DB via Direct connection.");

  // Pre-migration baseline check
  const preUser = await client.query(`SELECT id, email FROM "User";`);
  const preXAcc = await client.query(`
    SELECT id, handle, "isActive", "apiKey", "apiSecret", "accessToken", "accessSecret" 
    FROM "XAccount";
  `);
  const prePostLog = await client.query(`SELECT id, "postType", status FROM "PostLog";`);

  assert.equal(preUser.rows.length, 1, "Must have exactly 1 User");
  assert.equal(preXAcc.rows.length, 1, "Must have exactly 1 XAccount");
  assert.equal(prePostLog.rows.length, 2, "Must have exactly 2 PostLogs");

  const acc = preXAcc.rows[0];
  const preApiKeyHash = sha256(acc.apiKey);
  const preApiSecHash = sha256(acc.apiSecret);
  const preAccTokHash = sha256(acc.accessToken);
  const preAccSecHash = sha256(acc.accessSecret);

  console.log(`[BASELINE] User: ${preUser.rows[0].email} (ID: ${preUser.rows[0].id})`);
  console.log(`[BASELINE] XAccount: ${acc.handle} (ID: ${acc.id}, Active: ${acc.isActive})`);
  console.log(`[BASELINE] Pre-DDL Key Hash verification (API key is plaintext, not encrypted):`);
  console.log(`   - apiKey SHA-256: ${preApiKeyHash.slice(0, 16)}... (Length: ${acc.apiKey?.length})`);
  console.log(`   - apiSecret SHA-256: ${preApiSecHash.slice(0, 16)}... (Length: ${acc.apiSecret?.length})`);
  console.log(`   - accessToken SHA-256: ${preAccTokHash.slice(0, 16)}... (Length: ${acc.accessToken?.length})`);
  console.log(`   - accessSecret SHA-256: ${preAccSecHash.slice(0, 16)}... (Length: ${acc.accessSecret?.length})`);

  // Exact DDL script verified in rehearsal
  const ddlSql = `
    BEGIN;

    -- Lock timeout: 5s, Statement timeout: 30s
    SET LOCAL lock_timeout = '5s';
    SET LOCAL statement_timeout = '30s';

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

    -- 5. Prisma Migration History Record
    CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
        "id"                    VARCHAR(36) PRIMARY KEY NOT NULL,
        "checksum"              VARCHAR(64) NOT NULL,
        "finished_at"           TIMESTAMPTZ,
        "migration_name"        VARCHAR(255) NOT NULL,
        "logs"                  TEXT,
        "rolled_back_at"        TIMESTAMPTZ,
        "started_at"            TIMESTAMPTZ NOT NULL DEFAULT now(),
        "applied_steps_count"   INTEGER NOT NULL DEFAULT 0
    );

    INSERT INTO "_prisma_migrations" ("id", "checksum", "finished_at", "migration_name", "applied_steps_count")
    SELECT gen_random_uuid()::text, '64092cd9aaebc7ef7eee65fbb57302eaa3441dab923f78a440af5a76ca55fdc0', now(), '20261007000000_add_post_job', 1
    WHERE NOT EXISTS (SELECT 1 FROM "_prisma_migrations" WHERE "migration_name" = '20261007000000_add_post_job');

    INSERT INTO "_prisma_migrations" ("id", "checksum", "finished_at", "migration_name", "applied_steps_count")
    SELECT gen_random_uuid()::text, 'd0d4eead6421255e3768b85f2134b8c361a38e86a5a22bbfaa5b871fa1b1d5f5', now(), '20261013000000_add_target_account_x_user_id', 1
    WHERE NOT EXISTS (SELECT 1 FROM "_prisma_migrations" WHERE "migration_name" = '20261013000000_add_target_account_x_user_id');

    INSERT INTO "_prisma_migrations" ("id", "checksum", "finished_at", "migration_name", "applied_steps_count")
    SELECT gen_random_uuid()::text, 'c328764b35b60b32dd31408580e4f604b9cb6643a07a0c9abf02e866165eb030', now(), '20261014000000_add_schedule_slots', 1
    WHERE NOT EXISTS (SELECT 1 FROM "_prisma_migrations" WHERE "migration_name" = '20261014000000_add_schedule_slots');

    COMMIT;
  `;

  console.log("[MIGRATING] Executing DDL transaction on Supabase...");
  await client.query(ddlSql);
  console.log("✔ DDL Transaction COMMITTED successfully.");

  // Post-migration comprehensive verification
  console.log("[VERIFYING] Starting post-migration verification...");

  // 1. Check PostJob table exists
  const postJobCheck = await client.query(`
    SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'PostJob';
  `);
  assert.equal(postJobCheck.rows.length, 1, "PostJob table must exist");
  console.log("✔ PostJob table exists.");

  // 2. Check PostJob columns
  const postJobCols = await client.query(`
    SELECT column_name, data_type, udt_name 
    FROM information_schema.columns 
    WHERE table_schema = 'public' AND table_name = 'PostJob'
    ORDER BY ordinal_position;
  `);
  console.log(`✔ PostJob columns (${postJobCols.rows.length}):`, postJobCols.rows.map(r => `${r.column_name}(${r.udt_name})`).join(", "));
  assert.equal(postJobCols.rows.length, 20, "PostJob must have exactly 20 columns");

  // 3. Check Enums
  const enumCheck = await client.query(`
    SELECT t.typname, e.enumlabel
    FROM pg_type t
    JOIN pg_enum e ON t.oid = e.enumtypid
    WHERE t.typname IN ('JobType', 'JobStatus')
    ORDER BY t.typname, e.enumsortorder;
  `);
  const jobTypes = enumCheck.rows.filter(r => r.typname === "JobType").map(r => r.enumlabel);
  const jobStatuses = enumCheck.rows.filter(r => r.typname === "JobStatus").map(r => r.enumlabel);
  console.log("✔ JobType Enum values:", jobTypes.join(", "));
  console.log("✔ JobStatus Enum values:", jobStatuses.join(", "));
  assert.deepEqual(jobTypes, ['NORMAL_POST', 'NORMAL_REPLY', 'QUOTE_POST', 'BUZZ_REPLY', 'VIDEO_POST']);
  assert.deepEqual(jobStatuses, ['PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'SKIPPED']);

  // 4. Check XAccount.scheduleSlots
  const xAccSlots = await client.query(`
    SELECT column_name, data_type, is_nullable
    FROM information_schema.columns 
    WHERE table_schema = 'public' AND table_name = 'XAccount' AND column_name = 'scheduleSlots';
  `);
  assert.equal(xAccSlots.rows.length, 1, "XAccount.scheduleSlots column must exist");
  console.log(`✔ XAccount.scheduleSlots exists: type=${xAccSlots.rows[0].data_type}, nullable=${xAccSlots.rows[0].is_nullable}`);

  // 5. Check TargetAccount.xUserId
  const targetXUserId = await client.query(`
    SELECT column_name, data_type, is_nullable
    FROM information_schema.columns 
    WHERE table_schema = 'public' AND table_name = 'TargetAccount' AND column_name = 'xUserId';
  `);
  assert.equal(targetXUserId.rows.length, 1, "TargetAccount.xUserId column must exist");
  console.log(`✔ TargetAccount.xUserId exists: type=${targetXUserId.rows[0].data_type}, nullable=${targetXUserId.rows[0].is_nullable}`);

  // 6. Check Prisma Migration history
  const prismaMig = await client.query(`
    SELECT migration_name, finished_at, applied_steps_count 
    FROM "_prisma_migrations" 
    ORDER BY started_at;
  `);
  console.log(`✔ _prisma_migrations registered (${prismaMig.rows.length}):`);
  for (const m of prismaMig.rows) {
    console.log(`   - ${m.migration_name} (steps: ${m.applied_steps_count}, finished: ${m.finished_at})`);
  }
  assert.equal(prismaMig.rows.length, 3, "Must have exactly 3 registered migrations");

  // 7. Verify existing data is strictly preserved and untouched
  const postUser = await client.query(`SELECT id, email FROM "User";`);
  assert.equal(postUser.rows.length, 1);
  assert.equal(postUser.rows[0].id, preUser.rows[0].id);
  assert.equal(postUser.rows[0].email, preUser.rows[0].email);
  console.log(`✔ User data preserved: 1 row (${postUser.rows[0].email})`);

  const postXAcc = await client.query(`
    SELECT id, handle, "isActive", "scheduleSlots", "apiKey", "apiSecret", "accessToken", "accessSecret" 
    FROM "XAccount";
  `);
  assert.equal(postXAcc.rows.length, 1);
  const postAcc = postXAcc.rows[0];
  assert.equal(postAcc.id, acc.id);
  assert.equal(postAcc.handle, acc.handle);
  assert.equal(postAcc.isActive, acc.isActive);
  assert.equal(postAcc.scheduleSlots, null, "scheduleSlots should default to null for existing account");
  console.log(`✔ XAccount data preserved: 1 row (${postAcc.handle}, Active=${postAcc.isActive}, scheduleSlots=null)`);

  // Verify API keys were NOT modified or encrypted (strictly preserved)
  assert.equal(sha256(postAcc.apiKey), preApiKeyHash, "apiKey hash must match pre-DDL hash exactly");
  assert.equal(sha256(postAcc.apiSecret), preApiSecHash, "apiSecret hash must match pre-DDL hash exactly");
  assert.equal(sha256(postAcc.accessToken), preAccTokHash, "accessToken hash must match pre-DDL hash exactly");
  assert.equal(sha256(postAcc.accessSecret), preAccSecHash, "accessSecret hash must match pre-DDL hash exactly");
  console.log("✔ API keys strictly preserved (All 4 hashes match pre-DDL baseline, NO encryption applied yet).");

  const postPostLogs = await client.query(`SELECT COUNT(*) as count FROM "PostLog";`);
  assert.equal(Number(postPostLogs.rows[0].count), 2);
  console.log("✔ PostLog data preserved: 2 rows.");

  // 8. Test query compatibility simulating old and new app queries
  const oldAppQuery = await client.query(`
    SELECT "id", "userId", "handle", "apiKey", "isActive", "postIntervalMin"
    FROM "XAccount"
    WHERE "isActive" = true;
  `);
  assert.equal(oldAppQuery.rows.length, 1);
  console.log("✔ Backward compatibility query succeeded: Old app SELECT executes cleanly without errors.");

  await client.end();
  console.log("================================================================================");
  console.log("✔ PRODUCTION DDL MIGRATION APPLIED AND VERIFIED WITH 100% SUCCESS");
  console.log("================================================================================");
}

applyProductionDdl().catch((err) => {
  console.error("✖ PRODUCTION DDL MIGRATION FAILED:", err);
  process.exit(1);
});
