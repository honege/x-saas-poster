import test from "node:test";
import assert from "node:assert/strict";
import path from "path";
import fs from "fs";
import { default as EmbeddedPostgres } from "embedded-postgres";
import { Client } from "pg";
import { PrismaClient, JobStatus, JobType } from "@prisma/client";
import {
  claimScopedSingleQuoteJob,
  executeScopedSingleQuoteJob,
  enqueueScopedSingleQuoteJob,
} from "../src/lib/queue/scopedQuoteTestExecutor";
import { resolveQuoteTargetAtRuntime, enqueueQuotePost } from "../src/lib/queue/quotePostEnqueuer";
import { createScopedQuoteApprovalConfig, computeQuoteTextHash } from "../src/lib/scopedQuoteApproval";
import { encryptSecret } from "../src/lib/crypto";
import { TwitterTargetFetcherAdapter } from "../src/lib/twitterTargetAdapter";

const PG_PORT = 5434;
const TEST_DB = "test_xdriver_phase7_quote";
const DATA_DIR = path.resolve(
  process.env.USERPROFILE || "C:/Users/Owner",
  ".gemini/antigravity/brain/b55d6558-19e7-4b28-9763-61595795b3eb/scratch/real-pg-test-data"
);
const PG_URL = `postgresql://postgres:password@localhost:${PG_PORT}/${TEST_DB}`;

test("X-Driver Phase 7-3: Real Isolated PostgreSQL Auto-Quote Concurrency & Safety Verification Suite", async (t) => {
  let pgInstance: EmbeddedPostgres | null = null;
  let startedDaemon = false;
  let adminClient: Client;
  let client: Client;
  let prisma: PrismaClient;

  // Setup: Ensure local PostgreSQL is running and initialize clean schema
  await t.test("Setup: 独立PostgreSQL 18 の接続確認・DDL初期化・Prisma接続", async () => {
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
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      pgInstance = new EmbeddedPostgres({
        port: PG_PORT,
        databaseDir: DATA_DIR,
        user: "postgres",
        password: "password",
        persistent: true,
      });
      try {
        await pgInstance.initialise();
      } catch {}
      await pgInstance.start();
      startedDaemon = true;
    }

    adminClient = new Client({
      user: "postgres",
      password: "password",
      port: PG_PORT,
      host: "localhost",
      database: "postgres",
    });
    await adminClient.connect();
    await adminClient.query(`DROP DATABASE IF EXISTS ${TEST_DB};`);
    await adminClient.query(`CREATE DATABASE ${TEST_DB};`);
    await adminClient.end();

    client = new Client({
      user: "postgres",
      password: "password",
      port: PG_PORT,
      host: "localhost",
      database: TEST_DB,
    });
    await client.connect();

    // Apply complete schema
    await client.query(`
      CREATE TYPE "JobType" AS ENUM ('NORMAL_POST', 'NORMAL_REPLY', 'QUOTE_POST', 'BUZZ_REPLY', 'VIDEO_POST');
      CREATE TYPE "JobStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'SKIPPED');

      CREATE TABLE "User" (
        "id" TEXT PRIMARY KEY,
        "email" TEXT UNIQUE,
        "subscriptionTier" TEXT DEFAULT 'MASTER',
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
        "proxyUrl" TEXT,
        "isActive" BOOLEAN DEFAULT true,
        "postIntervalMin" INT DEFAULT 60,
        "postIntervalMax" INT DEFAULT 120,
        "scheduleSlots" TEXT,
        "autoReplyEnabled" BOOLEAN DEFAULT false,
        "replyThreshold" INT DEFAULT 1000,
        "replyTemplate" TEXT,
        "selfReplyMode" TEXT DEFAULT 'NOTIFY_ONLY',
        "replyMediaUrl" TEXT,
        "qrtCommentMode" TEXT DEFAULT 'AI',
        "qrtPostOrder" TEXT DEFAULT 'RANDOM',
        "dailyApiLimit" INT DEFAULT 45,
        "dailyPostCount" INT DEFAULT 0,
        "lastPostDate" TEXT,
        "postStartHour" INT DEFAULT 9,
        "postEndHour" INT DEFAULT 23,
        "normalPostEnabled" BOOLEAN DEFAULT false,
        "normalPostOrder" TEXT DEFAULT 'SEQUENTIAL',
        "normalPostInterval" INT DEFAULT 60,
        "normalPostFluctuation" INT DEFAULT 15,
        "autoCleanupHours" INT DEFAULT 0,
        "normalPostReplyDelay" INT DEFAULT 5,
        "lineNotifyToken" TEXT,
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

      CREATE TABLE "CommentStock" (
        "id" TEXT PRIMARY KEY,
        "xAccountId" TEXT NOT NULL REFERENCES "XAccount"("id") ON DELETE CASCADE,
        "content" TEXT NOT NULL,
        "isActive" BOOLEAN DEFAULT true,
        "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE "NormalPostStock" (
        "id" TEXT PRIMARY KEY,
        "xAccountId" TEXT NOT NULL REFERENCES "XAccount"("id") ON DELETE CASCADE,
        "content" TEXT NOT NULL,
        "mediaUrls" TEXT,
        "replyContent" TEXT,
        "replyMediaUrls" TEXT,
        "isPosted" BOOLEAN DEFAULT false,
        "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE "TargetTweetStock" (
        "id" TEXT PRIMARY KEY,
        "xAccountId" TEXT NOT NULL REFERENCES "XAccount"("id") ON DELETE CASCADE,
        "targetHandle" TEXT NOT NULL,
        "tweetId" TEXT NOT NULL,
        "text" TEXT NOT NULL,
        "isQuoted" BOOLEAN DEFAULT false,
        "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP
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
        "maxAttempts" INT DEFAULT 1,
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

      -- Base seeds
      INSERT INTO "User" ("id", "email") VALUES ('user-p7-1', 'user-p7-1@example.com'), ('user-p7-2', 'user-p7-2@example.com');
      INSERT INTO "XAccount" ("id", "userId", "handle", "apiKey", "apiSecret", "accessToken", "accessSecret")
      VALUES
        ('acc-yamada', 'user-p7-1', '@yamadam0001', '${encryptSecret("k1")}', '${encryptSecret("s1")}', '${encryptSecret("t1")}', '${encryptSecret("as1")}'),
        ('acc-tenant-b', 'user-p7-2', '@tenant_b', '${encryptSecret("k2")}', '${encryptSecret("s2")}', '${encryptSecret("t2")}', '${encryptSecret("as2")}');

      INSERT INTO "TargetAccount" ("id", "xAccountId", "handle", "xUserId")
      VALUES ('tgt-influencer', 'acc-yamada', '@tech_influencer', 'uid_influencer_999');

      INSERT INTO "CommentStock" ("id", "xAccountId", "content", "isActive")
      VALUES ('cs-1', 'acc-yamada', '素晴らしい知見ですね！ #001', true);
    `);

    prisma = new PrismaClient({
      datasources: { db: { url: PG_URL } },
    });
  });

  // Test 1: 同一Jobに対する並列Cron起動時の FOR UPDATE SKIP LOCKED 単一Claim検証
  await t.test("Test 1 [実PostgreSQL]: 同一Jobの並行Claim排他制御 (FOR UPDATE SKIP LOCKED)", async () => {
    const jobId = "job-atomic-claim-test";
    const now = new Date();

    await prisma.postJob.create({
      data: {
        id: jobId,
        xAccountId: "acc-yamada",
        jobType: JobType.QUOTE_POST,
        status: JobStatus.PENDING,
        scheduledAt: now,
        idempotencyKey: "idem-atomic-claim-1",
        payload: {
          content: "並行テストコメント",
          targetHandle: "@tech_influencer",
          resolveAtRuntime: true,
        },
        attemptCount: 0,
        maxAttempts: 1,
      },
    });

    // 2並行ワーカーが同時に同一JobのClaimを試行
    const [claimA, claimB] = await Promise.all([
      claimScopedSingleQuoteJob({ jobId, xAccountId: "acc-yamada", workerId: "worker-A", now }, prisma),
      claimScopedSingleQuoteJob({ jobId, xAccountId: "acc-yamada", workerId: "worker-B", now }, prisma),
    ]);

    // 排他制御により、1つだけが取得成功し、もう1つはnullになること
    const claimedCount = (claimA ? 1 : 0) + (claimB ? 1 : 0);
    assert.equal(claimedCount, 1, "Exactly one worker must claim the job");

    const winner = claimA || claimB;
    assert.ok(winner);
    assert.equal(winner.id, jobId);
    assert.equal(winner.status, JobStatus.PROCESSING);
    assert.equal(winner.attemptCount, 1);

    // DB上の実レコードの確認
    const dbJob = await prisma.postJob.findUnique({ where: { id: jobId } });
    assert.equal(dbJob?.status, JobStatus.PROCESSING);
    assert.equal(dbJob?.attemptCount, 1);
  });

  // Test 2: 同一Tweet IDの二重引用防止（過去PostLog SUCCESS履歴の除外）
  await t.test("Test 2 [実PostgreSQL]: 別Job同士の同一Tweet二重引用防止（過去SUCCESS履歴の完全除外）", async () => {
    const historicalTweetId = "1849100000000000001";
    const candidate2TweetId = "1849100000000000002";

    // 過去にSUCCESSとして記録されたPostLogを作成
    await prisma.postLog.create({
      data: {
        id: "log-history-quoted",
        xAccountId: "acc-yamada",
        postType: JobType.QUOTE_POST,
        targetHandle: "@tech_influencer",
        originalPostId: historicalTweetId,
        newPostId: "quote_tweet_published_hist_01",
        status: "SUCCESS",
      },
    });

    const mockFetcher: TwitterTargetFetcherAdapter = {
      async fetchTargetTweets() {
        return [
          {
            id: historicalTweetId, // 過去に引用成功済み（除外されるべき）
            text: "Past tweet already quoted",
            authorHandle: "@tech_influencer",
            createdAt: new Date().toISOString(),
            likeCount: 100,
          },
          {
            id: candidate2TweetId, // 未引用の新鮮な候補（選定されるべき）
            text: "Fresh insightful tweet",
            authorHandle: "@tech_influencer",
            createdAt: new Date().toISOString(),
            likeCount: 50,
          },
        ];
      },
    };

    // 実行直前解決を実行
    const resolveResult = await resolveQuoteTargetAtRuntime(
      {
        jobId: "job-resolve-dup-test",
        xAccountId: "acc-yamada",
        order: "NEWEST",
        targetAccountHandleOverride: "@tech_influencer",
        fetcherAdapter: mockFetcher,
      },
      prisma
    );

    assert.equal(resolveResult.success, true);
    assert.ok(resolveResult.selectedTweet);
    assert.equal(resolveResult.selectedTweet.id, candidate2TweetId, "Must skip already-quoted tweet and select next candidate");
  });

  // Test 3: 同じアカウントの複数Jobによる同一Tweetの同時確保防止（待機中キューのTweet除外）
  await t.test("Test 3 [実PostgreSQL]: 同一アカウントの複数Jobによる同一投稿の同時確保防止", async () => {
    const activeReservedTweetId = "1849100000000000003";
    const freshCandidateTweetId = "1849100000000000004";

    // 別の先行Job (Job-Alpha) が既に targetTweetId = activeReservedTweetId を確保中 (PENDING)
    await prisma.postJob.create({
      data: {
        id: "job-alpha-active",
        xAccountId: "acc-yamada",
        jobType: JobType.QUOTE_POST,
        status: JobStatus.PENDING,
        scheduledAt: new Date(),
        idempotencyKey: "idem-alpha-active",
        payload: {
          targetTweetId: activeReservedTweetId,
          content: "Job Alpha comment",
          targetHandle: "@tech_influencer",
        },
      },
    });

    const mockFetcher: TwitterTargetFetcherAdapter = {
      async fetchTargetTweets() {
        return [
          {
            id: activeReservedTweetId, // 先行Jobが確保中（除外されるべき）
            text: "Reserved by Job Alpha",
            authorHandle: "@tech_influencer",
            createdAt: new Date().toISOString(),
            likeCount: 200,
          },
          {
            id: freshCandidateTweetId, // 空いている候補
            text: "Available candidate",
            authorHandle: "@tech_influencer",
            createdAt: new Date().toISOString(),
            likeCount: 30,
          },
        ];
      },
    };

    // 後続Job (Job-Beta) が実行直前解決を試みる
    const resolveResult = await resolveQuoteTargetAtRuntime(
      {
        jobId: "job-beta-candidate",
        xAccountId: "acc-yamada",
        order: "NEWEST",
        targetAccountHandleOverride: "@tech_influencer",
        fetcherAdapter: mockFetcher,
      },
      prisma
    );

    assert.equal(resolveResult.success, true);
    assert.equal(resolveResult.selectedTweet?.id, freshCandidateTweetId, "Must skip tweet currently reserved by another pending job");
  });

  // Test 4: 他テナントのデータ混入防止（マルチテナント分離）
  await t.test("Test 4 [実PostgreSQL]: 他テナントのデータ混入防止（マルチテナント分離）", async () => {
    // Tenant B の Job を作成
    const tenantBJobId = "job-tenant-b-private";
    await prisma.postJob.create({
      data: {
        id: tenantBJobId,
        xAccountId: "acc-tenant-b",
        jobType: JobType.QUOTE_POST,
        status: JobStatus.PENDING,
        scheduledAt: new Date(),
        idempotencyKey: "idem-tenant-b-1",
        payload: {
          content: "Tenant B private comment",
          targetHandle: "@tenant_b_influencer",
        },
      },
    });

    // Yamada アカウントのワーカーが Tenant B の Job を Claim しようとする
    const unauthorizedClaim = await claimScopedSingleQuoteJob(
      { jobId: tenantBJobId, xAccountId: "acc-yamada", workerId: "worker-yamada" },
      prisma
    );
    assert.equal(unauthorizedClaim, null, "Yamada account must NEVER claim Tenant B's job");

    // Executor での実行試行
    const execResult = await executeScopedSingleQuoteJob(
      {
        jobId: tenantBJobId,
        xAccountId: "acc-yamada",
        allowScopedDispatch: true,
      },
      prisma
    );
    assert.equal(execResult.executed, false);
    assert.equal(execResult.outcome, "BLOCKED_BY_GATE");
    assert.equal(execResult.errorCode, "ACCOUNT_MISMATCH");
  });

  // Test 5: Jobライフサイクル (PENDING -> PROCESSING -> COMPLETED) と確定データ不変性
  await t.test("Test 5 [実PostgreSQL]: Jobの完全ライフサイクル (PENDING -> PROCESSING -> COMPLETED) と確定値凍結", async () => {
    const lifecycleJobId = "job-lifecycle-e2e";
    const commentText = "確定コメント #001";
    const targetTweetId = "1849100000000000005";
    const now = new Date();

    await prisma.postJob.create({
      data: {
        id: lifecycleJobId,
        xAccountId: "acc-yamada",
        jobType: JobType.QUOTE_POST,
        status: JobStatus.PENDING,
        scheduledAt: now,
        idempotencyKey: "idem-lifecycle-e2e",
        payload: {
          content: commentText,
          targetHandle: "@tech_influencer",
          resolveAtRuntime: true,
        },
        attemptCount: 0,
        maxAttempts: 1,
      },
    });

    // 承認トークン設定
    const config = createScopedQuoteApprovalConfig({
      accountId: "acc-yamada",
      targetTweetId,
      jobId: lifecycleJobId,
      text: commentText,
      durationMinutes: 15,
    });
    process.env.X_SCOPED_QUOTE_DISPATCH_ENABLED = "true";
    process.env.X_SCOPED_QUOTE_APPROVAL_TOKEN = config.token;
    process.env.X_SCOPED_QUOTE_APPROVED_EXPIRES_AT = config.expiresAtIso;
    process.env.X_SCOPED_QUOTE_APPROVED_CREATED_AT = config.createdAtIso;
    process.env.X_SCOPED_QUOTE_APPROVED_ACCOUNT_ID = "acc-yamada";
    process.env.X_SCOPED_QUOTE_APPROVED_TARGET_TWEET_ID = targetTweetId;
    process.env.X_SCOPED_QUOTE_APPROVED_JOB_ID = lifecycleJobId;
    process.env.X_SCOPED_QUOTE_APPROVED_TEXT_HASH = computeQuoteTextHash(commentText);

    const mockFetcher: TwitterTargetFetcherAdapter = {
      async fetchTargetTweets() {
        return [
          {
            id: targetTweetId,
            text: "Target tweet content",
            authorHandle: "@tech_influencer",
            createdAt: new Date().toISOString(),
            likeCount: 88,
          },
        ];
      },
    };

    const mockTwitterClient = {
      readWrite: {
        v2: {
          tweet: async (text: string, opts: any) => {
            assert.equal(text, commentText);
            assert.equal(opts.quote_tweet_id, targetTweetId);
            return {
              data: {
                id: "published_quote_tweet_777",
                text,
              },
            };
          },
        },
      },
    };

    const runResult = await executeScopedSingleQuoteJob(
      {
        jobId: lifecycleJobId,
        xAccountId: "acc-yamada",
        allowScopedDispatch: true,
        approvalToken: config.token,
        targetFetcher: mockFetcher,
        clientOverride: mockTwitterClient,
        now,
      },
      prisma
    );

    assert.equal(runResult.executed, true);
    assert.equal(runResult.outcome, "SUCCESS");
    assert.equal(runResult.tweetId, "published_quote_tweet_777");
    assert.equal(runResult.writeApiCalls, 1);
    assert.equal(runResult.readApiCalls, 1);

    // DBレコードの検証
    const completedJob = await prisma.postJob.findUnique({ where: { id: lifecycleJobId } });
    assert.equal(completedJob?.status, JobStatus.COMPLETED);
    assert.equal(completedJob?.publishedTweetId, "published_quote_tweet_777");
    assert.equal(completedJob?.attemptCount, 1);

    // Payload が凍結され、resolveAtRuntime が false になっていること
    const frozenPayload = completedJob?.payload as any;
    assert.equal(frozenPayload.targetTweetId, targetTweetId);
    assert.equal(frozenPayload.content, commentText);
    assert.equal(frozenPayload.resolveAtRuntime, false);

    // PostLog に整合したレコードが作成されていること
    const log = await prisma.postLog.findFirst({
      where: { xAccountId: "acc-yamada", newPostId: "published_quote_tweet_777" },
    });
    assert.ok(log);
    assert.equal(log?.status, "SUCCESS");
    assert.equal(log?.originalPostId, targetTweetId);
    assert.equal(log?.postType, JobType.QUOTE_POST);
  });

  // Test 6: 確定済みデータの不変性（再実行時に再Read・再抽選が一切行われないこと）
  await t.test("Test 6 [実PostgreSQL]: 確定済みTweet ID・本文の不変性（Read済みJobの無断再取得・再抽選の完全防止）", async () => {
    const immutableJobId = "job-immutable-frozen-test";
    const commentText = "恒久確定コメント";
    const targetTweetId = "1849100000000000006";

    // 既に Read 済みで凍結されている Job を作成 (resolveAtRuntime = false)
    await prisma.postJob.create({
      data: {
        id: immutableJobId,
        xAccountId: "acc-yamada",
        jobType: JobType.QUOTE_POST,
        status: JobStatus.PENDING,
        scheduledAt: new Date(),
        idempotencyKey: "idem-immutable-1",
        payload: {
          content: commentText,
          targetTweetId,
          targetHandle: "@tech_influencer",
          resolveAtRuntime: false, // 既に凍結済み！
        },
        attemptCount: 0,
        maxAttempts: 1,
      },
    });

    let fetcherCalls = 0;
    const trackingFetcher: TwitterTargetFetcherAdapter = {
      async fetchTargetTweets() {
        fetcherCalls++;
        throw new Error("Fetcher should NEVER be called for already resolved job!");
      },
    };

    const config = createScopedQuoteApprovalConfig({
      accountId: "acc-yamada",
      targetTweetId,
      jobId: immutableJobId,
      text: commentText,
      durationMinutes: 15,
    });
    process.env.X_SCOPED_QUOTE_APPROVAL_TOKEN = config.token;
    process.env.X_SCOPED_QUOTE_APPROVED_EXPIRES_AT = config.expiresAtIso;
    process.env.X_SCOPED_QUOTE_APPROVED_CREATED_AT = config.createdAtIso;
    process.env.X_SCOPED_QUOTE_APPROVED_ACCOUNT_ID = "acc-yamada";
    process.env.X_SCOPED_QUOTE_APPROVED_TARGET_TWEET_ID = targetTweetId;
    process.env.X_SCOPED_QUOTE_APPROVED_JOB_ID = immutableJobId;
    process.env.X_SCOPED_QUOTE_APPROVED_TEXT_HASH = computeQuoteTextHash(commentText);

    const mockTwitterClient = {
      readWrite: {
        v2: {
          tweet: async (text: string, opts: any) => ({
            data: { id: "published_quote_tweet_888", text },
          }),
        },
      },
    };

    const result = await executeScopedSingleQuoteJob(
      {
        jobId: immutableJobId,
        xAccountId: "acc-yamada",
        allowScopedDispatch: true,
        approvalToken: config.token,
        targetFetcher: trackingFetcher,
        clientOverride: mockTwitterClient,
      },
      prisma
    );

    assert.equal(result.executed, true);
    assert.equal(result.readApiCalls, 0, "Must make 0 Read API calls for already resolved job");
    assert.equal(fetcherCalls, 0, "Target fetcher must NOT be invoked");
    assert.equal(result.targetTweetId, targetTweetId, "Target tweet ID must remain unchanged");
  });

  // Test 7: FAILED・UNKNOWN 発生時の自動再実行禁止 (attemptCount: 1/1)
  await t.test("Test 7 [実PostgreSQL]: FAILED / UNKNOWN 時の自動再送禁止 (maxAttempts=1 / attemptCount=1)", async () => {
    const failingJobId = "job-fail-no-retry";
    const commentText = "失敗時リトライ禁止テスト";
    const targetTweetId = "1849100000000000007";

    await prisma.postJob.create({
      data: {
        id: failingJobId,
        xAccountId: "acc-yamada",
        jobType: JobType.QUOTE_POST,
        status: JobStatus.PENDING,
        scheduledAt: new Date(),
        idempotencyKey: "idem-fail-no-retry",
        payload: {
          content: commentText,
          targetTweetId,
          targetHandle: "@tech_influencer",
          resolveAtRuntime: false,
        },
        attemptCount: 0,
        maxAttempts: 1,
      },
    });

    const config = createScopedQuoteApprovalConfig({
      accountId: "acc-yamada",
      targetTweetId,
      jobId: failingJobId,
      text: commentText,
      durationMinutes: 15,
    });
    process.env.X_SCOPED_QUOTE_APPROVAL_TOKEN = config.token;
    process.env.X_SCOPED_QUOTE_APPROVED_EXPIRES_AT = config.expiresAtIso;
    process.env.X_SCOPED_QUOTE_APPROVED_CREATED_AT = config.createdAtIso;
    process.env.X_SCOPED_QUOTE_APPROVED_ACCOUNT_ID = "acc-yamada";
    process.env.X_SCOPED_QUOTE_APPROVED_TARGET_TWEET_ID = targetTweetId;
    process.env.X_SCOPED_QUOTE_APPROVED_JOB_ID = failingJobId;
    process.env.X_SCOPED_QUOTE_APPROVED_TEXT_HASH = computeQuoteTextHash(commentText);

    // X API が 403 WRITE_PERMISSION_DENIED を返却
    const mockFailingClient = {
      readWrite: {
        v2: {
          tweet: async () => {
            const err: any = new Error("403 Forbidden");
            err.code = 403;
            throw err;
          },
        },
      },
    };

    const failResult = await executeScopedSingleQuoteJob(
      {
        jobId: failingJobId,
        xAccountId: "acc-yamada",
        allowScopedDispatch: true,
        approvalToken: config.token,
        clientOverride: mockFailingClient,
      },
      prisma
    );

    assert.equal(failResult.executed, false);
    assert.equal(failResult.outcome, "FAILED");
    assert.equal(failResult.errorCode, "WRITE_PERMISSION_DENIED");
    assert.equal(failResult.writeApiCalls, 1);

    // DB の確認: FAILED かつ attemptCount=1
    const failedJob = await prisma.postJob.findUnique({ where: { id: failingJobId } });
    assert.equal(failedJob?.status, JobStatus.FAILED);
    assert.equal(failedJob?.attemptCount, 1);
    assert.equal(failedJob?.maxAttempts, 1);

    // 再度 claimScopedSingleQuoteJob を試行しても絶対に Claim できないこと
    const secondClaim = await claimScopedSingleQuoteJob(
      { jobId: failingJobId, xAccountId: "acc-yamada", workerId: "worker-retry-attempt" },
      prisma
    );
    assert.equal(secondClaim, null, "Failed job with attemptCount >= maxAttempts must NEVER be claimed again");
  });

  // Test 8: CommentStock のアカウント隔離と空ストック時の安全停止
  await t.test("Test 8 [実PostgreSQL]: CommentStockの自アカウント限定抽出と空ストック時の安全停止", async () => {
    // acc-yamada には cs-1 が存在。acc-tenant-b には CommentStock が存在しない。
    const resultTenantB = await enqueueQuotePost(
      {
        xAccountId: "acc-tenant-b",
        scheduledAt: new Date(),
        resolveAtRuntime: true,
      },
      prisma
    );
    assert.equal(resultTenantB.success, false);
    assert.equal(resultTenantB.skippedReason, "NO_ACTIVE_COMMENT_STOCK_AVAILABLE", "Must safely skip when CommentStock is empty for this account");

    // acc-yamada でコメント未指定時は cs-1 が自動抽出されること
    const resultYamada = await enqueueQuotePost(
      {
        xAccountId: "acc-yamada",
        scheduledAt: new Date(),
        resolveAtRuntime: true,
      },
      prisma
    );
    assert.equal(resultYamada.success, true);
    assert.ok(resultYamada.job);
    const parsedPayload = typeof resultYamada.job.payload === "string" ? JSON.parse(resultYamada.job.payload) : resultYamada.job.payload;
    assert.equal(parsedPayload.content, "素晴らしい知見ですね！ #001");
  });

  // Teardown
  await t.test("Teardown: テストDB接続終了", async () => {
    process.env.X_SCOPED_QUOTE_DISPATCH_ENABLED = "false";
    delete process.env.X_SCOPED_QUOTE_APPROVAL_TOKEN;
    delete process.env.X_SCOPED_QUOTE_APPROVED_EXPIRES_AT;
    delete process.env.X_SCOPED_QUOTE_APPROVED_CREATED_AT;
    delete process.env.X_SCOPED_QUOTE_APPROVED_ACCOUNT_ID;
    delete process.env.X_SCOPED_QUOTE_APPROVED_TARGET_TWEET_ID;
    delete process.env.X_SCOPED_QUOTE_APPROVED_JOB_ID;
    delete process.env.X_SCOPED_QUOTE_APPROVED_TEXT_HASH;

    await prisma.$disconnect();
    await client.end();
  });
});
