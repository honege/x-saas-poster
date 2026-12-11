import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { PrismaClient, JobStatus, JobType } from "@prisma/client";
import { importNormalPostStocks } from "../src/lib/stockImportService";
import {
  enqueueScopedSingleStockJob,
  executeScopedSingleNormalJob,
} from "../src/lib/queue/scopedStockTestExecutor";
import { encryptSecret } from "../src/lib/crypto";
import { computeStockTextHash } from "../src/lib/scopedStockApproval";
import {
  handleScopedStockCron,
  PHASE6_APPROVED_ACCOUNT_ID,
  PHASE6_APPROVED_STOCK_ID,
  PHASE6_APPROVED_JOB_ID,
  PHASE6_EXPECTED_TEXT,
} from "../src/app/api/cron/scoped-stock-worker/route";

const PG_URL = "postgresql://postgres:password@localhost:5434/test_xdriver";
const YAMADA_ACCOUNT_ID = PHASE6_APPROVED_ACCOUNT_ID;
const IROIRO_ACCOUNT_ID = "8bdb8ad0-8eed-44ba-b8c9-042615e5608c";
const CRON_SECRET = "test-cron-secret-2026";

test("=== PHASE 6-4: Dedicated Scoped Cron Worker Local PostgreSQL Verification ===", async (t) => {
  process.env.BYOK_ENCRYPTION_KEY =
    process.env.BYOK_ENCRYPTION_KEY ||
    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  process.env.CRON_SECRET = CRON_SECRET;
  process.env.X_API_DISPATCH_ENABLED = "false";
  process.env.LINE_DISPATCH_ENABLED = "false";
  process.env.X_TEST_POST_ENABLED = "false";
  process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "false";

  const prisma = new PrismaClient({
    datasources: { db: { url: PG_URL } },
  });

  const resetTestData = async () => {
    await prisma.postLog.deleteMany({
      where: { xAccountId: { in: [YAMADA_ACCOUNT_ID, IROIRO_ACCOUNT_ID] } },
    });
    await prisma.postJob.deleteMany({
      where: { xAccountId: { in: [YAMADA_ACCOUNT_ID, IROIRO_ACCOUNT_ID] } },
    });
    await prisma.normalPostStock.deleteMany({
      where: { xAccountId: { in: [YAMADA_ACCOUNT_ID, IROIRO_ACCOUNT_ID] } },
    });

    const user = await prisma.user.upsert({
      where: { email: "phase6-master@example.com" },
      update: {},
      create: {
        email: "phase6-master@example.com",
        name: "Phase 6 Master",
        subscriptionTier: "MASTER",
      },
    });

    await prisma.xAccount.upsert({
      where: { id: YAMADA_ACCOUNT_ID },
      update: {
        isActive: true,
        normalPostEnabled: false,
        autoReplyEnabled: false,
        dailyPostCount: 0,
      },
      create: {
        id: YAMADA_ACCOUNT_ID,
        userId: user.id,
        handle: "@yamadam0001",
        apiKey: encryptSecret("mock_consumer_key_yamada"),
        apiSecret: encryptSecret("mock_consumer_secret_yamada"),
        accessToken: encryptSecret("2651489157-mock_access_token"),
        accessSecret: encryptSecret("mock_access_secret_yamada"),
        isActive: true,
        normalPostEnabled: false,
        autoReplyEnabled: false,
      },
    });
  };

  await t.test("1. 認証保護: Authorization ヘッダー欠落または不一致時は 401 Unauthorized", async () => {
    // 欠落
    const reqNoAuth = new Request("https://x-driver.toolking.jp/api/cron/scoped-stock-worker");
    const resNoAuth = await handleScopedStockCron(reqNoAuth);
    assert.equal(resNoAuth.status, 401);

    // 不正ヘッダー
    const reqBadAuth = new Request("https://x-driver.toolking.jp/api/cron/scoped-stock-worker", {
      headers: { authorization: "Bearer invalid-secret" },
    });
    const resBadAuth = await handleScopedStockCron(reqBadAuth);
    assert.equal(resBadAuth.status, 401);
  });

  await t.test("2. キルスイッチ保護: X_SCOPED_STOCK_DISPATCH_ENABLED=false 時は一切処理せず即時 paused: true 返却", async () => {
    process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "false";
    const req = new Request("https://x-driver.toolking.jp/api/cron/scoped-stock-worker", {
      headers: { authorization: `Bearer ${CRON_SECRET}` },
    });
    const res = await handleScopedStockCron(req);
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.success, true);
    assert.equal(json.paused, true);
  });

  await t.test("3. 予約時刻前ガード: 予約時刻より前の起動では送信0件 (SKIPPED_NOT_DUE) かつスロット未消費", async () => {
    await resetTestData();

    // Create stock and job scheduled at 2026-10-22 20:00 JST (11:00 UTC)
    const imported = await importNormalPostStocks(
      {
        xAccountId: YAMADA_ACCOUNT_ID,
        stocks: [{ content: PHASE6_EXPECTED_TEXT }],
      },
      prisma
    );
    const stock = imported.insertedStocks[0];

    const enq = await enqueueScopedSingleStockJob(
      {
        xAccountId: YAMADA_ACCOUNT_ID,
        stockId: stock.id,
        jstDateYmd: "2026-10-22",
        timeHhMm: "20:00",
        expectedText: PHASE6_EXPECTED_TEXT,
      },
      prisma
    );
    assert.ok(enq.job);
    const job = enq.job!;

    // Enable scoped dispatch with token valid from 19:50 to 20:05
    process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "true";
    const secretToken = crypto.randomBytes(32).toString("hex");
    process.env.X_SCOPED_STOCK_APPROVAL_TOKEN = secretToken;
    process.env.X_SCOPED_STOCK_APPROVED_ACCOUNT_ID = YAMADA_ACCOUNT_ID;
    process.env.X_SCOPED_STOCK_APPROVED_STOCK_ID = stock.id;
    process.env.X_SCOPED_STOCK_APPROVED_JOB_ID = job.id;
    process.env.X_SCOPED_STOCK_APPROVED_TEXT_HASH = computeStockTextHash(PHASE6_EXPECTED_TEXT);
    process.env.X_SCOPED_STOCK_SLOT_SCOPE = "phase6_cron_test_slot";
    process.env.X_SCOPED_STOCK_APPROVED_EXPIRES_AT = new Date("2026-10-22T11:05:00.000Z").toISOString();

    let writeApiCalls = 0;
    const mockPosterAdapter = {
      postTweet: async () => {
        writeApiCalls++;
        return { success: true, tweetId: "2113999000000000099" };
      },
    };

    // Simulate Cron triggering 5 minutes BEFORE scheduled time (10:55 UTC = 19:55 JST)
    const beforeTime = new Date("2026-10-22T10:55:00.000Z");
    const resultBefore = await executeScopedSingleNormalJob(
      {
        jobId: job.id,
        xAccountId: YAMADA_ACCOUNT_ID,
        sourceStockId: stock.id,
        expectedText: PHASE6_EXPECTED_TEXT,
        allowScopedDispatch: true,
        approvalToken: secretToken,
        now: beforeTime,
        posterAdapter: mockPosterAdapter,
      },
      prisma
    );

    assert.equal(resultBefore.executed, false);
    assert.equal(resultBefore.outcome, "SKIPPED_NOT_DUE");
    assert.equal(resultBefore.errorCode, "JOB_NOT_DUE");
    assert.equal(resultBefore.writeApiCalls, 0);
    assert.equal(writeApiCalls, 0);

    // Verify no reservation PostLog was created
    const postLogsBefore = await prisma.postLog.findMany({
      where: { xAccountId: YAMADA_ACCOUNT_ID },
    });
    assert.equal(postLogsBefore.length, 0, "予約前はPostLogも作成されないこと");

    // Verify Job remains strictly PENDING
    const jobBefore = await prisma.postJob.findUnique({ where: { id: job.id } });
    assert.equal(jobBefore?.status, JobStatus.PENDING);
    assert.equal(jobBefore?.attemptCount, 0);

    // Clean up env
    process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "false";
    delete process.env.X_SCOPED_STOCK_APPROVAL_TOKEN;
  });

  await t.test("4 & 5. 予約時刻到来時の完全自動実行と次回以降の自動停止 (Write厳密に1回)", async () => {
    await resetTestData();

    const imported = await importNormalPostStocks(
      {
        xAccountId: YAMADA_ACCOUNT_ID,
        stocks: [{ content: PHASE6_EXPECTED_TEXT }],
      },
      prisma
    );
    const stock = imported.insertedStocks[0];

    const enq = await enqueueScopedSingleStockJob(
      {
        xAccountId: YAMADA_ACCOUNT_ID,
        stockId: stock.id,
        jstDateYmd: "2026-10-22",
        timeHhMm: "20:00",
        expectedText: PHASE6_EXPECTED_TEXT,
      },
      prisma
    );
    assert.ok(enq.job);
    const job = enq.job!;

    process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "true";
    const secretToken = crypto.randomBytes(32).toString("hex");
    process.env.X_SCOPED_STOCK_APPROVAL_TOKEN = secretToken;
    process.env.X_SCOPED_STOCK_APPROVED_ACCOUNT_ID = YAMADA_ACCOUNT_ID;
    process.env.X_SCOPED_STOCK_APPROVED_STOCK_ID = stock.id;
    process.env.X_SCOPED_STOCK_APPROVED_JOB_ID = job.id;
    process.env.X_SCOPED_STOCK_APPROVED_TEXT_HASH = computeStockTextHash(PHASE6_EXPECTED_TEXT);
    process.env.X_SCOPED_STOCK_SLOT_SCOPE = "phase6_cron_test_slot_4";
    process.env.X_SCOPED_STOCK_APPROVED_EXPIRES_AT = new Date("2026-10-22T11:15:00.000Z").toISOString();

    let writeApiCalls = 0;
    const mockPosterAdapter = {
      postTweet: async () => {
        writeApiCalls++;
        return { success: true, tweetId: "2113999000000000100" };
      },
    };

    // 4. Simulate Cron firing at 20:00 JST (11:00:00 UTC) -> Executes successfully
    const dueTime = new Date("2026-10-22T11:00:00.000Z");
    const resultDue = await executeScopedSingleNormalJob(
      {
        jobId: job.id,
        xAccountId: YAMADA_ACCOUNT_ID,
        sourceStockId: stock.id,
        expectedText: PHASE6_EXPECTED_TEXT,
        allowScopedDispatch: true,
        approvalToken: secretToken,
        now: dueTime,
        posterAdapter: mockPosterAdapter,
      },
      prisma
    );

    if (!resultDue.executed) console.log("resultDue error:", resultDue);
    assert.equal(resultDue.executed, true);
    assert.equal(resultDue.outcome, "SUCCESS");
    assert.equal(resultDue.tweetId, "2113999000000000100");
    assert.equal(resultDue.writeApiCalls, 1);
    assert.equal(resultDue.readApiCalls, 0);
    assert.equal(writeApiCalls, 1);

    // Verify DB updates
    const completedJob = await prisma.postJob.findUnique({ where: { id: job.id } });
    assert.equal(completedJob?.status, JobStatus.COMPLETED);
    assert.equal(completedJob?.attemptCount, 1);

    const postedStock = await prisma.normalPostStock.findUnique({ where: { id: stock.id } });
    assert.equal(postedStock?.isPosted, true);

    const postLogs = await prisma.postLog.findMany({ where: { xAccountId: YAMADA_ACCOUNT_ID } });
    assert.equal(postLogs.length, 1);
    assert.equal(postLogs[0].status, "SUCCESS");
    assert.equal(postLogs[0].newPostId, "2113999000000000100");

    // 5. Subsequent Cron invocation at 20:01 JST (11:01:00 UTC) -> Safely skipped, 0 write calls
    const nextMinute = new Date("2026-10-22T11:01:00.000Z");
    const resultNext = await executeScopedSingleNormalJob(
      {
        jobId: job.id,
        xAccountId: YAMADA_ACCOUNT_ID,
        sourceStockId: stock.id,
        expectedText: PHASE6_EXPECTED_TEXT,
        allowScopedDispatch: true,
        approvalToken: secretToken,
        now: nextMinute,
        posterAdapter: mockPosterAdapter,
      },
      prisma
    );

    assert.equal(resultNext.executed, false);
    assert.equal(resultNext.outcome, "BLOCKED_BY_GATE");
    assert.equal(resultNext.errorCode, "TEST_SLOT_ALREADY_USED");
    assert.equal(resultNext.writeApiCalls, 0);
    assert.equal(writeApiCalls, 1, "Write API呼び出しは累積1回のみ");

    process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "false";
    delete process.env.X_SCOPED_STOCK_APPROVAL_TOKEN;
  });

  await t.test("6. 5並行Worker同時着火時の排他制御 (厳密に1件のみ成功、Write最大1回)", async () => {
    await resetTestData();

    const imported = await importNormalPostStocks(
      {
        xAccountId: YAMADA_ACCOUNT_ID,
        stocks: [{ content: PHASE6_EXPECTED_TEXT }],
      },
      prisma
    );
    const stock = imported.insertedStocks[0];

    const enq = await enqueueScopedSingleStockJob(
      {
        xAccountId: YAMADA_ACCOUNT_ID,
        stockId: stock.id,
        jstDateYmd: "2026-10-22",
        timeHhMm: "20:00",
        expectedText: PHASE6_EXPECTED_TEXT,
      },
      prisma
    );
    assert.ok(enq.job);
    const job = enq.job!;

    process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "true";
    const secretToken = crypto.randomBytes(32).toString("hex");
    process.env.X_SCOPED_STOCK_APPROVAL_TOKEN = secretToken;
    process.env.X_SCOPED_STOCK_APPROVED_ACCOUNT_ID = YAMADA_ACCOUNT_ID;
    process.env.X_SCOPED_STOCK_APPROVED_STOCK_ID = stock.id;
    process.env.X_SCOPED_STOCK_APPROVED_JOB_ID = job.id;
    process.env.X_SCOPED_STOCK_APPROVED_TEXT_HASH = computeStockTextHash(PHASE6_EXPECTED_TEXT);
    process.env.X_SCOPED_STOCK_SLOT_SCOPE = "phase6_cron_test_slot_6";
    process.env.X_SCOPED_STOCK_APPROVED_EXPIRES_AT = new Date("2026-10-22T11:15:00.000Z").toISOString();

    let writeApiCalls = 0;
    const mockPosterAdapter = {
      postTweet: async () => {
        writeApiCalls++;
        await new Promise((r) => setTimeout(r, 20));
        return { success: true, tweetId: "2113999000000000101" };
      },
    };

    const dueTime = new Date("2026-10-22T11:00:00.000Z");
    const concurrentWorkers = Array.from({ length: 5 }, (_, idx) =>
      executeScopedSingleNormalJob(
        {
          jobId: job.id,
          xAccountId: YAMADA_ACCOUNT_ID,
          sourceStockId: stock.id,
          expectedText: PHASE6_EXPECTED_TEXT,
          allowScopedDispatch: true,
          approvalToken: secretToken,
          workerId: `concurrent_cron_${idx + 1}`,
          now: dueTime,
          posterAdapter: mockPosterAdapter,
        },
        prisma
      )
    );

    const results = await Promise.all(concurrentWorkers);
    const succeeded = results.filter((r) => r.outcome === "SUCCESS");
    const blockedOrSkipped = results.filter(
      (r) => r.outcome === "BLOCKED_BY_GATE" || r.outcome === "SKIPPED_NOT_CLAIMABLE"
    );

    assert.equal(succeeded.length, 1, "5並行Cron呼び出しのうち厳密に1件のみ成功");
    assert.equal(blockedOrSkipped.length, 4, "残り4件は排他制御でブロックまたはスキップ");
    assert.equal(writeApiCalls, 1, "Write API呼び出しは厳密に1回のみ");

    process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "false";
    delete process.env.X_SCOPED_STOCK_APPROVAL_TOKEN;
  });

  await t.test("7. 予約後10分超過の過去Job誤送信防止 (JOB_SCHEDULE_EXPIRED で安全遮断・スロット未消費)", async () => {
    await resetTestData();

    const imported = await importNormalPostStocks(
      {
        xAccountId: YAMADA_ACCOUNT_ID,
        stocks: [{ content: PHASE6_EXPECTED_TEXT }],
      },
      prisma
    );
    const stock = imported.insertedStocks[0];

    // Scheduled at 2026-10-23 20:00 JST (11:00:00 UTC)
    const enq = await enqueueScopedSingleStockJob(
      {
        xAccountId: YAMADA_ACCOUNT_ID,
        stockId: stock.id,
        jstDateYmd: "2026-10-23",
        timeHhMm: "20:00",
        expectedText: PHASE6_EXPECTED_TEXT,
      },
      prisma
    );
    assert.ok(enq.job);
    const job = enq.job!;

    process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "true";
    const secretToken = crypto.randomBytes(32).toString("hex");
    process.env.X_SCOPED_STOCK_APPROVAL_TOKEN = secretToken;
    process.env.X_SCOPED_STOCK_APPROVED_ACCOUNT_ID = YAMADA_ACCOUNT_ID;
    process.env.X_SCOPED_STOCK_APPROVED_STOCK_ID = stock.id;
    process.env.X_SCOPED_STOCK_APPROVED_JOB_ID = job.id;
    process.env.X_SCOPED_STOCK_APPROVED_TEXT_HASH = computeStockTextHash(PHASE6_EXPECTED_TEXT);
    process.env.X_SCOPED_STOCK_SLOT_SCOPE = "phase6_cron_test_slot_7";
    // Token valid until 11:20 UTC
    process.env.X_SCOPED_STOCK_APPROVED_EXPIRES_AT = new Date("2026-10-23T11:20:00.000Z").toISOString();

    let writeApiCalls = 0;
    const mockPosterAdapter = {
      postTweet: async () => {
        writeApiCalls++;
        return { success: true, tweetId: "2113999000000000102" };
      },
    };

    // Simulate Cron triggering 11 minutes past scheduled time (11:11:00 UTC = 20:11 JST)
    const pastTime = new Date("2026-10-23T11:11:00.000Z");
    const resultPast = await executeScopedSingleNormalJob(
      {
        jobId: job.id,
        xAccountId: YAMADA_ACCOUNT_ID,
        sourceStockId: stock.id,
        expectedText: PHASE6_EXPECTED_TEXT,
        allowScopedDispatch: true,
        approvalToken: secretToken,
        now: pastTime,
        posterAdapter: mockPosterAdapter,
      },
      prisma
    );

    assert.equal(resultPast.executed, false);
    assert.equal(resultPast.outcome, "SKIPPED_NOT_CLAIMABLE");
    assert.equal(resultPast.errorCode, "JOB_SCHEDULE_EXPIRED");
    assert.equal(resultPast.writeApiCalls, 0);
    assert.equal(writeApiCalls, 0);

    // Verify reservation was NOT consumed and PostLog was NOT created
    const postLogs = await prisma.postLog.findMany({ where: { xAccountId: YAMADA_ACCOUNT_ID } });
    assert.equal(postLogs.length, 0, "期限切れ遮断時はスロット予約ログを作成しないこと");

    // Verify Stock remains unposted
    const stockAfter = await prisma.normalPostStock.findUnique({ where: { id: stock.id } });
    assert.equal(stockAfter?.isPosted, false);

    // Verify Job remains strictly PENDING (attemptCount=0)
    const jobAfter = await prisma.postJob.findUnique({ where: { id: job.id } });
    assert.equal(jobAfter?.status, JobStatus.PENDING);
    assert.equal(jobAfter?.attemptCount, 0);

    process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "false";
    delete process.env.X_SCOPED_STOCK_APPROVAL_TOKEN;
  });

  await t.test("8. 期限切れ過去Jobを新規承認トークンで復活送信できないことの保証", async () => {
    await resetTestData();

    const imported = await importNormalPostStocks(
      {
        xAccountId: YAMADA_ACCOUNT_ID,
        stocks: [{ content: PHASE6_EXPECTED_TEXT }],
      },
      prisma
    );
    const stock = imported.insertedStocks[0];

    // Scheduled at 2026-10-23 20:00 JST (11:00:00 UTC)
    const enq = await enqueueScopedSingleStockJob(
      {
        xAccountId: YAMADA_ACCOUNT_ID,
        stockId: stock.id,
        jstDateYmd: "2026-10-23",
        timeHhMm: "20:00",
        expectedText: PHASE6_EXPECTED_TEXT,
      },
      prisma
    );
    assert.ok(enq.job);
    const job = enq.job!;

    // Issue a brand new token later (at 11:25 UTC = 20:25 JST)
    process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "true";
    const brandNewToken = crypto.randomBytes(32).toString("hex");
    process.env.X_SCOPED_STOCK_APPROVAL_TOKEN = brandNewToken;
    process.env.X_SCOPED_STOCK_APPROVED_ACCOUNT_ID = YAMADA_ACCOUNT_ID;
    process.env.X_SCOPED_STOCK_APPROVED_STOCK_ID = stock.id;
    process.env.X_SCOPED_STOCK_APPROVED_JOB_ID = job.id;
    process.env.X_SCOPED_STOCK_APPROVED_TEXT_HASH = computeStockTextHash(PHASE6_EXPECTED_TEXT);
    process.env.X_SCOPED_STOCK_SLOT_SCOPE = "phase6_cron_test_slot_8";
    process.env.X_SCOPED_STOCK_APPROVED_EXPIRES_AT = new Date("2026-10-23T11:40:00.000Z").toISOString();

    let writeApiCalls = 0;
    const mockPosterAdapter = {
      postTweet: async () => {
        writeApiCalls++;
        return { success: true, tweetId: "2113999000000000103" };
      },
    };

    // Even with a fresh valid token, the job schedule is 25 minutes in the past -> REJECTED
    const executionTime = new Date("2026-10-23T11:25:00.000Z");
    const result = await executeScopedSingleNormalJob(
      {
        jobId: job.id,
        xAccountId: YAMADA_ACCOUNT_ID,
        sourceStockId: stock.id,
        expectedText: PHASE6_EXPECTED_TEXT,
        allowScopedDispatch: true,
        approvalToken: brandNewToken,
        now: executionTime,
        posterAdapter: mockPosterAdapter,
      },
      prisma
    );

    assert.equal(result.executed, false);
    assert.equal(result.outcome, "SKIPPED_NOT_CLAIMABLE");
    assert.equal(result.errorCode, "JOB_SCHEDULE_EXPIRED");
    assert.equal(result.writeApiCalls, 0);
    assert.equal(writeApiCalls, 0);

    process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "false";
    delete process.env.X_SCOPED_STOCK_APPROVAL_TOKEN;
  });

  await prisma.postLog.deleteMany({
    where: { xAccountId: { in: [YAMADA_ACCOUNT_ID, IROIRO_ACCOUNT_ID] } },
  });
  await prisma.postJob.deleteMany({
    where: { xAccountId: { in: [YAMADA_ACCOUNT_ID, IROIRO_ACCOUNT_ID] } },
  });
  await prisma.normalPostStock.deleteMany({
    where: { xAccountId: { in: [YAMADA_ACCOUNT_ID, IROIRO_ACCOUNT_ID] } },
  });
  await prisma.$disconnect();
});
