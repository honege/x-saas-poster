import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { PrismaClient, JobStatus, JobType } from "@prisma/client";
import {
  postScopedStockTweet,
  postTestTweet,
  postNormalTweet,
  postQuoteTweet,
} from "../src/lib/twitter";
import {
  createScopedStockApprovalConfig,
  computeStockTextHash,
  DEFAULT_PHASE6_APPROVED_ACCOUNT_ID,
  DEFAULT_PHASE6_EXPECTED_TEXT,
  DEFAULT_PHASE6_SLOT_SCOPE,
} from "../src/lib/scopedStockApproval";
import {
  executeScopedSingleNormalJob,
  enqueueScopedSingleStockJob,
} from "../src/lib/queue/scopedStockTestExecutor";
import { handleScopedStockCron } from "../src/app/api/cron/scoped-stock-worker/route";
import { encryptSecret } from "../src/lib/crypto";

const PG_URL = "postgresql://postgres:password@localhost:5434/test_xdriver";
const CRON_SECRET = "test-phase6-13-cron-secret";

test("=== PHASE 6-13: Dedicated Dispatch Integration & Pathway Isolation Verification ===", async (t) => {
  const originalEnv = { ...process.env };

  const prisma = new PrismaClient({
    datasources: { db: { url: PG_URL } },
  });

  t.beforeEach(async () => {
    process.env = { ...originalEnv };
    process.env.BYOK_ENCRYPTION_KEY =
      process.env.BYOK_ENCRYPTION_KEY ||
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    process.env.CRON_SECRET = CRON_SECRET;
    process.env.X_API_DISPATCH_ENABLED = "false";
    process.env.LINE_DISPATCH_ENABLED = "false";
    process.env.X_TEST_POST_ENABLED = "false";
    process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "false";
  });

  t.afterEach(async () => {
    process.env = { ...originalEnv };
  });

  t.after(async () => {
    await prisma.$disconnect();
  });

  // Mock Twitter API Client for testing without real network
  const createMockTwitterClient = (writeTracker: { calls: number; lastText?: string }) => ({
    readWrite: {
      v2: {
        tweet: async (text: string) => {
          writeTracker.calls++;
          writeTracker.lastText = text;
          return { data: { id: "mock_tweet_" + Date.now(), text } };
        },
      },
    },
  });

  await t.test("1. 【Phase 6-12 再現確認】手動テスト経路 (postTestTweet) は専用ゲートONでも DISPATCH_BLOCKED で完全遮断されること", async () => {
    process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "true";
    process.env.X_API_DISPATCH_ENABLED = "false";
    process.env.X_TEST_POST_ENABLED = "false";

    const result = await postTestTweet({
      apiKey: "test_key",
      apiSecret: "test_secret",
      accessToken: "test_token",
      accessSecret: "test_token_secret",
      text: DEFAULT_PHASE6_EXPECTED_TEXT,
    });

    assert.equal(result.success, false);
    assert.equal(result.outcomeStatus, "FAILED");
    assert.equal(result.errorCode, "DISPATCH_BLOCKED");
  });

  await t.test("2. 【通常経路遮断確認】通常投稿 (postNormalTweet) および引用 (postQuoteTweet) は専用ゲートONでも完全遮断されること", async () => {
    process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "true";
    process.env.X_API_DISPATCH_ENABLED = "false";
    process.env.X_TEST_POST_ENABLED = "false";

    await assert.rejects(
      async () => {
        await postNormalTweet("k", "s", "t", "ts", "normal post");
      },
      /postNormalTweet blocked: X_API_DISPATCH_ENABLED is false/
    );

    await assert.rejects(
      async () => {
        await postQuoteTweet("k", "s", "t", "ts", "123", "quote post");
      },
      /postQuoteTweet blocked: X_API_DISPATCH_ENABLED is false/
    );
  });

  await t.test("3. 【専用ゲートOFF時】postScopedStockTweet は X_SCOPED_STOCK_DISPATCH_ENABLED=false なら DISPATCH_BLOCKED で完全遮断されること", async () => {
    process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "false";

    const tracker = { calls: 0 };
    const mockClient = createMockTwitterClient(tracker);

    const result = await postScopedStockTweet(
      {
        apiKey: "k",
        apiSecret: "s",
        accessToken: "t",
        accessSecret: "ts",
        text: DEFAULT_PHASE6_EXPECTED_TEXT,
      },
      {
        xAccountId: DEFAULT_PHASE6_APPROVED_ACCOUNT_ID,
        stockId: "stock-1",
        jobId: "job-1",
      }
    );

    assert.equal(result.success, false);
    assert.equal(result.errorCode, "DISPATCH_BLOCKED");
    assert.equal(tracker.calls, 0);
  });

  await t.test("4. 【コンテキスト欠落時】コンテキストが不足している場合は INVALID_DISPATCH_CONTEXT で完全遮断されること", async () => {
    process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "true";

    const tracker = { calls: 0 };

    const result = await postScopedStockTweet(
      {
        apiKey: "k",
        apiSecret: "s",
        accessToken: "t",
        accessSecret: "ts",
        text: DEFAULT_PHASE6_EXPECTED_TEXT,
      },
      undefined // No context provided
    );

    assert.equal(result.success, false);
    assert.equal(result.errorCode, "INVALID_DISPATCH_CONTEXT");
    assert.equal(tracker.calls, 0);
  });

  await t.test("5. 【送信直前二重バリデーション】承認不一致（アカウント不一致・改ざん本文・期限切れ）は送信直前ガードで安全遮断されること", async () => {
    const now = new Date("2026-10-26T13:30:00.000Z");
    const config = createScopedStockApprovalConfig({
      now,
      durationMinutes: 15,
      accountId: DEFAULT_PHASE6_APPROVED_ACCOUNT_ID,
      stockId: "stock-abc",
      jobId: "job-123",
      text: DEFAULT_PHASE6_EXPECTED_TEXT,
      slotScope: "phase6_test_slot_validation",
    });

    process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "true";
    process.env.X_SCOPED_STOCK_APPROVAL_TOKEN = config.token;
    process.env.X_SCOPED_STOCK_APPROVED_CREATED_AT = config.createdAtIso;
    process.env.X_SCOPED_STOCK_APPROVED_EXPIRES_AT = config.expiresAtIso;
    process.env.X_SCOPED_STOCK_APPROVED_ACCOUNT_ID = config.accountId;
    process.env.X_SCOPED_STOCK_APPROVED_STOCK_ID = config.stockId;
    process.env.X_SCOPED_STOCK_APPROVED_JOB_ID = config.jobId;
    process.env.X_SCOPED_STOCK_APPROVED_TEXT_HASH = config.textHash;
    process.env.X_SCOPED_STOCK_SLOT_SCOPE = config.slotScope;

    const tracker = { calls: 0 };

    // 5-a. アカウントID不一致
    const mismatchAccountResult = await postScopedStockTweet(
      {
        apiKey: "k",
        apiSecret: "s",
        accessToken: "t",
        accessSecret: "ts",
        text: DEFAULT_PHASE6_EXPECTED_TEXT,
      },
      {
        xAccountId: "different-account-id",
        stockId: config.stockId,
        jobId: config.jobId,
        approvalToken: config.token,
        now,
      }
    );
    assert.equal(mismatchAccountResult.success, false);
    assert.equal(mismatchAccountResult.errorCode, "ACCOUNT_ID_MISMATCH");
    assert.equal(tracker.calls, 0);

    // 5-b. 本文改ざん
    const tamperedTextResult = await postScopedStockTweet(
      {
        apiKey: "k",
        apiSecret: "s",
        accessToken: "t",
        accessSecret: "ts",
        text: "改ざんされた本文",
      },
      {
        xAccountId: config.accountId,
        stockId: config.stockId,
        jobId: config.jobId,
        approvalToken: config.token,
        now,
      }
    );
    assert.equal(tamperedTextResult.success, false);
    assert.equal(tamperedTextResult.errorCode, "CONTENT_HASH_MISMATCH");
    assert.equal(tracker.calls, 0);

    // 5-c. 有効期限切れ (15分経過後)
    const expiredNow = new Date(now.getTime() + 16 * 60 * 1000);
    const expiredResult = await postScopedStockTweet(
      {
        apiKey: "k",
        apiSecret: "s",
        accessToken: "t",
        accessSecret: "ts",
        text: DEFAULT_PHASE6_EXPECTED_TEXT,
      },
      {
        xAccountId: config.accountId,
        stockId: config.stockId,
        jobId: config.jobId,
        approvalToken: config.token,
        now: expiredNow,
      }
    );
    assert.equal(expiredResult.success, false);
    assert.equal(expiredResult.errorCode, "APPROVAL_EXPIRED");
    assert.equal(tracker.calls, 0);
  });

  await t.test("6. 【E2E結合テスト】専用Cron → scopedStockTestExecutor → twitter.ts → X API送信直前までの完全フロー疎通検証", async () => {
    const testSlot = "phase6_e2e_integration_slot_" + Date.now();
    const testJobId = "job_e2e_" + Date.now();
    const testStockId = "stock_e2e_" + Date.now();
    const now = new Date("2026-10-26T13:30:00.000Z");

    const config = createScopedStockApprovalConfig({
      now,
      durationMinutes: 15,
      accountId: DEFAULT_PHASE6_APPROVED_ACCOUNT_ID,
      stockId: testStockId,
      jobId: testJobId,
      text: DEFAULT_PHASE6_EXPECTED_TEXT,
      slotScope: testSlot,
    });

    process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "true";
    process.env.X_API_DISPATCH_ENABLED = "false";
    process.env.X_TEST_POST_ENABLED = "false";
    process.env.X_SCOPED_STOCK_APPROVAL_TOKEN = config.token;
    process.env.X_SCOPED_STOCK_APPROVED_CREATED_AT = config.createdAtIso;
    process.env.X_SCOPED_STOCK_APPROVED_EXPIRES_AT = config.expiresAtIso;
    process.env.X_SCOPED_STOCK_APPROVED_ACCOUNT_ID = config.accountId;
    process.env.X_SCOPED_STOCK_APPROVED_STOCK_ID = config.stockId;
    process.env.X_SCOPED_STOCK_APPROVED_JOB_ID = config.jobId;
    process.env.X_SCOPED_STOCK_APPROVED_TEXT_HASH = config.textHash;
    process.env.X_SCOPED_STOCK_SLOT_SCOPE = config.slotScope;

    // Setup DB records in local postgres
    const user = await prisma.user.upsert({
      where: { email: "phase6-13-test@example.com" },
      update: {},
      create: {
        email: "phase6-13-test@example.com",
        name: "Phase 6-13 Master",
      },
    });

    await prisma.xAccount.upsert({
      where: { id: DEFAULT_PHASE6_APPROVED_ACCOUNT_ID },
      update: {},
      create: {
        id: DEFAULT_PHASE6_APPROVED_ACCOUNT_ID,
        userId: user.id,
        handle: "yamadam0001",
        apiKey: encryptSecret("mock_api_key"),
        apiSecret: encryptSecret("mock_api_secret"),
        accessToken: encryptSecret("mock_access_token"),
        accessSecret: encryptSecret("mock_access_secret"),
        isActive: true,
      },
    });

    await prisma.normalPostStock.create({
      data: {
        id: testStockId,
        xAccountId: DEFAULT_PHASE6_APPROVED_ACCOUNT_ID,
        content: DEFAULT_PHASE6_EXPECTED_TEXT,
        isPosted: false,
      },
    });

    await prisma.postJob.create({
      data: {
        id: testJobId,
        xAccountId: DEFAULT_PHASE6_APPROVED_ACCOUNT_ID,
        sourceStockId: testStockId,
        jobType: JobType.NORMAL_POST,
        status: JobStatus.PENDING,
        scheduledAt: now,
        attemptCount: 0,
        maxAttempts: 1,
        idempotencyKey: `scoped_e2e:${testJobId}`,
        payload: {
          content: DEFAULT_PHASE6_EXPECTED_TEXT,
          sourceStockId: testStockId,
          xAccountId: DEFAULT_PHASE6_APPROVED_ACCOUNT_ID,
          jobType: "NORMAL_POST",
        },
      },
    });

    // Execute through scopedStockTestExecutor with mock Twitter client
    const tracker = { calls: 0, lastText: "" };
    const mockTwitterClient = createMockTwitterClient(tracker);

    // Custom adapter calling our new postScopedStockTweet with mock client
    const testAdapter = {
      postTweet: async (params: any, context?: any) => {
        const res = await postScopedStockTweet(
          {
            apiKey: params.apiKey,
            apiSecret: params.apiSecret,
            accessToken: params.accessToken,
            accessSecret: params.accessSecret,
            text: params.text,
          },
          context,
          mockTwitterClient // overrides TwitterApi creation
        );
        return {
          success: res.success,
          tweetId: res.tweetId,
          error: res.success ? undefined : { code: res.errorCode, message: res.errorMessage },
        };
      },
    };

    const execResult = await executeScopedSingleNormalJob(
      {
        jobId: testJobId,
        xAccountId: DEFAULT_PHASE6_APPROVED_ACCOUNT_ID,
        sourceStockId: testStockId,
        expectedText: DEFAULT_PHASE6_EXPECTED_TEXT,
        allowScopedDispatch: true,
        approvalToken: config.token,
        now,
        posterAdapter: testAdapter,
      },
      prisma
    );

    // Verify Execution Result
    assert.equal(execResult.executed, true, "Job must be executed");
    assert.equal(execResult.outcome, "SUCCESS", "Execution outcome must be SUCCESS");
    assert.equal(execResult.writeApiCalls, 1, "Write API calls must be strictly 1");
    assert.equal(execResult.readApiCalls, 0, "Read API calls must be strictly 0");
    assert.equal(tracker.calls, 1, "Mock Twitter Client must have received exactly 1 write call");
    assert.equal(tracker.lastText, DEFAULT_PHASE6_EXPECTED_TEXT);

    // Verify DB State
    const updatedJob = await prisma.postJob.findUnique({ where: { id: testJobId } });
    assert.equal(updatedJob?.status, JobStatus.COMPLETED);
    assert.equal(updatedJob?.attemptCount, 1);
    assert.ok(updatedJob?.publishedTweetId?.startsWith("mock_tweet_"));

    const updatedStock = await prisma.normalPostStock.findUnique({ where: { id: testStockId } });
    assert.equal(updatedStock?.isPosted, true);

    const createdLog = await prisma.postLog.findFirst({
      where: {
        xAccountId: DEFAULT_PHASE6_APPROVED_ACCOUNT_ID,
        replyContent: { contains: `job:${testJobId}` },
      },
    });
    assert.ok(createdLog);
    assert.equal(createdLog?.status, "SUCCESS");
  });

  await t.test("7. 【UNKNOWN 障害時】ネットワーク例外時は UNKNOWN_HALTED で停止し、自動再送は行われないこと", async () => {
    const testSlot = "phase6_unknown_test_slot_" + Date.now();
    const testJobId = "job_unknown_" + Date.now();
    const testStockId = "stock_unknown_" + Date.now();
    const now = new Date("2026-10-26T13:30:00.000Z");

    const config = createScopedStockApprovalConfig({
      now,
      durationMinutes: 15,
      accountId: DEFAULT_PHASE6_APPROVED_ACCOUNT_ID,
      stockId: testStockId,
      jobId: testJobId,
      text: DEFAULT_PHASE6_EXPECTED_TEXT,
      slotScope: testSlot,
    });

    process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "true";
    process.env.X_SCOPED_STOCK_APPROVAL_TOKEN = config.token;
    process.env.X_SCOPED_STOCK_APPROVED_CREATED_AT = config.createdAtIso;
    process.env.X_SCOPED_STOCK_APPROVED_EXPIRES_AT = config.expiresAtIso;
    process.env.X_SCOPED_STOCK_APPROVED_ACCOUNT_ID = config.accountId;
    process.env.X_SCOPED_STOCK_APPROVED_STOCK_ID = config.stockId;
    process.env.X_SCOPED_STOCK_APPROVED_JOB_ID = config.jobId;
    process.env.X_SCOPED_STOCK_APPROVED_TEXT_HASH = config.textHash;
    process.env.X_SCOPED_STOCK_SLOT_SCOPE = config.slotScope;

    await prisma.normalPostStock.create({
      data: {
        id: testStockId,
        xAccountId: DEFAULT_PHASE6_APPROVED_ACCOUNT_ID,
        content: DEFAULT_PHASE6_EXPECTED_TEXT,
        isPosted: false,
      },
    });

    await prisma.postJob.create({
      data: {
        id: testJobId,
        xAccountId: DEFAULT_PHASE6_APPROVED_ACCOUNT_ID,
        sourceStockId: testStockId,
        jobType: JobType.NORMAL_POST,
        status: JobStatus.PENDING,
        scheduledAt: now,
        attemptCount: 0,
        maxAttempts: 1,
        idempotencyKey: `scoped_unknown:${testJobId}`,
        payload: {
          content: DEFAULT_PHASE6_EXPECTED_TEXT,
          sourceStockId: testStockId,
          xAccountId: DEFAULT_PHASE6_APPROVED_ACCOUNT_ID,
          jobType: "NORMAL_POST",
        },
      },
    });

    // Mock Twitter Client simulating a network timeout
    const timeoutClient = {
      readWrite: {
        v2: {
          tweet: async () => {
            const err = new Error("ETIMEDOUT: Connection to api.twitter.com timed out");
            (err as any).code = "ETIMEDOUT";
            throw err;
          },
        },
      },
    };

    const timeoutAdapter = {
      postTweet: async (params: any, context?: any) => {
        const res = await postScopedStockTweet(
          {
            apiKey: params.apiKey,
            apiSecret: params.apiSecret,
            accessToken: params.accessToken,
            accessSecret: params.accessSecret,
            text: params.text,
          },
          context,
          timeoutClient
        );
        return {
          success: res.success,
          tweetId: res.tweetId,
          error: res.success
            ? undefined
            : { code: res.outcomeStatus === "UNKNOWN" ? "NETWORK_ERROR" : res.errorCode, message: res.errorMessage },
        };
      },
    };

    const execResult = await executeScopedSingleNormalJob(
      {
        jobId: testJobId,
        xAccountId: DEFAULT_PHASE6_APPROVED_ACCOUNT_ID,
        sourceStockId: testStockId,
        expectedText: DEFAULT_PHASE6_EXPECTED_TEXT,
        allowScopedDispatch: true,
        approvalToken: config.token,
        now,
        posterAdapter: timeoutAdapter,
      },
      prisma
    );

    assert.equal(execResult.outcome, "UNKNOWN_HALTED");
    assert.equal(execResult.jobStatus, JobStatus.FAILED);
    assert.equal(execResult.writeApiCalls, 1);

    // Verify Job is marked FAILED, attemptCount=1, maxAttempts=1, and no retries scheduled
    const failedJob = await prisma.postJob.findUnique({ where: { id: testJobId } });
    assert.equal(failedJob?.status, JobStatus.FAILED);
    assert.equal(failedJob?.attemptCount, 1);
    assert.equal(failedJob?.nextRetryAt, null);
  });

  await t.test("8. 【Phase 6-14 結合検証】新Job (7145da04...) と新スロット (retest) での完全疎通および旧FAILED Job完全保全の検証", async () => {
    const RE_TEST_JOB_ID = "7145da04-1b86-40c0-ad37-2c4ffc8640ab";
    const OLD_FAILED_JOB_ID = "370035fc-693a-44a7-93be-fa72b9b9a9b7";
    const TEST_STOCK_ID = "343b9b88-48ee-4413-ac56-d8ec9fa15d7a";
    const RETEST_SLOT_SCOPE = "phase6_single_stock_test_20261026_retest";
    const OLD_SLOT_SCOPE = "phase6_single_stock_test_20261022";
    const now = new Date("2026-10-26T19:00:00.000Z");

    // 1. Setup Stock
    await prisma.normalPostStock.upsert({
      where: { id: TEST_STOCK_ID },
      update: { isPosted: false },
      create: {
        id: TEST_STOCK_ID,
        xAccountId: DEFAULT_PHASE6_APPROVED_ACCOUNT_ID,
        content: DEFAULT_PHASE6_EXPECTED_TEXT,
        isPosted: false,
      },
    });

    // 2. Setup Old FAILED Job
    await prisma.postJob.upsert({
      where: { id: OLD_FAILED_JOB_ID },
      update: { status: JobStatus.FAILED, attemptCount: 1, maxAttempts: 1 },
      create: {
        id: OLD_FAILED_JOB_ID,
        xAccountId: DEFAULT_PHASE6_APPROVED_ACCOUNT_ID,
        sourceStockId: TEST_STOCK_ID,
        jobType: JobType.NORMAL_POST,
        status: JobStatus.FAILED,
        scheduledAt: new Date("2026-10-26T04:30:00.000Z"),
        attemptCount: 1,
        maxAttempts: 1,
        idempotencyKey: `scoped_stock_single:${DEFAULT_PHASE6_APPROVED_ACCOUNT_ID}:${TEST_STOCK_ID}`,
        payload: {
          content: DEFAULT_PHASE6_EXPECTED_TEXT,
          sourceStockId: TEST_STOCK_ID,
          xAccountId: DEFAULT_PHASE6_APPROVED_ACCOUNT_ID,
          jobType: "NORMAL_POST",
        },
      },
    });

    // 3. Setup Old FAILED PostLog
    const oldLogId = "old_failed_log_" + Date.now();
    await prisma.postLog.create({
      data: {
        id: oldLogId,
        xAccountId: DEFAULT_PHASE6_APPROVED_ACCOUNT_ID,
        postType: "NORMAL_POST",
        status: "FAILED",
        replyContent: `slot:${OLD_SLOT_SCOPE}:approval:dummy:job:${OLD_FAILED_JOB_ID}:stock:${TEST_STOCK_ID}`,
      },
    });

    // 4. Setup New Retest Job (PENDING, attemptCount: 0)
    await prisma.postJob.upsert({
      where: { id: RE_TEST_JOB_ID },
      update: { status: JobStatus.PENDING, attemptCount: 0, maxAttempts: 1 },
      create: {
        id: RE_TEST_JOB_ID,
        xAccountId: DEFAULT_PHASE6_APPROVED_ACCOUNT_ID,
        sourceStockId: TEST_STOCK_ID,
        jobType: JobType.NORMAL_POST,
        status: JobStatus.PENDING,
        scheduledAt: now,
        attemptCount: 0,
        maxAttempts: 1,
        idempotencyKey: `scoped_stock_single:${DEFAULT_PHASE6_APPROVED_ACCOUNT_ID}:${TEST_STOCK_ID}:retest_20261026`,
        payload: {
          content: DEFAULT_PHASE6_EXPECTED_TEXT,
          sourceStockId: TEST_STOCK_ID,
          xAccountId: DEFAULT_PHASE6_APPROVED_ACCOUNT_ID,
          jobType: "NORMAL_POST",
        },
      },
    });

    // 5. Setup Retest Approval Config & Environment
    const config = createScopedStockApprovalConfig({
      now,
      durationMinutes: 15,
      accountId: DEFAULT_PHASE6_APPROVED_ACCOUNT_ID,
      stockId: TEST_STOCK_ID,
      jobId: RE_TEST_JOB_ID,
      text: DEFAULT_PHASE6_EXPECTED_TEXT,
      slotScope: RETEST_SLOT_SCOPE,
    });

    process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "true";
    process.env.X_SCOPED_STOCK_APPROVAL_TOKEN = config.token;
    process.env.X_SCOPED_STOCK_APPROVED_CREATED_AT = config.createdAtIso;
    process.env.X_SCOPED_STOCK_APPROVED_EXPIRES_AT = config.expiresAtIso;
    process.env.X_SCOPED_STOCK_APPROVED_ACCOUNT_ID = config.accountId;
    process.env.X_SCOPED_STOCK_APPROVED_STOCK_ID = config.stockId;
    process.env.X_SCOPED_STOCK_APPROVED_JOB_ID = config.jobId;
    process.env.X_SCOPED_STOCK_APPROVED_TEXT_HASH = config.textHash;
    process.env.X_SCOPED_STOCK_SLOT_SCOPE = config.slotScope;

    const tracker = { calls: 0, lastText: "" };
    const mockTwitterClient = createMockTwitterClient(tracker);

    const testAdapter = {
      postTweet: async (params: any, context?: any) => {
        const res = await postScopedStockTweet(
          {
            apiKey: params.apiKey,
            apiSecret: params.apiSecret,
            accessToken: params.accessToken,
            accessSecret: params.accessSecret,
            text: params.text,
          },
          context,
          mockTwitterClient
        );
        return {
          success: res.success,
          tweetId: res.tweetId,
          error: res.success ? undefined : { code: res.errorCode, message: res.errorMessage },
        };
      },
    };

    // Execute via executeScopedSingleNormalJob
    const execResult = await executeScopedSingleNormalJob(
      {
        jobId: RE_TEST_JOB_ID,
        xAccountId: DEFAULT_PHASE6_APPROVED_ACCOUNT_ID,
        sourceStockId: TEST_STOCK_ID,
        expectedText: DEFAULT_PHASE6_EXPECTED_TEXT,
        allowScopedDispatch: true,
        approvalToken: config.token,
        now,
        posterAdapter: testAdapter,
      },
      prisma
    );

    // Verify Execution Result
    assert.equal(execResult.executed, true);
    assert.equal(execResult.outcome, "SUCCESS");
    assert.equal(execResult.writeApiCalls, 1);
    assert.equal(execResult.readApiCalls, 0);
    assert.equal(tracker.calls, 1);
    assert.equal(tracker.lastText, DEFAULT_PHASE6_EXPECTED_TEXT);

    // Verify New Job is COMPLETED
    const newJobAfter = await prisma.postJob.findUnique({ where: { id: RE_TEST_JOB_ID } });
    assert.equal(newJobAfter?.status, JobStatus.COMPLETED);
    assert.equal(newJobAfter?.attemptCount, 1);
    assert.ok(newJobAfter?.publishedTweetId?.startsWith("mock_tweet_"));

    // Verify Old FAILED Job is COMPLETELY UNTOUCHED
    const oldJobAfter = await prisma.postJob.findUnique({ where: { id: OLD_FAILED_JOB_ID } });
    assert.equal(oldJobAfter?.status, JobStatus.FAILED);
    assert.equal(oldJobAfter?.attemptCount, 1);
    assert.equal(oldJobAfter?.maxAttempts, 1);

    // Verify Old PostLog is COMPLETELY UNTOUCHED
    const oldLogAfter = await prisma.postLog.findUnique({ where: { id: oldLogId } });
    assert.ok(oldLogAfter);
    assert.equal(oldLogAfter?.status, "FAILED");

    // Verify Stock isPosted is now true
    const stockAfter = await prisma.normalPostStock.findUnique({ where: { id: TEST_STOCK_ID } });
    assert.equal(stockAfter?.isPosted, true);

    // Verify New PostLog is created with SUCCESS and new slotScope
    const newLog = await prisma.postLog.findFirst({
      where: {
        xAccountId: DEFAULT_PHASE6_APPROVED_ACCOUNT_ID,
        replyContent: { contains: `job:${RE_TEST_JOB_ID}` },
      },
    });
    assert.ok(newLog);
    assert.equal(newLog?.status, "SUCCESS");
    assert.ok(newLog?.replyContent?.includes(`slot:${RETEST_SLOT_SCOPE}`));
  });
});
