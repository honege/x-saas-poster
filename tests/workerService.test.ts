import assert from "node:assert";
import { test, describe } from "node:test";
import { runJobWorkerCycle, calculateNextRetryTime, TwitterPosterAdapter } from "../src/lib/queue/workerService";
import { JobStatus, JobType } from "../src/lib/queue/types";

describe("X-Driver Phase 2: Job Queue Worker Service Tests", () => {
  // Mock DB factory
  const createMockDb = () => {
    const state = {
      xAccounts: [
        {
          id: "acc-1",
          userId: "user-1",
          handle: "@testuser",
          isActive: true,
          normalPostEnabled: true,
          apiKey: "k1",
          apiSecret: "s1",
          accessToken: "t1",
          accessSecret: "as1",
        },
      ],
      normalPostStocks: [
        { id: "stock-1", xAccountId: "acc-1", content: "Stock content 1", isPosted: false },
        { id: "stock-2", xAccountId: "acc-1", content: "Stock content 2", isPosted: true },
      ],
      postJobs: [] as any[],
      postLogs: [] as any[],
    };

    const mockPrisma: any = {
      xAccount: {
        findUnique: async ({ where }: any) => state.xAccounts.find((a) => a.id === where.id) || null,
      },
      normalPostStock: {
        findUnique: async ({ where }: any) => state.normalPostStocks.find((s) => s.id === where.id) || null,
        update: async ({ where, data }: any) => {
          const item = state.normalPostStocks.find((s) => s.id === where.id);
          if (item) Object.assign(item, data);
          return item;
        },
      },
      postJob: {
        findUnique: async ({ where }: any) => state.postJobs.find((j) => j.id === where.id) || null,
        findMany: async ({ where, take }: any) => {
          return state.postJobs
            .filter((j) => {
              if (where.status && j.status !== where.status) return false;
              if (where.scheduledAt?.lte && j.scheduledAt > where.scheduledAt.lte) return false;
              if (where.lockedAt?.lte && (!j.lockedAt || j.lockedAt > where.lockedAt.lte)) return false;
              return true;
            })
            .slice(0, take || undefined);
        },
        updateMany: async ({ where, data }: any) => {
          let count = 0;
          for (const j of state.postJobs) {
            let match = true;
            if (where.id && j.id !== where.id) match = false;
            if (where.status && j.status !== where.status) match = false;
            if (where.lockedAt?.lte && (!j.lockedAt || j.lockedAt > where.lockedAt.lte)) match = false;
            if (match) {
              Object.assign(j, data);
              count++;
            }
          }
          return { count };
        },
        update: async ({ where, data }: any) => {
          const item = state.postJobs.find((j) => j.id === where.id);
          if (item) Object.assign(item, data);
          return item;
        },
      },
      postLog: {
        create: async ({ data }: any) => {
          const log = { id: `log_${Date.now()}_${Math.random()}`, ...data, createdAt: new Date() };
          state.postLogs.push(log);
          return log;
        },
      },
      $transaction: async (cb: any) => cb(mockPrisma),
    };

    return { state, mockPrisma };
  };

  test("Test 1: PENDINGジョブをWorkerがClaimして正常にCOMPLETEDにし、PostLogとStockを更新する", async () => {
    const { state, mockPrisma } = createMockDb();
    const scheduledAt = new Date(Date.now() - 10000);

    state.postJobs.push({
      id: "job-1",
      xAccountId: "acc-1",
      jobType: JobType.NORMAL_POST,
      status: JobStatus.PENDING,
      scheduledAt,
      idempotencyKey: "idem-1",
      payload: { content: "Test Post 1", xAccountId: "acc-1", jobType: JobType.NORMAL_POST },
      sourceStockId: "stock-1",
      attemptCount: 0,
      maxAttempts: 3,
    });

    const mockAdapter: TwitterPosterAdapter = {
      postTweet: async () => ({ success: true, tweetId: "tweet_12345" }),
    };

    const runResult = await runJobWorkerCycle(
      { maxJobsToProcess: 5, posterAdapter: mockAdapter },
      mockPrisma
    );

    assert.strictEqual(runResult.processedCount, 1);
    assert.strictEqual(runResult.successCount, 1);
    assert.strictEqual(state.postJobs[0].status, JobStatus.COMPLETED);
    assert.strictEqual(state.postJobs[0].publishedTweetId, "tweet_12345");
    assert.strictEqual(state.normalPostStocks[0].isPosted, true);
    assert.strictEqual(state.postLogs.length, 1);
    assert.strictEqual(state.postLogs[0].status, "SUCCESS");
    assert.strictEqual(state.postLogs[0].newPostId, "tweet_12345");
  });

  test("Test 2: 二重投稿防止 - sourceStockIdがすでにisPostedの場合にスキップする", async () => {
    const { state, mockPrisma } = createMockDb();

    state.postJobs.push({
      id: "job-2",
      xAccountId: "acc-1",
      jobType: JobType.NORMAL_POST,
      status: JobStatus.PENDING,
      scheduledAt: new Date(Date.now() - 5000),
      idempotencyKey: "idem-2",
      payload: { content: "Already posted content", xAccountId: "acc-1", jobType: JobType.NORMAL_POST },
      sourceStockId: "stock-2", // isPosted: true
      attemptCount: 0,
      maxAttempts: 3,
    });

    let adapterCalled = false;
    const mockAdapter: TwitterPosterAdapter = {
      postTweet: async () => {
        adapterCalled = true;
        return { success: true, tweetId: "should_not_happen" };
      },
    };

    const runResult = await runJobWorkerCycle(
      { maxJobsToProcess: 5, posterAdapter: mockAdapter },
      mockPrisma
    );

    assert.strictEqual(adapterCalled, false);
    assert.strictEqual(runResult.skippedCount, 1);
    assert.strictEqual(state.postJobs[0].status, JobStatus.COMPLETED);
    assert.strictEqual(state.postJobs[0].publishedTweetId, "ALREADY_POSTED_SKIPPED");
  });

  test("Test 3: 終端エラー（402 PAYMENT_REQUIRED）発生時はリトライせず即座にFAILEDとなりPostLogに記録", async () => {
    const { state, mockPrisma } = createMockDb();

    state.postJobs.push({
      id: "job-3",
      xAccountId: "acc-1",
      jobType: JobType.NORMAL_POST,
      status: JobStatus.PENDING,
      scheduledAt: new Date(Date.now() - 5000),
      idempotencyKey: "idem-3",
      payload: { content: "Fail post", xAccountId: "acc-1", jobType: JobType.NORMAL_POST },
      attemptCount: 0,
      maxAttempts: 3,
    });

    const mockAdapter: TwitterPosterAdapter = {
      postTweet: async () => ({
        success: false,
        error: { errorCode: "PAYMENT_REQUIRED", message: "Credits depleted" },
      }),
    };

    const runResult = await runJobWorkerCycle(
      { maxJobsToProcess: 5, posterAdapter: mockAdapter },
      mockPrisma
    );

    assert.strictEqual(runResult.failedCount, 1);
    assert.strictEqual(runResult.retriedCount, 0);
    assert.strictEqual(state.postJobs[0].status, JobStatus.FAILED);
    assert.strictEqual(state.postJobs[0].errorCode, "PAYMENT_REQUIRED");
    assert.strictEqual(state.postLogs.length, 1);
    assert.strictEqual(state.postLogs[0].status, "FAILED");
  });

  test("Test 4: 一時的通信エラー発生時は指数バックオフで次回リトライ時刻が設定されPENDINGに戻る", async () => {
    const { state, mockPrisma } = createMockDb();

    state.postJobs.push({
      id: "job-4",
      xAccountId: "acc-1",
      jobType: JobType.NORMAL_POST,
      status: JobStatus.PENDING,
      scheduledAt: new Date(Date.now() - 5000),
      idempotencyKey: "idem-4",
      payload: { content: "Transient post", xAccountId: "acc-1", jobType: JobType.NORMAL_POST },
      attemptCount: 0,
      maxAttempts: 3,
    });

    const mockAdapter: TwitterPosterAdapter = {
      postTweet: async () => ({
        success: false,
        error: { errorCode: "NETWORK_TIMEOUT", message: "ETIMEDOUT" },
      }),
    };

    const runResult = await runJobWorkerCycle(
      { maxJobsToProcess: 5, posterAdapter: mockAdapter },
      mockPrisma
    );

    assert.strictEqual(runResult.retriedCount, 1);
    assert.strictEqual(state.postJobs[0].status, JobStatus.PENDING);
    assert.ok(state.postJobs[0].nextRetryAt instanceof Date);
    assert.ok(state.postJobs[0].nextRetryAt > new Date());
  });

  test("Test 5: 指数バックオフ計算ロジック (1回目 5分, 2回目 15分, 3回目 60分)", () => {
    const base = new Date(1700000000000);
    const retry1 = calculateNextRetryTime(1, base);
    const retry2 = calculateNextRetryTime(2, base);
    const retry3 = calculateNextRetryTime(3, base);

    assert.strictEqual((retry1.getTime() - base.getTime()) / 60000, 5);
    assert.strictEqual((retry2.getTime() - base.getTime()) / 60000, 15);
    assert.strictEqual((retry3.getTime() - base.getTime()) / 60000, 60);
  });

  test("Test 6: タイムアウト保護 - 制限時間超過時に未処理ジョブが次回実行へ持ち越される", async () => {
    const { state, mockPrisma } = createMockDb();

    // 2 jobs queued
    state.postJobs.push(
      {
        id: "job-t1",
        xAccountId: "acc-1",
        jobType: JobType.NORMAL_POST,
        status: JobStatus.PENDING,
        scheduledAt: new Date(Date.now() - 10000),
        idempotencyKey: "idem-t1",
        payload: { content: "First slow job", xAccountId: "acc-1", jobType: JobType.NORMAL_POST },
        attemptCount: 0,
        maxAttempts: 3,
      },
      {
        id: "job-t2",
        xAccountId: "acc-1",
        jobType: JobType.NORMAL_POST,
        status: JobStatus.PENDING,
        scheduledAt: new Date(Date.now() - 8000),
        idempotencyKey: "idem-t2",
        payload: { content: "Second job to be skipped by timeout", xAccountId: "acc-1", jobType: JobType.NORMAL_POST },
        attemptCount: 0,
        maxAttempts: 3,
      }
    );

    // Adapter simulates slow network that triggers timeLimit
    const mockAdapter: TwitterPosterAdapter = {
      postTweet: async () => {
        // Sleep 50ms
        await new Promise((r) => setTimeout(r, 50));
        return { success: true, tweetId: "tweet_slow" };
      },
    };

    // Set timeLimit to 20ms so second job will be aborted
    const runResult = await runJobWorkerCycle(
      { maxJobsToProcess: 5, timeLimitMs: 20, posterAdapter: mockAdapter },
      mockPrisma
    );

    assert.strictEqual(runResult.processedCount, 1);
    assert.strictEqual(runResult.timedOut, true);
    assert.strictEqual(state.postJobs[0].status, JobStatus.COMPLETED);
    // Job 2 was released back to PENDING
    assert.strictEqual(state.postJobs[1].status, JobStatus.PENDING);
  });

  test("Test 7: 通信切断（ECONNRESET/ソケット切断）発生時に RECONCILIATION_REQUIRED が設定されリトライ待ちになる", async () => {
    const { state, mockPrisma } = createMockDb();

    state.postJobs.push({
      id: "job-net-1",
      xAccountId: "acc-1",
      jobType: JobType.NORMAL_POST,
      status: JobStatus.PENDING,
      scheduledAt: new Date(Date.now() - 5000),
      idempotencyKey: "idem-net-1",
      payload: { content: "Disconnected post", xAccountId: "acc-1", jobType: JobType.NORMAL_POST },
      attemptCount: 0,
      maxAttempts: 3,
    });

    const mockAdapter: TwitterPosterAdapter = {
      postTweet: async () => ({
        success: false,
        error: { errorCode: "ECONNRESET", message: "read ECONNRESET socket hang up" },
      }),
    };

    const runResult = await runJobWorkerCycle(
      { maxJobsToProcess: 5, posterAdapter: mockAdapter },
      mockPrisma
    );

    assert.strictEqual(runResult.retriedCount, 1);
    assert.strictEqual(state.postJobs[0].status, JobStatus.PENDING);
    assert.strictEqual(state.postJobs[0].errorCode, "RECONCILIATION_REQUIRED");
    assert.ok(state.postJobs[0].errorMessage.includes("照合確認"));
  });

  test("Test 8: RECONCILIATION_REQUIRED ジョブ実行時、checkRecentPostで実投稿が確認された場合は新規投稿せずCOMPLETEDに復旧（二重投稿完全防止）", async () => {
    const { state, mockPrisma } = createMockDb();

    state.postJobs.push({
      id: "job-recon-1",
      xAccountId: "acc-1",
      jobType: JobType.NORMAL_POST,
      status: JobStatus.PENDING,
      scheduledAt: new Date(Date.now() - 5000),
      idempotencyKey: "idem-recon-1",
      payload: { content: "Already landed tweet", xAccountId: "acc-1", jobType: JobType.NORMAL_POST },
      errorCode: "RECONCILIATION_REQUIRED",
      errorMessage: "通信切断またはタイムアウトが発生しました",
      sourceStockId: "stock-1",
      attemptCount: 1,
      maxAttempts: 3,
    });

    let postTweetCalled = false;
    const mockAdapter: TwitterPosterAdapter = {
      postTweet: async () => {
        postTweetCalled = true;
        return { success: true, tweetId: "should_not_be_called" };
      },
      checkRecentPost: async ({ text }) => {
        assert.strictEqual(text, "Already landed tweet");
        return { found: true, tweetId: "tw_reconciled_9999" };
      },
    };

    const runResult = await runJobWorkerCycle(
      { maxJobsToProcess: 5, posterAdapter: mockAdapter },
      mockPrisma
    );

    assert.strictEqual(postTweetCalled, false); // adapter.postTweet must NOT be called
    assert.strictEqual(runResult.successCount, 1);
    assert.strictEqual(runResult.reconciledCount, 1);
    assert.strictEqual(state.postJobs[0].status, JobStatus.COMPLETED);
    assert.strictEqual(state.postJobs[0].publishedTweetId, "tw_reconciled_9999");
    assert.strictEqual(state.normalPostStocks[0].isPosted, true);
    assert.strictEqual(state.postLogs.length, 1);
    assert.strictEqual(state.postLogs[0].newPostId, "tw_reconciled_9999");
  });

  test("Test 9: 予約時刻から60分以上経過した過去ジョブの自動スキップ（再開時の一斉送信・連投防止）", async () => {
    const { state, mockPrisma } = createMockDb();

    // Stale job scheduled 2 hours ago (e.g. accumulated while dispatch switch was OFF)
    state.postJobs.push({
      id: "job-stale-past",
      xAccountId: "acc-1",
      jobType: JobType.NORMAL_POST,
      status: JobStatus.PENDING,
      scheduledAt: new Date(Date.now() - 2 * 60 * 60 * 1000), // 120 minutes ago
      idempotencyKey: "idem-stale-past",
      payload: { content: "Old tweet from 2 hours ago", xAccountId: "acc-1", jobType: JobType.NORMAL_POST },
      sourceStockId: "stock-1",
      attemptCount: 0,
      maxAttempts: 3,
    });

    let postTweetCalled = false;
    const mockAdapter: TwitterPosterAdapter = {
      postTweet: async () => {
        postTweetCalled = true;
        return { success: true, tweetId: "tweet_should_never_post" };
      },
    };

    const runResult = await runJobWorkerCycle(
      { maxJobsToProcess: 5, posterAdapter: mockAdapter },
      mockPrisma
    );

    // Assertions: Must NOT call postTweet
    assert.strictEqual(postTweetCalled, false, "Must NOT call postTweet for stale past job");
    assert.strictEqual(runResult.processedCount, 1);
    assert.strictEqual(runResult.successCount, 0);
    assert.strictEqual(runResult.skippedCount, 1);
    assert.strictEqual(state.postJobs[0].status, JobStatus.FAILED);
    assert.strictEqual(state.postJobs[0].errorCode, "EXPIRED_STALE_JOB");
    assert.strictEqual(state.normalPostStocks[0].isPosted, false, "Source stock must NOT be consumed");
  });
});
