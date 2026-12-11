import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { PrismaClient, JobStatus, JobType } from "@prisma/client";
import { parseStockCsvString, importNormalPostStocks } from "../src/lib/stockImportService";
import { createJstDate } from "../src/lib/queue/scheduleCoordinator";
import {
  enqueueScopedSingleStockJob,
  executeScopedSingleNormalJob,
} from "../src/lib/queue/scopedStockTestExecutor";
import { encryptSecret } from "../src/lib/crypto";
import { computeStockTextHash, computeStockTokenHash } from "../src/lib/scopedStockApproval";

const PG_URL = "postgresql://postgres:password@localhost:5434/test_xdriver";
const YAMADA_ACCOUNT_ID = "5d53402c-8636-4515-987d-e93d19a38824";
const IROIRO_ACCOUNT_ID = "8bdb8ad0-8eed-44ba-b8c9-042615e5608c";
const EXPECTED_TEST_TEXT = "X-Driver 自動投稿テスト #001";

test("=== PHASE 6-1: CSV Stock Scheduled Auto-Post Local PostgreSQL Verification (All 11 Items) ===", async (t) => {
  process.env.BYOK_ENCRYPTION_KEY =
    process.env.BYOK_ENCRYPTION_KEY ||
    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  // Keep global kill switches strictly OFF
  process.env.X_API_DISPATCH_ENABLED = "false";
  process.env.LINE_DISPATCH_ENABLED = "false";
  process.env.X_TEST_POST_ENABLED = "false";

  const prisma = new PrismaClient({
    datasources: { db: { url: PG_URL } },
  });

  const resetAccountsAndData = async () => {
    await prisma.postLog.deleteMany({
      where: { xAccountId: { in: [YAMADA_ACCOUNT_ID, IROIRO_ACCOUNT_ID] } },
    });
    await prisma.postJob.deleteMany({
      where: { xAccountId: { in: [YAMADA_ACCOUNT_ID, IROIRO_ACCOUNT_ID] } },
    });
    await prisma.normalPostStock.deleteMany({
      where: { xAccountId: { in: [YAMADA_ACCOUNT_ID, IROIRO_ACCOUNT_ID] } },
    });
    await prisma.targetTweetStock.deleteMany({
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

    await prisma.xAccount.upsert({
      where: { id: IROIRO_ACCOUNT_ID },
      update: {
        isActive: true,
        normalPostEnabled: false,
        autoReplyEnabled: false,
        dailyPostCount: 0,
      },
      create: {
        id: IROIRO_ACCOUNT_ID,
        userId: user.id,
        handle: "@iroiro0029",
        apiKey: encryptSecret("mock_consumer_key_iroiro"),
        apiSecret: encryptSecret("mock_consumer_secret_iroiro"),
        accessToken: encryptSecret("1756230507501924352-mock_access_token"),
        accessSecret: encryptSecret("mock_access_secret_iroiro"),
        isActive: true,
        normalPostEnabled: false,
        autoReplyEnabled: false,
      },
    });
  };

  await t.test("1 & 2. [実PostgreSQL] CSV1件インポート・ストック1件保存・重複登録防止・アカウント間データ分離", async () => {
    await resetAccountsAndData();

    const csvFilePath = path.resolve(process.cwd(), "test-data/phase6-test-stock-001.csv");
    assert.equal(fs.existsSync(csvFilePath), true, "テスト用CSVファイルが存在すること");

    const rawCsv = fs.readFileSync(csvFilePath, "utf-8");
    const parsed = parseStockCsvString(rawCsv);

    assert.equal(parsed.rows.length, 1);
    assert.equal(parsed.rows[0].content, EXPECTED_TEST_TEXT);
    assert.equal(parsed.rows[0].mediaUrls, null);
    assert.equal(parsed.rows[0].replyContent, null);
    assert.equal(parsed.rows[0].replyMediaUrls, null);

    // @yamadam0001 へ1件保存
    const firstImport = await importNormalPostStocks(
      {
        xAccountId: YAMADA_ACCOUNT_ID,
        stocks: parsed.rows,
      },
      prisma
    );

    assert.equal(firstImport.success, true);
    assert.equal(firstImport.insertedCount, 1);
    assert.equal(firstImport.skippedDuplicateCount, 0);
    assert.equal(firstImport.insertedStocks[0].content, EXPECTED_TEST_TEXT);
    assert.equal(firstImport.insertedStocks[0].isPosted, false);
    assert.equal(firstImport.insertedStocks[0].xAccountId, YAMADA_ACCOUNT_ID);

    // 同一CSVを再インポートしても重複登録が防止されること
    const duplicateImport = await importNormalPostStocks(
      {
        xAccountId: YAMADA_ACCOUNT_ID,
        stocks: parsed.rows,
      },
      prisma
    );
    assert.equal(duplicateImport.insertedCount, 0);
    assert.equal(duplicateImport.skippedDuplicateCount, 1);

    // アカウントごとのデータ分離確認 (@yamadam0001: 1件, @iroiro0029: 0件)
    const yamadaStocks = await prisma.normalPostStock.findMany({
      where: { xAccountId: YAMADA_ACCOUNT_ID },
    });
    const iroiroStocks = await prisma.normalPostStock.findMany({
      where: { xAccountId: IROIRO_ACCOUNT_ID },
    });
    assert.equal(yamadaStocks.length, 1);
    assert.equal(iroiroStocks.length, 0);
  });

  await t.test("3. JST予約時刻の解釈 (YYYY-MM-DD + HH:MM JST -> 正確なUTC Date変換)", async () => {
    // 2026-10-22 18:00 JST -> 2026-10-22T09:00:00.000Z
    const utc1 = createJstDate("2026-10-22", "18:00");
    assert.equal(utc1.toISOString(), "2026-10-22T09:00:00.000Z");

    // 日付境界: 2026-10-23 00:30 JST -> 2026-10-22T15:30:00.000Z
    const utc2 = createJstDate("2026-10-23", "00:30");
    assert.equal(utc2.toISOString(), "2026-10-22T15:30:00.000Z");
  });

  await t.test("4, 5, 6, 7, 8. [実PostgreSQL] Queue作成・Worker Atomic Claim・モックX API送信成功・PostLog SUCCESS・ストックisPosted更新と再利用防止", async () => {
    await resetAccountsAndData();

    const csvFilePath = path.resolve(process.cwd(), "test-data/phase6-test-stock-001.csv");
    const parsed = parseStockCsvString(fs.readFileSync(csvFilePath, "utf-8"));
    const imported = await importNormalPostStocks(
      { xAccountId: YAMADA_ACCOUNT_ID, stocks: parsed.rows },
      prisma
    );
    const stock = imported.insertedStocks[0];

    // 4. Queue作成 (maxAttempts=1, NORMAL_POST)
    const enqResult = await enqueueScopedSingleStockJob(
      {
        xAccountId: YAMADA_ACCOUNT_ID,
        stockId: stock.id,
        jstDateYmd: "2026-10-22",
        timeHhMm: "18:00",
        expectedText: EXPECTED_TEST_TEXT,
      },
      prisma
    );

    assert.equal(enqResult.success, true);
    assert.ok(enqResult.job);
    assert.equal(enqResult.job.status, JobStatus.PENDING);
    assert.equal(enqResult.job.jobType, JobType.NORMAL_POST);
    assert.equal(enqResult.job.maxAttempts, 1);
    assert.equal(enqResult.job.sourceStockId, stock.id);
    assert.equal(enqResult.scheduledAtUtc?.toISOString(), "2026-10-22T09:00:00.000Z");

    // 同一ストックからの二重Queue作成拒否
    const dupEnq = await enqueueScopedSingleStockJob(
      {
        xAccountId: YAMADA_ACCOUNT_ID,
        stockId: stock.id,
        jstDateYmd: "2026-10-22",
        timeHhMm: "19:00",
        expectedText: EXPECTED_TEST_TEXT,
      },
      prisma
    );
    assert.equal(dupEnq.success, false);
    assert.equal(dupEnq.errorCode, "STOCK_ALREADY_RESERVED_OR_USED");

    // 5 & 6. Worker Atomic Claim & X API送信成功モック
    const capturedCalls: any[] = [];
    const mockPosterAdapter = {
      postTweet: async (params: any) => {
        capturedCalls.push(params);
        return {
          success: true,
          tweetId: "2113999000000000001",
        };
      },
    };

    const execNow = new Date("2026-10-22T09:01:00.000Z");
    const execResult = await executeScopedSingleNormalJob(
      {
        jobId: enqResult.job.id,
        xAccountId: YAMADA_ACCOUNT_ID,
        sourceStockId: stock.id,
        expectedText: EXPECTED_TEST_TEXT,
        allowScopedDispatch: true,
        skipApprovalValidation: true,
        now: execNow,
        posterAdapter: mockPosterAdapter,
      },
      prisma
    );

    assert.equal(execResult.executed, true);
    assert.equal(execResult.outcome, "SUCCESS");
    assert.equal(execResult.jobStatus, JobStatus.COMPLETED);
    assert.equal(execResult.tweetId, "2113999000000000001");
    assert.equal(execResult.writeApiCalls, 1);
    assert.equal(execResult.readApiCalls, 0);
    assert.equal(capturedCalls.length, 1);
    assert.equal(capturedCalls[0].text, EXPECTED_TEST_TEXT);
    assert.equal(capturedCalls[0].quoteTweetId, undefined);
    assert.equal(capturedCalls[0].mediaUrls, undefined);
    assert.equal(capturedCalls[0].replyToTweetId, undefined);

    // 7. PostLogのSUCCESS記録確認
    const logs = await prisma.postLog.findMany({
      where: { xAccountId: YAMADA_ACCOUNT_ID },
    });
    assert.equal(logs.length, 1);
    assert.equal(logs[0].status, "SUCCESS");
    assert.equal(logs[0].postType, "NORMAL_POST");
    assert.equal(logs[0].newPostId, "2113999000000000001");
    assert.equal(logs[0].replyPosted, true);

    // 8. 投稿済みストックの状態更新 (isPosted=true) と再利用拒否
    const updatedStock = await prisma.normalPostStock.findUnique({
      where: { id: stock.id },
    });
    assert.equal(updatedStock?.isPosted, true);

    // 使用済みJobへの2回目実行要求は完全拒否 (Write API 0回)
    const secondExec = await executeScopedSingleNormalJob(
      {
        jobId: enqResult.job.id,
        xAccountId: YAMADA_ACCOUNT_ID,
        sourceStockId: stock.id,
        expectedText: EXPECTED_TEST_TEXT,
        allowScopedDispatch: true,
        skipApprovalValidation: true,
        now: execNow,
        posterAdapter: mockPosterAdapter,
      },
      prisma
    );
    assert.equal(secondExec.executed, false);
    assert.equal(secondExec.outcome, "SKIPPED_NOT_CLAIMABLE");
    assert.equal(secondExec.writeApiCalls, 0);
    assert.equal(capturedCalls.length, 1);
  });

  await t.test("9. [実PostgreSQL] 同時Workerによる二重投稿防止 (5並行Workerで厳密に1件のみClaim・送信)", async () => {
    await resetAccountsAndData();

    const imported = await importNormalPostStocks(
      {
        xAccountId: YAMADA_ACCOUNT_ID,
        stocks: [{ content: EXPECTED_TEST_TEXT }],
      },
      prisma
    );
    const stock = imported.insertedStocks[0];

    const enq = await enqueueScopedSingleStockJob(
      {
        xAccountId: YAMADA_ACCOUNT_ID,
        stockId: stock.id,
        jstDateYmd: "2026-10-22",
        timeHhMm: "18:00",
        expectedText: EXPECTED_TEST_TEXT,
      },
      prisma
    );
    assert.ok(enq.job);

    let apiCallCount = 0;
    const mockPosterAdapter = {
      postTweet: async () => {
        apiCallCount++;
        await new Promise((r) => setTimeout(r, 30));
        return {
          success: true,
          tweetId: "2113999000000000009",
        };
      },
    };

    const execNow = new Date("2026-10-22T09:05:00.000Z");
    const workers = Array.from({ length: 5 }, (_, idx) =>
      executeScopedSingleNormalJob(
        {
          jobId: enq.job!.id,
          xAccountId: YAMADA_ACCOUNT_ID,
          sourceStockId: stock.id,
          expectedText: EXPECTED_TEST_TEXT,
          allowScopedDispatch: true,
          skipApprovalValidation: true,
          workerId: `concurrent_worker_${idx + 1}`,
          now: execNow,
          posterAdapter: mockPosterAdapter,
        },
        prisma
      )
    );

    const results = await Promise.all(workers);
    const succeeded = results.filter((r) => r.outcome === "SUCCESS");
    const skipped = results.filter((r) => r.outcome === "SKIPPED_NOT_CLAIMABLE");

    assert.equal(succeeded.length, 1, "5並行Workerのうち厳密に1件のみ成功すること");
    assert.equal(skipped.length, 4, "残り4件はSKIPPED_NOT_CLAIMABLEとなること");
    assert.equal(apiCallCount, 1, "Write API呼び出しは厳密に1回のみであること");
  });

  await t.test("10. [実PostgreSQL] 他アカウント(@iroiro0029)のJobおよび自動引用(QUOTE_POST)の非実行保証", async () => {
    await resetAccountsAndData();

    const dueTime = new Date("2026-10-22T08:00:00.000Z");

    // 他アカウント(@iroiro0029)の待機中Job
    const iroiroJob = await prisma.postJob.create({
      data: {
        xAccountId: IROIRO_ACCOUNT_ID,
        jobType: JobType.NORMAL_POST,
        status: JobStatus.PENDING,
        scheduledAt: dueTime,
        idempotencyKey: `iroiro_pending_${Date.now()}`,
        payload: {
          content: "他アカウント(@iroiro0029)の待機Job",
          xAccountId: IROIRO_ACCOUNT_ID,
          jobType: JobType.NORMAL_POST,
        } as any,
      },
    });

    // 同一アカウントの自動引用(QUOTE_POST)待機中Job
    const yamadaQuoteJob = await prisma.postJob.create({
      data: {
        xAccountId: YAMADA_ACCOUNT_ID,
        jobType: JobType.QUOTE_POST,
        status: JobStatus.PENDING,
        scheduledAt: dueTime,
        idempotencyKey: `yamada_quote_${Date.now()}`,
        payload: {
          content: "引用ポスト待機Job",
          xAccountId: YAMADA_ACCOUNT_ID,
          jobType: JobType.QUOTE_POST,
          resolveAtRuntime: true,
        } as any,
      },
    });

    // 対象アカウント(@yamadam0001)の指定CSVストック1件
    const imported = await importNormalPostStocks(
      {
        xAccountId: YAMADA_ACCOUNT_ID,
        stocks: [{ content: EXPECTED_TEST_TEXT }],
      },
      prisma
    );
    const stock = imported.insertedStocks[0];

    const scopedEnq = await enqueueScopedSingleStockJob(
      {
        xAccountId: YAMADA_ACCOUNT_ID,
        stockId: stock.id,
        jstDateYmd: "2026-10-22",
        timeHhMm: "18:00",
        expectedText: EXPECTED_TEST_TEXT,
      },
      prisma
    );
    assert.ok(scopedEnq.job);

    let apiCallCount = 0;
    const mockPosterAdapter = {
      postTweet: async () => {
        apiCallCount++;
        return {
          success: true,
          tweetId: "2113999000000000010",
        };
      },
    };

    const execNow = new Date("2026-10-22T09:05:00.000Z");
    const res = await executeScopedSingleNormalJob(
      {
        jobId: scopedEnq.job.id,
        xAccountId: YAMADA_ACCOUNT_ID,
        sourceStockId: stock.id,
        expectedText: EXPECTED_TEST_TEXT,
        allowScopedDispatch: true,
        skipApprovalValidation: true,
        now: execNow,
        posterAdapter: mockPosterAdapter,
      },
      prisma
    );

    assert.equal(res.outcome, "SUCCESS");
    assert.equal(apiCallCount, 1);

    // 他アカウント(@iroiro0029)のJobおよびQUOTE_POSTが一切変更・実行されていないこと
    const untouchedIroiro = await prisma.postJob.findUnique({ where: { id: iroiroJob.id } });
    const untouchedQuote = await prisma.postJob.findUnique({ where: { id: yamadaQuoteJob.id } });

    assert.equal(untouchedIroiro?.status, JobStatus.PENDING);
    assert.equal(untouchedIroiro?.attemptCount, 0);
    assert.equal(untouchedQuote?.status, JobStatus.PENDING);
    assert.equal(untouchedQuote?.attemptCount, 0);
  });

  await t.test("11. [実PostgreSQL] 失敗・UNKNOWN(通信切断/タイムアウト)時の安全停止・自動再送禁止・有料Read APIゼロ保証", async () => {
    await resetAccountsAndData();

    const imported = await importNormalPostStocks(
      {
        xAccountId: YAMADA_ACCOUNT_ID,
        stocks: [{ content: EXPECTED_TEST_TEXT }],
      },
      prisma
    );
    const stock = imported.insertedStocks[0];

    const enq = await enqueueScopedSingleStockJob(
      {
        xAccountId: YAMADA_ACCOUNT_ID,
        stockId: stock.id,
        jstDateYmd: "2026-10-22",
        timeHhMm: "18:00",
        expectedText: EXPECTED_TEST_TEXT,
      },
      prisma
    );
    assert.ok(enq.job);

    let writeCalls = 0;
    let readCalls = 0;
    const timeoutAdapter = {
      postTweet: async () => {
        writeCalls++;
        return {
          success: false,
          error: {
            code: "ETIMEDOUT",
            message: "Request timed out after 15000ms",
          },
        };
      },
      checkRecentPost: async () => {
        readCalls++;
        return { found: false };
      },
    };

    const execNow = new Date("2026-10-22T09:05:00.000Z");
    const resUnknown = await executeScopedSingleNormalJob(
      {
        jobId: enq.job.id,
        xAccountId: YAMADA_ACCOUNT_ID,
        sourceStockId: stock.id,
        expectedText: EXPECTED_TEST_TEXT,
        allowScopedDispatch: true,
        skipApprovalValidation: true,
        now: execNow,
        posterAdapter: timeoutAdapter,
      },
      prisma
    );

    assert.equal(resUnknown.executed, true);
    assert.equal(resUnknown.outcome, "UNKNOWN_HALTED");
    assert.equal(resUnknown.jobStatus, JobStatus.FAILED);
    assert.equal(resUnknown.errorCode, "MANUAL_VERIFICATION_REQUIRED");
    assert.equal(resUnknown.writeApiCalls, 1);
    assert.equal(resUnknown.readApiCalls, 0);
    assert.equal(readCalls, 0, "有料Read API (checkRecentPost) は絶対に呼ばれないこと");

    // DB上で PENDING に戻らず FAILED (attemptCount=1, maxAttempts=1, nextRetryAt=null) で完全停止していること
    const jobAfterUnknown = await prisma.postJob.findUnique({ where: { id: enq.job.id } });
    assert.equal(jobAfterUnknown?.status, JobStatus.FAILED);
    assert.equal(jobAfterUnknown?.attemptCount, 1);
    assert.equal(jobAfterUnknown?.maxAttempts, 1);
    assert.equal(jobAfterUnknown?.nextRetryAt, null);

    // 再実行を試みても SKIPPED_NOT_CLAIMABLE で拒否され、自動再送が一切発生しないこと
    const retryAttempt = await executeScopedSingleNormalJob(
      {
        jobId: enq.job.id,
        xAccountId: YAMADA_ACCOUNT_ID,
        sourceStockId: stock.id,
        expectedText: EXPECTED_TEST_TEXT,
        allowScopedDispatch: true,
        skipApprovalValidation: true,
        now: new Date("2026-10-22T09:15:00.000Z"),
        posterAdapter: timeoutAdapter,
      },
      prisma
    );
    assert.equal(retryAttempt.executed, false);
    assert.equal(retryAttempt.outcome, "SKIPPED_NOT_CLAIMABLE");
    assert.equal(retryAttempt.writeApiCalls, 0);
    assert.equal(writeCalls, 1);
  });

  await t.test("12. [実PostgreSQL] 最重要停止スイッチ迂回防止・サーバー側承認＆予約排他ゲート検証 (10項目全検証)", async () => {
    await resetAccountsAndData();

    // Prepare valid stock & queue job
    const imported = await importNormalPostStocks(
      {
        xAccountId: YAMADA_ACCOUNT_ID,
        stocks: [{ content: EXPECTED_TEST_TEXT }],
      },
      prisma
    );
    const stock = imported.insertedStocks[0];

    const enq = await enqueueScopedSingleStockJob(
      {
        xAccountId: YAMADA_ACCOUNT_ID,
        stockId: stock.id,
        jstDateYmd: "2026-10-22",
        timeHhMm: "18:00",
        expectedText: EXPECTED_TEST_TEXT,
      },
      prisma
    );
    assert.ok(enq.job);
    const targetJob = enq.job!;

    const execNow = new Date("2026-10-22T09:05:00.000Z");
    let writeCalls = 0;
    const mockPosterAdapter = {
      postTweet: async () => {
        writeCalls++;
        return { success: true, tweetId: "2113999000000000012" };
      },
    };

    // 12.1 キルスイッチ停止時 (X_SCOPED_STOCK_DISPATCH_ENABLED=false): allowScopedDispatch: true だけでは即座に拒否
    process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "false";
    const res1 = await executeScopedSingleNormalJob(
      {
        jobId: targetJob.id,
        xAccountId: YAMADA_ACCOUNT_ID,
        sourceStockId: stock.id,
        expectedText: EXPECTED_TEST_TEXT,
        allowScopedDispatch: true,
        approvalToken: "dummy_token_12345",
        now: execNow,
        posterAdapter: mockPosterAdapter,
      },
      prisma
    );
    assert.equal(res1.executed, false);
    assert.equal(res1.outcome, "BLOCKED_BY_GATE");
    assert.equal(res1.errorCode, "DISPATCH_BLOCKED");
    assert.equal(writeCalls, 0);

    // 有効化 (テスト用)
    process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "true";
    const testSecretToken = crypto.randomBytes(32).toString("hex");
    process.env.X_SCOPED_STOCK_APPROVAL_TOKEN = testSecretToken;
    process.env.X_SCOPED_STOCK_APPROVED_ACCOUNT_ID = YAMADA_ACCOUNT_ID;
    process.env.X_SCOPED_STOCK_APPROVED_STOCK_ID = stock.id;
    process.env.X_SCOPED_STOCK_APPROVED_JOB_ID = targetJob.id;
    process.env.X_SCOPED_STOCK_APPROVED_TEXT_HASH = computeStockTextHash(EXPECTED_TEST_TEXT);
    process.env.X_SCOPED_STOCK_SLOT_SCOPE = "phase6_slot_test_12";
    process.env.X_SCOPED_STOCK_APPROVED_EXPIRES_AT = new Date(execNow.getTime() + 15 * 60 * 1000).toISOString();

    // 12.2 承認トークン未指定時: 即時拒否
    const res2 = await executeScopedSingleNormalJob(
      {
        jobId: targetJob.id,
        xAccountId: YAMADA_ACCOUNT_ID,
        sourceStockId: stock.id,
        expectedText: EXPECTED_TEST_TEXT,
        allowScopedDispatch: true,
        approvalToken: undefined,
        now: execNow,
        posterAdapter: mockPosterAdapter,
      },
      prisma
    );
    assert.equal(res2.executed, false);
    assert.equal(res2.outcome, "BLOCKED_BY_GATE");
    assert.equal(res2.errorCode, "APPROVAL_TOKEN_REQUIRED");
    assert.equal(writeCalls, 0);

    // 12.3 承認トークン不一致時: 即時拒否
    const res3 = await executeScopedSingleNormalJob(
      {
        jobId: targetJob.id,
        xAccountId: YAMADA_ACCOUNT_ID,
        sourceStockId: stock.id,
        expectedText: EXPECTED_TEST_TEXT,
        allowScopedDispatch: true,
        approvalToken: "wrong_token_abcdef1234567890",
        now: execNow,
        posterAdapter: mockPosterAdapter,
      },
      prisma
    );
    assert.equal(res3.executed, false);
    assert.equal(res3.outcome, "BLOCKED_BY_GATE");
    assert.equal(res3.errorCode, "INVALID_APPROVAL_TOKEN");
    assert.equal(writeCalls, 0);

    // 12.4 承認有効期限切れ時 (15分経過後): 即時拒否
    const expiredNow = new Date(execNow.getTime() + 16 * 60 * 1000);
    const res4 = await executeScopedSingleNormalJob(
      {
        jobId: targetJob.id,
        xAccountId: YAMADA_ACCOUNT_ID,
        sourceStockId: stock.id,
        expectedText: EXPECTED_TEST_TEXT,
        allowScopedDispatch: true,
        approvalToken: testSecretToken,
        now: expiredNow,
        posterAdapter: mockPosterAdapter,
      },
      prisma
    );
    assert.equal(res4.executed, false);
    assert.equal(res4.outcome, "BLOCKED_BY_GATE");
    assert.equal(res4.errorCode, "APPROVAL_EXPIRED");
    assert.equal(writeCalls, 0);

    // 12.5 アカウントID不一致時: 即時拒否
    const res5 = await executeScopedSingleNormalJob(
      {
        jobId: targetJob.id,
        xAccountId: IROIRO_ACCOUNT_ID,
        sourceStockId: stock.id,
        expectedText: EXPECTED_TEST_TEXT,
        allowScopedDispatch: true,
        approvalToken: testSecretToken,
        now: execNow,
        posterAdapter: mockPosterAdapter,
      },
      prisma
    );
    assert.equal(res5.executed, false);
    assert.equal(res5.outcome, "FAILED");
    assert.equal(writeCalls, 0);

    // 12.6 本文ハッシュ不一致時: 即時拒否
    process.env.X_SCOPED_STOCK_APPROVED_TEXT_HASH = computeStockTextHash("承認外の別の本文");
    const res6 = await executeScopedSingleNormalJob(
      {
        jobId: targetJob.id,
        xAccountId: YAMADA_ACCOUNT_ID,
        sourceStockId: stock.id,
        expectedText: EXPECTED_TEST_TEXT,
        allowScopedDispatch: true,
        approvalToken: testSecretToken,
        now: execNow,
        posterAdapter: mockPosterAdapter,
      },
      prisma
    );
    assert.equal(res6.executed, false);
    assert.equal(res6.outcome, "BLOCKED_BY_GATE");
    assert.equal(res6.errorCode, "CONTENT_HASH_MISMATCH");
    assert.equal(writeCalls, 0);

    // 承認ハッシュを正当な値に戻す
    process.env.X_SCOPED_STOCK_APPROVED_TEXT_HASH = computeStockTextHash(EXPECTED_TEST_TEXT);

    // 12.7 正当な承認・条件での初回実行: 成功しPostLogに予約＆結果が記録されること
    const res7 = await executeScopedSingleNormalJob(
      {
        jobId: targetJob.id,
        xAccountId: YAMADA_ACCOUNT_ID,
        sourceStockId: stock.id,
        expectedText: EXPECTED_TEST_TEXT,
        allowScopedDispatch: true,
        approvalToken: testSecretToken,
        now: execNow,
        posterAdapter: mockPosterAdapter,
      },
      prisma
    );
    assert.equal(res7.executed, true);
    assert.equal(res7.outcome, "SUCCESS");
    assert.equal(res7.tweetId, "2113999000000000012");
    assert.equal(res7.writeApiCalls, 1);
    assert.equal(writeCalls, 1);

    // 12.8 同一テスト枠(slotScope)の再利用試行: DB予約により即座に拒否 (Write API 0回)
    const res8 = await executeScopedSingleNormalJob(
      {
        jobId: targetJob.id,
        xAccountId: YAMADA_ACCOUNT_ID,
        sourceStockId: stock.id,
        expectedText: EXPECTED_TEST_TEXT,
        allowScopedDispatch: true,
        approvalToken: testSecretToken,
        now: execNow,
        posterAdapter: mockPosterAdapter,
      },
      prisma
    );
    assert.equal(res8.executed, false);
    assert.equal(res8.outcome, "BLOCKED_BY_GATE");
    assert.equal(res8.errorCode, "TEST_SLOT_ALREADY_USED");
    assert.equal(res8.writeApiCalls, 0);
    assert.equal(writeCalls, 1);

    // 12.9 別slotScopeでも同一approvalToken再利用試行: APPROVAL_ALREADY_USED で拒否 (Write API 0回)
    process.env.X_SCOPED_STOCK_SLOT_SCOPE = "phase6_slot_test_12_new";
    const res9 = await executeScopedSingleNormalJob(
      {
        jobId: targetJob.id,
        xAccountId: YAMADA_ACCOUNT_ID,
        sourceStockId: stock.id,
        expectedText: EXPECTED_TEST_TEXT,
        allowScopedDispatch: true,
        approvalToken: testSecretToken,
        now: execNow,
        posterAdapter: mockPosterAdapter,
      },
      prisma
    );
    assert.equal(res9.executed, false);
    assert.equal(res9.outcome, "BLOCKED_BY_GATE");
    assert.equal(res9.errorCode, "APPROVAL_ALREADY_USED");
    assert.equal(res9.writeApiCalls, 0);
    assert.equal(writeCalls, 1);

    // 12.10 別slotScopeかつ新規トークンでも同一JobId再利用試行: JOB_ALREADY_RESERVED_OR_POSTED で拒否 (Write API 0回)
    const newSecretToken = crypto.randomBytes(32).toString("hex");
    process.env.X_SCOPED_STOCK_APPROVAL_TOKEN = newSecretToken;
    const res10 = await executeScopedSingleNormalJob(
      {
        jobId: targetJob.id,
        xAccountId: YAMADA_ACCOUNT_ID,
        sourceStockId: stock.id,
        expectedText: EXPECTED_TEST_TEXT,
        allowScopedDispatch: true,
        approvalToken: newSecretToken,
        now: execNow,
        posterAdapter: mockPosterAdapter,
      },
      prisma
    );
    assert.equal(res10.executed, false);
    assert.equal(res10.outcome, "BLOCKED_BY_GATE");
    assert.equal(res10.errorCode, "JOB_ALREADY_RESERVED_OR_POSTED");
    assert.equal(res10.writeApiCalls, 0);
    assert.equal(writeCalls, 1);

    // クリーンアップ: キルスイッチと環境変数を安全に戻す
    process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "false";
    delete process.env.X_SCOPED_STOCK_APPROVAL_TOKEN;
    delete process.env.X_SCOPED_STOCK_APPROVED_ACCOUNT_ID;
    delete process.env.X_SCOPED_STOCK_APPROVED_STOCK_ID;
    delete process.env.X_SCOPED_STOCK_APPROVED_JOB_ID;
    delete process.env.X_SCOPED_STOCK_APPROVED_TEXT_HASH;
    delete process.env.X_SCOPED_STOCK_SLOT_SCOPE;
    delete process.env.X_SCOPED_STOCK_APPROVED_EXPIRES_AT;
  });

  // Cleanup after all tests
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
