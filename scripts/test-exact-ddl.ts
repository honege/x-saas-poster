import { Client } from "pg";
import assert from "node:assert/strict";

const PG_PORT = 5434;
const TEST_DB = "test_xdriver_ddl_exact_check";

async function verifyMigrationSql() {
  console.log("[LOCAL CHECK] Testing exact migration SQL on isolated local PostgreSQL...");

  const adminClient = new Client({
    user: "postgres",
    password: "password",
    port: PG_PORT,
    host: "localhost",
    database: "postgres",
  });
  await adminClient.connect();
  await adminClient.query(`
    SELECT pg_terminate_backend(pid) 
    FROM pg_stat_activity 
    WHERE datname = '${TEST_DB}' AND pid <> pg_backend_pid();
  `);
  await adminClient.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE);`);
  await adminClient.query(`CREATE DATABASE ${TEST_DB};`);
  await adminClient.end();

  const client = new Client({
    user: "postgres",
    password: "password",
    port: PG_PORT,
    host: "localhost",
    database: TEST_DB,
  });
  await client.connect();

  // 1. Create base pre-migration schema matching Supabase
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
      "status" TEXT NOT NULL,
      "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP
    );

    INSERT INTO "User" ("id", "email") VALUES ('user-001', 'cjp490114@gmail.com');
    INSERT INTO "XAccount" ("id", "userId", "handle", "apiKey") VALUES ('acc-001', 'user-001', '@iroiro0029', 'raw_key_123');
    INSERT INTO "PostLog" ("id", "xAccountId", "postType", "status") VALUES ('log-001', 'acc-001', 'NORMAL_POST', 'SUCCESS');
    INSERT INTO "PostLog" ("id", "xAccountId", "postType", "status") VALUES ('log-002', 'acc-001', 'QUOTE_TWEET', 'SUCCESS');
  `);

  const migrationSql = `
    BEGIN;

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

  // First run
  await client.query(migrationSql);
  console.log("✔ First run succeeded.");

  // Second run (idempotency check)
  await client.query(migrationSql);
  console.log("✔ Second run (idempotency) succeeded.");

  // Verify data preservation
  const userCheck = await client.query(`SELECT email FROM "User";`);
  assert.equal(userCheck.rows.length, 1);
  assert.equal(userCheck.rows[0].email, "cjp490114@gmail.com");

  const xAccCheck = await client.query(`SELECT handle, "apiKey", "scheduleSlots" FROM "XAccount";`);
  assert.equal(xAccCheck.rows.length, 1);
  assert.equal(xAccCheck.rows[0].apiKey, "raw_key_123");
  assert.equal(xAccCheck.rows[0].scheduleSlots, null); // Column added, value null

  const postLogCheck = await client.query(`SELECT COUNT(*) as cnt FROM "PostLog";`);
  assert.equal(Number(postLogCheck.rows[0].cnt), 2);

  const migCheck = await client.query(`SELECT migration_name FROM "_prisma_migrations" ORDER BY started_at;`);
  assert.equal(migCheck.rows.length, 3);
  console.log("✔ Prisma migrations registered:", migCheck.rows.map(r => r.migration_name).join(", "));

  // Clean up
  await client.end();
  const cleanup = new Client({ user: "postgres", password: "password", port: PG_PORT, host: "localhost", database: "postgres" });
  await cleanup.connect();
  await cleanup.query(`
    SELECT pg_terminate_backend(pid) 
    FROM pg_stat_activity 
    WHERE datname = '${TEST_DB}' AND pid <> pg_backend_pid();
  `);
  await cleanup.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE);`);
  await cleanup.end();
  console.log("✔ Local check completed 100% cleanly.");
}

verifyMigrationSql().catch(e => {
  console.error("Local check failed:", e);
  process.exit(1);
});
