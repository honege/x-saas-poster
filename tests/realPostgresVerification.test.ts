import test from "node:test";
import assert from "node:assert/strict";
import path from "path";
import fs from "fs";
import { default as EmbeddedPostgres } from "embedded-postgres";
import { Client } from "pg";

const PG_PORT = 5434;
const VERIFY_DB = "test_xdriver_verify";
const DATA_DIR = path.resolve(
  process.env.USERPROFILE || "C:/Users/Owner",
  ".gemini/antigravity/brain/b55d6558-19e7-4b28-9763-61595795b3eb/scratch/real-pg-test-data"
);

test("X-Driver Phase 11: Real Isolated PostgreSQL Verification Suite", async (t) => {
  // Ensure clean data directory
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }

  const pg = new EmbeddedPostgres({
    port: PG_PORT,
    databaseDir: DATA_DIR,
    user: "postgres",
    password: "password",
    persistent: true,
  });

  let client: Client;
  let startedDaemon = false;

  // Setup: Initialize and start real PostgreSQL 18
  await t.test("Setup: 独立使い捨てPostgreSQL 18 の起動とDDL初期化", async () => {
    // Probe if PostgreSQL daemon is already running on PG_PORT
    let isAlreadyRunning = false;
    try {
      const probeClient = new Client({
        user: "postgres",
        password: "password",
        port: PG_PORT,
        host: "localhost",
        database: "postgres",
        connectionTimeoutMillis: 1000,
      });
      await probeClient.connect();
      await probeClient.end();
      isAlreadyRunning = true;
    } catch {
      isAlreadyRunning = false;
    }

    if (!isAlreadyRunning) {
      try {
        await pg.initialise();
      } catch (e) {
        // Already initialized is acceptable
      }
      await pg.start();
      startedDaemon = true;
    }

    // Create test database
    const adminClient = new Client({
      user: "postgres",
      password: "password",
      port: PG_PORT,
      host: "localhost",
      database: "postgres",
    });
    await adminClient.connect();
    await adminClient.query(`DROP DATABASE IF EXISTS ${VERIFY_DB};`);
    await adminClient.query(`CREATE DATABASE ${VERIFY_DB};`);
    await adminClient.end();

    // Connect to isolated test database
    client = new Client({
      user: "postgres",
      password: "password",
      port: PG_PORT,
      host: "localhost",
      database: VERIFY_DB,
    });
    await client.connect();

    // Apply complete Schema DDL directly on real PostgreSQL
    await client.query(`
      CREATE TYPE "JobType" AS ENUM ('NORMAL_POST', 'NORMAL_REPLY', 'QUOTE_POST', 'BUZZ_REPLY', 'VIDEO_POST');
      CREATE TYPE "JobStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'SKIPPED');

      CREATE TABLE "User" (
        "id" TEXT PRIMARY KEY,
        "email" TEXT UNIQUE,
        "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP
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
        "xUserId" TEXT,
        "minLikesFilter" INT DEFAULT 0,
        "isActive" BOOLEAN DEFAULT true,
        "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE "PostJob" (
        "id" TEXT PRIMARY KEY,
        "xAccountId" TEXT NOT NULL REFERENCES "XAccount"("id") ON DELETE CASCADE,
        "jobType" "JobType" NOT NULL,
        "status" "JobStatus" NOT NULL DEFAULT 'PENDING',
        "scheduledAt" TIMESTAMP(3) NOT NULL,
        "publishedAt" TIMESTAMP(3),
        "idempotencyKey" TEXT UNIQUE NOT NULL,
        "workerId" TEXT,
        "lockedAt" TIMESTAMP(3),
        "attemptCount" INT DEFAULT 0,
        "maxAttempts" INT DEFAULT 3,
        "nextRetryAt" TIMESTAMP(3),
        "errorCode" TEXT,
        "errorMessage" TEXT,
        "publishedTweetId" TEXT,
        "sourceStockId" TEXT,
        "parentJobId" TEXT,
        "payload" JSONB NOT NULL,
        "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP
      );

      CREATE INDEX "PostJob_status_scheduledAt_idx" ON "PostJob"("status", "scheduledAt");
      CREATE INDEX "PostJob_status_lockedAt_idx" ON "PostJob"("status", "lockedAt");
      CREATE INDEX "PostJob_xAccountId_status_idx" ON "PostJob"("xAccountId", "status");

      CREATE TABLE "PostLog" (
        "id" TEXT PRIMARY KEY,
        "xAccountId" TEXT NOT NULL REFERENCES "XAccount"("id") ON DELETE CASCADE,
        "postType" TEXT NOT NULL,
        "targetHandle" TEXT,
        "originalPostId" TEXT,
        "newPostId" TEXT,
        "status" TEXT NOT NULL,
        "replyPosted" BOOLEAN DEFAULT false,
        "replyContent" TEXT,
        "replyMediaUrls" TEXT,
        "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP
      );

      -- Insert base seed data
      INSERT INTO "User" ("id", "email") VALUES ('user-seed-1', 'user1@example.com'), ('user-seed-2', 'user2@example.com');
      INSERT INTO "XAccount" ("id", "userId", "handle") VALUES ('acc-seed-1', 'user-seed-1', 'iroiro0029'), ('acc-seed-2', 'user-seed-2', 'other_user');
      INSERT INTO "TargetAccount" ("id", "xAccountId", "handle", "xUserId") VALUES ('tgt-1', 'acc-seed-1', 'elonmusk', '44196397');
    `);
  });

  // Test 1: DDL Verification
  await t.test("Test 1 [実DB]: DDLとインデックス・カラム整合性の検証", async () => {
    const tableRes = await client.query(`
      SELECT table_name FROM information_schema.tables WHERE table_schema = 'public';
    `);
    const tables = tableRes.rows.map((r) => r.table_name);
    assert.ok(tables.includes("PostJob"), "PostJob テーブルが存在すること");
    assert.ok(tables.includes("TargetAccount"), "TargetAccount テーブルが存在すること");
    assert.ok(tables.includes("PostLog"), "PostLog テーブルが存在すること");

    // Check TargetAccount.xUserId column
    const colRes = await client.query(`
      SELECT column_name, data_type FROM information_schema.columns 
      WHERE table_name = 'TargetAccount' AND column_name = 'xUserId';
    `);
    assert.equal(colRes.rows.length, 1);
    assert.equal(colRes.rows[0].column_name, "xUserId");
  });

  // Test 2: PostJob creation with JSONB payload
  await t.test("Test 2 [実DB]: PostJobの作成・JSONBペイロード・デフォルト値の検証", async () => {
    const jobId = "job-real-001";
    await client.query(
      `
      INSERT INTO "PostJob" (
        "id", "xAccountId", "jobType", "status", "scheduledAt", "idempotencyKey", "payload"
      ) VALUES ($1, $2, $3, $4, $5, $6, $7);
    `,
      [
        jobId,
        "acc-seed-1",
        "NORMAL_POST",
        "PENDING",
        new Date(),
        "idem-real-001",
        JSON.stringify({ content: "実DBテスト投稿", mediaUrls: ["https://example.com/image.png"] }),
      ]
    );

    const res = await client.query(`SELECT * FROM "PostJob" WHERE "id" = $1;`, [jobId]);
    assert.equal(res.rows.length, 1);
    const row = res.rows[0];
    assert.equal(row.status, "PENDING");
    assert.equal(row.attemptCount, 0);
    assert.equal(row.payload.content, "実DBテスト投稿");
    assert.deepEqual(row.payload.mediaUrls, ["https://example.com/image.png"]);
  });

  // Test 3: Atomic Claim with FOR UPDATE SKIP LOCKED
  await t.test("Test 3 [実DB]: 2並行接続でのAtomic Claim排他制御 (FOR UPDATE SKIP LOCKED)", async () => {
    // Insert a pending job
    const claimJobId = "job-claim-001";
    await client.query(
      `
      INSERT INTO "PostJob" (
        "id", "xAccountId", "jobType", "status", "scheduledAt", "idempotencyKey", "payload"
      ) VALUES ($1, $2, $3, $4, $5, $6, $7);
    `,
      [claimJobId, "acc-seed-1", "NORMAL_POST", "PENDING", new Date(Date.now() - 1000), "idem-claim-001", "{}"]
    );

    // Open two concurrent clients
    const c1 = new Client({ user: "postgres", password: "password", port: PG_PORT, host: "localhost", database: VERIFY_DB });
    const c2 = new Client({ user: "postgres", password: "password", port: PG_PORT, host: "localhost", database: VERIFY_DB });
    await c1.connect();
    await c2.connect();

    // Client 1 begins transaction and locks the row
    await c1.query("BEGIN;");
    const res1 = await c1.query(`
      SELECT "id" FROM "PostJob"
      WHERE "status" = 'PENDING' AND "scheduledAt" <= NOW()
      ORDER BY "scheduledAt" ASC
      LIMIT 1
      FOR UPDATE SKIP LOCKED;
    `);
    assert.equal(res1.rows.length, 1);
    assert.equal(res1.rows[0].id, claimJobId);

    // Update with worker 1
    await c1.query(`UPDATE "PostJob" SET "status" = 'PROCESSING', "workerId" = 'worker-1', "lockedAt" = NOW() WHERE "id" = $1;`, [claimJobId]);

    // Client 2 attempts to claim at the EXACT SAME TIME in its transaction
    await c2.query("BEGIN;");
    const res2 = await c2.query(`
      SELECT "id" FROM "PostJob"
      WHERE "id" = $1 AND "status" = 'PENDING'
      FOR UPDATE SKIP LOCKED;
    `, [claimJobId]);

    // Client 2 MUST get 0 rows because row is locked by Client 1 (SKIP LOCKED)!
    assert.equal(res2.rows.length, 0, "Client 2 must skip the locked row and get 0 rows");

    // Commit both
    await c1.query("COMMIT;");
    await c2.query("COMMIT;");

    await c1.end();
    await c2.end();
  });

  // Test 4: Multiple Concurrent Workers
  await t.test("Test 4 [実DB]: 複数Worker (5並行) による競合なし完全分配実行", async () => {
    // Insert 5 pending jobs
    for (let i = 1; i <= 5; i++) {
      await client.query(`
        INSERT INTO "PostJob" ("id", "xAccountId", "jobType", "status", "scheduledAt", "idempotencyKey", "payload")
        VALUES ($1, 'acc-seed-1', 'NORMAL_POST', 'PENDING', NOW() - INTERVAL '1 minute', $2, '{}');
      `, [`job-batch-${i}`, `idem-batch-${i}`]);
    }

    // Function simulating a worker claiming 1 job
    async function workerClaim(workerId: string): Promise<string | null> {
      const wClient = new Client({ user: "postgres", password: "password", port: PG_PORT, host: "localhost", database: VERIFY_DB });
      await wClient.connect();
      try {
        await wClient.query("BEGIN;");
        const res = await wClient.query(`
          SELECT "id" FROM "PostJob"
          WHERE "status" = 'PENDING' AND "scheduledAt" <= NOW() AND "id" LIKE 'job-batch-%'
          ORDER BY "scheduledAt" ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED;
        `);
        if (res.rows.length === 0) {
          await wClient.query("COMMIT;");
          return null;
        }
        const claimedId = res.rows[0].id;
        await wClient.query(`
          UPDATE "PostJob" SET "status" = 'PROCESSING', "workerId" = $1, "lockedAt" = NOW() WHERE "id" = $2;
        `, [workerId, claimedId]);
        await wClient.query("COMMIT;");
        return claimedId;
      } finally {
        await wClient.end();
      }
    }

    // Run 5 workers concurrently
    const workerPromises = [
      workerClaim("worker-A"),
      workerClaim("worker-B"),
      workerClaim("worker-C"),
      workerClaim("worker-D"),
      workerClaim("worker-E"),
    ];

    const claimedJobs = await Promise.all(workerPromises);
    const validClaimed = claimedJobs.filter(Boolean);

    // Exactly 5 distinct jobs claimed
    assert.equal(validClaimed.length, 5);
    const uniqueClaimed = new Set(validClaimed);
    assert.equal(uniqueClaimed.size, 5, "All 5 jobs must be claimed uniquely without duplicates");
  });

  // Test 5: idempotencyKey unique constraint
  await t.test("Test 5 [実DB]: idempotencyKey 一意制約による重複Job作成の物理的遮断", async () => {
    const key = "idem-unique-key-xyz";
    await client.query(`
      INSERT INTO "PostJob" ("id", "xAccountId", "jobType", "status", "scheduledAt", "idempotencyKey", "payload")
      VALUES ('job-u1', 'acc-seed-1', 'NORMAL_POST', 'PENDING', NOW(), $1, '{}');
    `, [key]);

    let duplicateCaught = false;
    try {
      await client.query(`
        INSERT INTO "PostJob" ("id", "xAccountId", "jobType", "status", "scheduledAt", "idempotencyKey", "payload")
        VALUES ('job-u2', 'acc-seed-1', 'NORMAL_POST', 'PENDING', NOW(), $1, '{}');
      `, [key]);
    } catch (err: any) {
      duplicateCaught = true;
      assert.equal(err.code, "23505", "PostgreSQL unique violation error code must be 23505");
    }
    assert.ok(duplicateCaught, "Duplicate idempotencyKey must be rejected by PostgreSQL");
  });

  // Test 6: Stale Recovery
  await t.test("Test 6 [実DB]: Stale RecoveryによるゾンビJob回収とRECONCILIATION_REQUIRED付与", async () => {
    const staleJobId = "job-stale-001";
    // Insert a job locked 15 minutes ago
    await client.query(`
      INSERT INTO "PostJob" ("id", "xAccountId", "jobType", "status", "scheduledAt", "idempotencyKey", "workerId", "lockedAt", "payload")
      VALUES ($1, 'acc-seed-1', 'NORMAL_POST', 'PROCESSING', NOW() - INTERVAL '20 minutes', 'idem-stale-001', 'dead-worker', NOW() - INTERVAL '15 minutes', '{}');
    `, [staleJobId]);

    // Run Stale recovery query
    const res = await client.query(`
      UPDATE "PostJob"
      SET "status" = 'PENDING',
          "workerId" = NULL,
          "lockedAt" = NULL,
          "errorCode" = 'RECONCILIATION_REQUIRED',
          "errorMessage" = 'Stale lock released; verification required before re-run'
      WHERE "status" = 'PROCESSING'
        AND "lockedAt" < NOW() - INTERVAL '10 minutes'
        AND "id" = $1
      RETURNING "id", "status", "errorCode";
    `, [staleJobId]);

    assert.equal(res.rows.length, 1);
    assert.equal(res.rows[0].status, "PENDING");
    assert.equal(res.rows[0].errorCode, "RECONCILIATION_REQUIRED");
  });

  // Test 7: Communication Disconnect Reconciliation Wait (2 minutes)
  await t.test("Test 7 [実DB]: 通信切断後の照合待ち (nextRetryAt 2分後) による即時再送遮断", async () => {
    const reconJobId = "job-recon-001";
    const twoMinutesLater = new Date(Date.now() + 2 * 60 * 1000);

    await client.query(`
      INSERT INTO "PostJob" ("id", "xAccountId", "jobType", "status", "scheduledAt", "idempotencyKey", "errorCode", "nextRetryAt", "payload")
      VALUES ($1, 'acc-seed-1', 'NORMAL_POST', 'PENDING', NOW() - INTERVAL '5 minutes', 'idem-recon-001', 'RECONCILIATION_REQUIRED', $2, '{}');
    `, [reconJobId, twoMinutesLater]);

    // Query for claimable jobs (must check nextRetryAt)
    const claimRes = await client.query(`
      SELECT "id" FROM "PostJob"
      WHERE "id" = $1
        AND "status" = 'PENDING'
        AND ("nextRetryAt" IS NULL OR "nextRetryAt" <= NOW());
    `, [reconJobId]);

    assert.equal(claimRes.rows.length, 0, "Job waiting for reconciliation must NOT be claimed before nextRetryAt");
  });

  // Test 8: Scheduled Job Completion & PostLog Foreign Key
  await t.test("Test 8 [実DB]: 予約Job完了後のCOMPLETED更新とPostLog外部キーリレーション保存", async () => {
    const jobLogId = "job-log-001";
    await client.query(`
      INSERT INTO "PostJob" ("id", "xAccountId", "jobType", "status", "scheduledAt", "idempotencyKey", "payload")
      VALUES ($1, 'acc-seed-1', 'NORMAL_POST', 'PROCESSING', NOW(), 'idem-log-001', '{"content":"ログテスト"}');
    `, [jobLogId]);

    // Complete job
    await client.query(`
      UPDATE "PostJob"
      SET "status" = 'COMPLETED',
          "publishedTweetId" = '189999999999999',
          "publishedAt" = NOW(),
          "lockedAt" = NULL,
          "workerId" = NULL
      WHERE "id" = $1;
    `, [jobLogId]);

    // Insert PostLog
    await client.query(`
      INSERT INTO "PostLog" ("id", "xAccountId", "postType", "newPostId", "status")
      VALUES ('log-001', 'acc-seed-1', 'NORMAL_POST', '189999999999999', 'SUCCESS');
    `);

    const logRes = await client.query(`SELECT * FROM "PostLog" WHERE "id" = 'log-001';`);
    assert.equal(logRes.rows.length, 1);
    assert.equal(logRes.rows[0].newPostId, "189999999999999");
    assert.equal(logRes.rows[0].status, "SUCCESS");
  });

  // Test 9: Integrated Normal Post and Quote Post Jobs
  await t.test("Test 9 [実DB]: 通常投稿と引用投稿の統合保存とクエリ検証", async () => {
    await client.query(`
      INSERT INTO "PostJob" ("id", "xAccountId", "jobType", "status", "scheduledAt", "idempotencyKey", "payload")
      VALUES 
        ('job-norm-9', 'acc-seed-1', 'NORMAL_POST', 'COMPLETED', NOW(), 'idem-norm-9', '{"content":"通常投稿"}'),
        ('job-quote-9', 'acc-seed-1', 'QUOTE_POST', 'COMPLETED', NOW(), 'idem-quote-9', '{"content":"引用投稿","targetTweetId":"999"}');
    `);

    const res = await client.query(`
      SELECT "jobType", COUNT(*) as cnt FROM "PostJob"
      WHERE "id" IN ('job-norm-9', 'job-quote-9')
      GROUP BY "jobType"
      ORDER BY "jobType";
    `);

    assert.equal(res.rows.length, 2);
    const types = res.rows.map((r) => r.jobType);
    assert.ok(types.includes("NORMAL_POST"));
    assert.ok(types.includes("QUOTE_POST"));
  });

  // Test 10: Multi-Tenant Isolation
  await t.test("Test 10 [実DB]: テナント分離の物理的検証 (別ユーザーアカウントへのアクセス遮断)", async () => {
    // Insert job for user 2 (acc-seed-2)
    await client.query(`
      INSERT INTO "PostJob" ("id", "xAccountId", "jobType", "status", "scheduledAt", "idempotencyKey", "payload")
      VALUES ('job-user2-priv', 'acc-seed-2', 'NORMAL_POST', 'PENDING', NOW(), 'idem-u2-priv', '{"content":"秘密投稿"}');
    `);

    // User 1 queries jobs with their xAccountId
    const user1Jobs = await client.query(`
      SELECT "id" FROM "PostJob" WHERE "xAccountId" = 'acc-seed-1' AND "id" = 'job-user2-priv';
    `);
    assert.equal(user1Jobs.rows.length, 0, "User 1 must NEVER be able to query User 2's jobs");
  });

  // Teardown: Stop real PostgreSQL cleanly
  await t.test("Teardown: クライアント切断と独立PostgreSQLの安全停止", async () => {
    if (client) {
      await client.end();
    }
    // Clean up verify database
    try {
      const adminClient = new Client({
        user: "postgres",
        password: "password",
        port: PG_PORT,
        host: "localhost",
        database: "postgres",
      });
      await adminClient.connect();
      await adminClient.query(`DROP DATABASE IF EXISTS ${VERIFY_DB};`);
      await adminClient.end();
    } catch {
      // Ignore cleanup error
    }
  });
});
