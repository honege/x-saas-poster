import path from "path";
import fs from "fs";
import { default as EmbeddedPostgres } from "embedded-postgres";
import { Client } from "pg";
import bcrypt from "bcryptjs";

const PG_PORT = 5434;
const DATA_DIR = path.resolve(
  process.env.USERPROFILE || "C:/Users/Owner",
  ".gemini/antigravity/brain/b55d6558-19e7-4b28-9763-61595795b3eb/scratch/real-pg-test-data"
);

async function main() {
  console.log(`[LocalDB] Initializing isolated PostgreSQL 18 at ${DATA_DIR} on port ${PG_PORT}...`);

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

  try {
    await pg.initialise();
  } catch (e) {
    // Already initialised is normal
  }

  await pg.start();
  console.log(`[LocalDB] PostgreSQL 18 is running on port ${PG_PORT}!`);

  // Ensure clean test_xdriver database exists
  const adminClient = new Client({
    user: "postgres",
    password: "password",
    port: PG_PORT,
    host: "localhost",
    database: "postgres",
  });
  await adminClient.connect();

  await adminClient.query("DROP DATABASE IF EXISTS test_xdriver;");
  await adminClient.query("CREATE DATABASE test_xdriver;");
  console.log("[LocalDB] Recreated clean database 'test_xdriver'");
  await adminClient.end();

  // Connect to test_xdriver
  const client = new Client({
    user: "postgres",
    password: "password",
    port: PG_PORT,
    host: "localhost",
    database: "test_xdriver",
  });
  await client.connect();

  console.log("[LocalDB] Applying Schema DDL...");

  // Apply complete schema
  await client.query(`
    DO $$ BEGIN
      CREATE TYPE "JobType" AS ENUM ('NORMAL_POST', 'NORMAL_REPLY', 'QUOTE_POST', 'BUZZ_REPLY', 'VIDEO_POST');
    EXCEPTION WHEN duplicate_object THEN null;
    END $$;

    DO $$ BEGIN
      CREATE TYPE "JobStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'SKIPPED');
    EXCEPTION WHEN duplicate_object THEN null;
    END $$;

    CREATE TABLE IF NOT EXISTS "User" (
      "id" TEXT PRIMARY KEY,
      "name" TEXT,
      "email" TEXT UNIQUE,
      "password" TEXT,
      "emailVerified" TIMESTAMP(3),
      "image" TEXT,
      "stripeCustomerId" TEXT UNIQUE,
      "stripeSubscriptionId" TEXT UNIQUE,
      "stripePriceId" TEXT,
      "stripeCurrentPeriodEnd" TIMESTAMP(3),
      "subscriptionTier" TEXT NOT NULL DEFAULT 'FREE',
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS "Account" (
      "id" TEXT PRIMARY KEY,
      "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
      "type" TEXT NOT NULL,
      "provider" TEXT NOT NULL,
      "providerAccountId" TEXT NOT NULL,
      "refresh_token" TEXT,
      "access_token" TEXT,
      "expires_at" INT,
      "token_type" TEXT,
      "scope" TEXT,
      "id_token" TEXT,
      "session_state" TEXT,
      CONSTRAINT "Account_provider_providerAccountId_key" UNIQUE ("provider", "providerAccountId")
    );

    CREATE TABLE IF NOT EXISTS "Session" (
      "id" TEXT PRIMARY KEY,
      "sessionToken" TEXT UNIQUE NOT NULL,
      "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
      "expires" TIMESTAMP(3) NOT NULL
    );

    CREATE TABLE IF NOT EXISTS "VerificationToken" (
      "identifier" TEXT NOT NULL,
      "token" TEXT UNIQUE NOT NULL,
      "expires" TIMESTAMP(3) NOT NULL,
      CONSTRAINT "VerificationToken_identifier_token_key" UNIQUE ("identifier", "token")
    );

    CREATE TABLE IF NOT EXISTS "XAccount" (
      "id" TEXT PRIMARY KEY,
      "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
      "handle" TEXT NOT NULL,
      "apiKey" TEXT,
      "apiSecret" TEXT,
      "accessToken" TEXT,
      "accessSecret" TEXT,
      "proxyUrl" TEXT,
      "isActive" BOOLEAN NOT NULL DEFAULT false,
      "postIntervalMin" INT NOT NULL DEFAULT 60,
      "postIntervalMax" INT NOT NULL DEFAULT 120,
      "scheduleSlots" TEXT,
      "autoReplyEnabled" BOOLEAN NOT NULL DEFAULT false,
      "replyThreshold" INT NOT NULL DEFAULT 1000,
      "replyTemplate" TEXT,
      "selfReplyMode" TEXT NOT NULL DEFAULT 'NOTIFY_ONLY',
      "replyMediaUrl" TEXT,
      "qrtCommentMode" TEXT NOT NULL DEFAULT 'AI',
      "qrtPostOrder" TEXT NOT NULL DEFAULT 'RANDOM',
      "dailyApiLimit" INT NOT NULL DEFAULT 45,
      "dailyPostCount" INT NOT NULL DEFAULT 0,
      "lastPostDate" TEXT,
      "postStartHour" INT NOT NULL DEFAULT 9,
      "postEndHour" INT NOT NULL DEFAULT 23,
      "normalPostEnabled" BOOLEAN NOT NULL DEFAULT false,
      "normalPostOrder" TEXT NOT NULL DEFAULT 'SEQUENTIAL',
      "normalPostInterval" INT NOT NULL DEFAULT 60,
      "normalPostFluctuation" INT NOT NULL DEFAULT 15,
      "autoCleanupHours" INT NOT NULL DEFAULT 0,
      "normalPostReplyDelay" INT NOT NULL DEFAULT 5,
      "lineNotifyToken" TEXT,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS "NormalPostStock" (
      "id" TEXT PRIMARY KEY,
      "xAccountId" TEXT NOT NULL REFERENCES "XAccount"("id") ON DELETE CASCADE,
      "content" TEXT NOT NULL,
      "mediaUrls" TEXT,
      "replyContent" TEXT,
      "replyMediaUrls" TEXT,
      "isPosted" BOOLEAN NOT NULL DEFAULT false,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS "CommentStock" (
      "id" TEXT PRIMARY KEY,
      "xAccountId" TEXT NOT NULL REFERENCES "XAccount"("id") ON DELETE CASCADE,
      "content" TEXT NOT NULL,
      "isActive" BOOLEAN NOT NULL DEFAULT true,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS "TargetAccount" (
      "id" TEXT PRIMARY KEY,
      "xAccountId" TEXT NOT NULL REFERENCES "XAccount"("id") ON DELETE CASCADE,
      "handle" TEXT NOT NULL,
      "xUserId" TEXT,
      "minLikesFilter" INT NOT NULL DEFAULT 0,
      "isActive" BOOLEAN NOT NULL DEFAULT true,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS "TargetTweetStock" (
      "id" TEXT PRIMARY KEY,
      "xAccountId" TEXT NOT NULL REFERENCES "XAccount"("id") ON DELETE CASCADE,
      "targetHandle" TEXT NOT NULL,
      "tweetId" TEXT NOT NULL,
      "text" TEXT NOT NULL,
      "isQuoted" BOOLEAN NOT NULL DEFAULT false,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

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

    CREATE TABLE IF NOT EXISTS "PostLog" (
      "id" TEXT PRIMARY KEY,
      "xAccountId" TEXT NOT NULL REFERENCES "XAccount"("id") ON DELETE CASCADE,
      "postType" TEXT NOT NULL,
      "targetHandle" TEXT,
      "originalPostId" TEXT,
      "newPostId" TEXT,
      "status" TEXT NOT NULL,
      "replyPosted" BOOLEAN NOT NULL DEFAULT false,
      "replyContent" TEXT,
      "replyMediaUrls" TEXT,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS "PostJob_status_scheduledAt_idx" ON "PostJob"("status", "scheduledAt");
    CREATE INDEX IF NOT EXISTS "PostJob_status_lockedAt_idx" ON "PostJob"("status", "lockedAt");
    CREATE INDEX IF NOT EXISTS "PostJob_xAccountId_status_idx" ON "PostJob"("xAccountId", "status");
  `);

  console.log("[LocalDB] Schema DDL verified. Seeding master account & sample data...");

  // Seed User
  const masterPasswordHash = bcrypt.hashSync("password123", 10);
  const masterUserId = "user-master-001";

  await client.query(`
    INSERT INTO "User" ("id", "name", "email", "password", "subscriptionTier", "createdAt", "updatedAt")
    VALUES ($1, 'Master Admin', 'master@xdriver.local', $2, 'MASTER', NOW(), NOW())
    ON CONFLICT ("id") DO UPDATE SET "password" = $2;
  `, [masterUserId, masterPasswordHash]);

  // Seed XAccount
  const accountId = "acc-master-demo";
  const defaultSchedule = JSON.stringify([
    { id: "slot-1", time: "09:00", postType: "NORMAL_POST", isEnabled: true },
    { id: "slot-2", time: "12:30", postType: "QUOTE_POST_NEWEST", isEnabled: true, commentTemplate: "💭" },
    { id: "slot-3", time: "18:00", postType: "NORMAL_POST", isEnabled: true },
    { id: "slot-4", time: "21:00", postType: "QUOTE_POST_HISTORICAL_OLDEST", isEnabled: true, commentTemplate: "📌" },
  ]);

  await client.query(`
    INSERT INTO "XAccount" (
      "id", "userId", "handle", "apiKey", "apiSecret", "accessToken", "accessSecret",
      "isActive", "postIntervalMin", "postIntervalMax", "scheduleSlots",
      "autoReplyEnabled", "replyThreshold", "selfReplyMode", "lineNotifyToken",
      "dailyApiLimit", "dailyPostCount", "normalPostEnabled", "normalPostOrder",
      "normalPostInterval", "normalPostFluctuation"
    )
    VALUES (
      $1, $2, '@xdriver_master', 'enc:mock_key', 'enc:mock_secret', 'enc:mock_token', 'enc:mock_access_secret',
      true, 60, 120, $3,
      true, 1000, 'NOTIFY_ONLY', 'U_DEMO_LINE_USER_001',
      45, 2, true, 'SEQUENTIAL',
      60, 15
    )
    ON CONFLICT ("id") DO NOTHING;
  `, [accountId, masterUserId, defaultSchedule]);

  // Seed NormalPostStocks
  await client.query(`
    INSERT INTO "NormalPostStock" ("id", "xAccountId", "content", "replyContent", "isPosted")
    VALUES
      ('stock-1', $1, '【エンジニア必見】最新のAIエージェント開発環境を徹底解説。自動化の未来を体感してください。', '詳細な実装リポジトリはこちらから確認できます！', false),
      ('stock-2', $1, '業務効率化を加速するSaaS運用のベストプラクティス3選。時間を味方につける戦略とは？', '質問や感想はリプ欄へお気軽にどうぞ！', false),
      ('stock-3', $1, '【完了済み投稿サンプル】自動投稿テストの履歴確認用ポストです。', '追撃スレッドリプライのサンプル', true)
    ON CONFLICT ("id") DO NOTHING;
  `, [accountId]);

  // Seed TargetAccounts
  await client.query(`
    INSERT INTO "TargetAccount" ("id", "xAccountId", "handle", "xUserId", "minLikesFilter", "isActive")
    VALUES
      ('target-1', $1, '@elonmusk', '44196397', 500, true),
      ('target-2', $1, '@sama', '1605', 200, true)
    ON CONFLICT ("id") DO NOTHING;
  `, [accountId]);

  // Seed CommentStocks
  await client.query(`
    INSERT INTO "CommentStock" ("id", "xAccountId", "content", "isActive")
    VALUES
      ('comment-1', $1, 'これは非常に示唆に富む洞察ですね。今後の動向に注目です。', true),
      ('comment-2', $1, 'まさに同感です！現場のエンジニアにとって大きな転換点になりますね。', true)
    ON CONFLICT ("id") DO NOTHING;
  `, [accountId]);

  // Seed TargetTweetStocks
  await client.query(`
    INSERT INTO "TargetTweetStock" ("id", "xAccountId", "targetHandle", "tweetId", "text", "isQuoted")
    VALUES
      ('tt-1', $1, '@elonmusk', '1899999901', 'AI progress is accelerating faster than predicted.', false),
      ('tt-2', $1, '@sama', '1899999902', 'AGI will change everything about how software is built.', false)
    ON CONFLICT ("id") DO NOTHING;
  `, [accountId]);

  // Seed PostJobs
  await client.query(`
    INSERT INTO "PostJob" ("id", "xAccountId", "jobType", "status", "scheduledAt", "idempotencyKey", "payload")
    VALUES
      (
        'job-sample-normal',
        $1,
        'NORMAL_POST',
        'PENDING',
        NOW() + INTERVAL '30 minutes',
        'idem-demo-normal-1',
        '{"content":"【次回予定】AIエージェントによる次世代自動化の解説です。","xAccountId":"acc-master-demo","jobType":"NORMAL_POST","jobSubtype":"NORMAL_POST"}'
      ),
      (
        'job-sample-quote',
        $1,
        'QUOTE_POST',
        'PENDING',
        NOW() + INTERVAL '1 hour',
        'idem-demo-quote-1',
        '{"content":"素晴らしい洞察です！","xAccountId":"acc-master-demo","jobType":"QUOTE_POST","jobSubtype":"QUOTE_POST","resolveAtRuntime":true,"order":"NEWEST"}'
      ),
      (
        'job-sample-buzz-measure',
        $1,
        'BUZZ_REPLY',
        'PENDING',
        NOW() + INTERVAL '5 minutes',
        'idem-demo-buzz-1',
        '{"content":"[BuzzMeasure] tweet:mock_101 timing:5m","xAccountId":"acc-master-demo","jobType":"BUZZ_REPLY","jobSubtype":"BUZZ_MEASUREMENT","targetTweetId":"mock_101","extra":{"isBuzzMeasurement":true,"timingMinutes":5,"threshold":1000}}'
      ),
      (
        'job-sample-manual-verify',
        $1,
        'NORMAL_POST',
        'FAILED',
        NOW() - INTERVAL '10 minutes',
        'idem-demo-manual-1',
        '{"content":"通信切断後の要手動確認サンプルジョブです。","xAccountId":"acc-master-demo","jobType":"NORMAL_POST"}'
      )
    ON CONFLICT ("id") DO NOTHING;
  `, [accountId]);

  await client.query(`
    UPDATE "PostJob"
    SET "errorCode" = 'MANUAL_VERIFICATION_REQUIRED',
        "errorMessage" = '通信切断後の照合確認上限に達しましたが投稿の存否を確定できませんでした。二重投稿防止のため自動再送を停止しました。Xアカウントのタイムラインを手動確認してください。'
    WHERE "id" = 'job-sample-manual-verify';
  `);

  // Seed PostLogs
  await client.query(`
    INSERT INTO "PostLog" ("id", "xAccountId", "postType", "newPostId", "status", "replyContent", "createdAt")
    VALUES
      ('log-sample-1', $1, 'NORMAL_POST', '1899999991', 'SUCCESS', 'スレッドリプライ完了', NOW() - INTERVAL '2 hours'),
      ('log-sample-2', $1, 'QUOTE_POST', '1899999992', 'SUCCESS', '引用投稿完了', NOW() - INTERVAL '1 hour'),
      ('log-sample-3', $1, 'BUZZ_NOTIFICATION', 'uuid-retry-line-001', 'SENT', '🔥【バズ検知】インプレッション1500突破！', NOW() - INTERVAL '30 minutes')
    ON CONFLICT ("id") DO NOTHING;
  `, [accountId]);

  console.log("=======================================================================");
  console.log("🎉 Local PostgreSQL 18 & Seed Data Ready!");
  console.log("Database: postgresql://postgres:password@localhost:5434/test_xdriver");
  console.log("Login User: master@xdriver.local");
  console.log("Login Pass: password123");
  console.log("X Account: @xdriver_master (id: acc-master-demo)");
  console.log("=======================================================================");

  // Keep alive
  setInterval(() => {}, 60000);
}

main().catch((err) => {
  console.error("[LocalDB] Fatal error:", err);
  process.exit(1);
});
