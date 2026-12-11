import test from "node:test";
import assert from "node:assert/strict";
import { JobStatus, JobType, PostJob } from "@prisma/client";
import {
  X_API_PRICING,
  estimateBuzzMonitoringCost,
  estimateQuotePostCost,
} from "../src/lib/xApiPricing";
import {
  enqueueBuzzMeasurementJobs,
  processBuzzMeasurementJob,
  MockTweetMetricsFetcher,
  MockLinePushAdapter,
} from "../src/lib/buzzMonitorService";
import {
  resolveQuoteTargetAtRuntime,
  enqueueQuotePost,
} from "../src/lib/queue/quotePostEnqueuer";
import {
  runJobWorkerCycle,
  TwitterPosterAdapter,
} from "../src/lib/queue/workerService";
import {
  MockTwitterTargetFetcher,
  TargetTweetItem,
} from "../src/lib/twitterTargetAdapter";
import { encryptSecret } from "../src/lib/crypto";

test("X-Driver Phase 15: Precision Timing, Buzz Jobs & Runtime Quote Resolution Suite", async (t) => {
  // Shared mock state
  const mockState = {
    accounts: [
      {
        id: "acc_p15_01",
        userId: "user_p15",
        handle: "@precision_user",
        apiKey: encryptSecret("mock-api-key"),
        apiSecret: encryptSecret("mock-api-secret"),
        accessToken: encryptSecret("mock-access-token"),
        accessSecret: encryptSecret("mock-access-secret"),
        autoReplyEnabled: true,
        replyThreshold: 1000,
        normalPostReplyDelay: 5,
        lineNotifyToken: "U_phase15_line_token",
        targetAccounts: [
          {
            id: "tgt_p15_1",
            xAccountId: "acc_p15_01",
            handle: "@tech_lead",
            xUserId: "user_tech_lead_999",
            minLikesFilter: 10,
            isActive: true,
          },
        ],
      },
    ],
    postJobs: [] as any[],
    postLogs: [] as any[],
    targetAccounts: [] as any[],
    targetTweetStocks: [] as any[],
  };

  const mockPrisma: any = {
    xAccount: {
      findUnique: async ({ where, include }: any) => {
        const acc = mockState.accounts.find((a) => a.id === where.id);
        if (!acc) return null;
        if (include?.targetAccounts) {
          return { ...acc, targetAccounts: acc.targetAccounts };
        }
        return acc;
      },
      findMany: async () => mockState.accounts,
    },
    targetAccount: {
      findMany: async ({ where }: any) => {
        const acc = mockState.accounts.find((a) => a.id === where?.xAccountId);
        return acc?.targetAccounts || [];
      },
      update: async ({ where, data }: any) => {
        for (const acc of mockState.accounts) {
          const t = acc.targetAccounts.find((x: any) => x.id === where.id);
          if (t) Object.assign(t, data);
        }
        return {};
      },
    },
    postJob: {
      create: async ({ data }: any) => {
        if (data.idempotencyKey && mockState.postJobs.some((j) => j.idempotencyKey === data.idempotencyKey)) {
          const err: any = new Error("Unique constraint failed on the fields: (`idempotencyKey`)");
          err.code = "P2002";
          throw err;
        }
        const j = {
          id: `job_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          status: JobStatus.PENDING,
          attemptCount: 0,
          maxAttempts: 3,
          createdAt: new Date(),
          ...data,
        };
        mockState.postJobs.push(j);
        return j;
      },
      findUnique: async ({ where }: any) => {
        return mockState.postJobs.find((j) => j.id === where.id) || null;
      },
      findFirst: async ({ where }: any) => {
        return (
          mockState.postJobs.find((j) => {
            if (where.xAccountId && j.xAccountId !== where.xAccountId) return false;
            if (where.id && j.id !== where.id) return false;
            if (where.idempotencyKey && j.idempotencyKey !== where.idempotencyKey) return false;
            if (where.status?.in && !where.status.in.includes(j.status)) return false;
            if (where.scheduledAt?.lte && j.scheduledAt > where.scheduledAt.lte) return false;
            return true;
          }) || null
        );
      },
      findMany: async ({ where, take }: any) => {
        return mockState.postJobs
          .filter((j) => {
            if (where?.xAccountId && j.xAccountId !== where.xAccountId) return false;
            if (where?.jobType && j.jobType !== where.jobType) return false;
            if (where?.status?.in && !where.status.in.includes(j.status)) return false;
            if (where?.status && typeof where.status === "string" && j.status !== where.status) return false;
            if (where?.scheduledAt?.lte && j.scheduledAt > where.scheduledAt.lte) return false;
            if (where?.id?.not && j.id === where.id.not) return false;
            return true;
          })
          .slice(0, take || undefined);
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const j of mockState.postJobs) {
          let match = true;
          if (where?.id && j.id !== where.id) match = false;
          if (where?.id?.in && !where.id.in.includes(j.id)) match = false;
          if (where?.status && typeof where.status === "string" && j.status !== where.status) match = false;
          if (where?.status?.in && !where.status.in.includes(j.status)) match = false;
          if (match) {
            Object.assign(j, data);
            count++;
          }
        }
        return { count };
      },
      update: async ({ where, data }: any) => {
        const j = mockState.postJobs.find((x) => x.id === where.id);
        if (j) Object.assign(j, data);
        return j;
      },
    },
    $transaction: async (cb: any) => {
      if (typeof cb === "function") {
        return cb(mockPrisma);
      }
      return Promise.all(cb);
    },
    postLog: {
      findMany: async ({ where }: any) => {
        return mockState.postLogs.filter((l) => {
          if (where?.xAccountId && l.xAccountId !== where.xAccountId) return false;
          if (where?.postType && l.postType !== where.postType) return false;
          if (where?.status && l.status !== where.status) return false;
          if (where?.originalPostId?.not === null && !l.originalPostId) return false;
          return true;
        });
      },
      findFirst: async ({ where }: any) => {
        return (
          mockState.postLogs.find((l) => {
            if (where.xAccountId && l.xAccountId !== where.xAccountId) return false;
            if (where.postType && l.postType !== where.postType) return false;
            if (where.originalPostId && l.originalPostId !== where.originalPostId) return false;
            if (where.status && l.status !== where.status) return false;
            return true;
          }) || null
        );
      },
      create: async ({ data }: any) => {
        const l = {
          id: `log_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          createdAt: new Date(),
          ...data,
        };
        mockState.postLogs.push(l);
        return l;
      },
      update: async ({ where, data }: any) => {
        const l = mockState.postLogs.find((x) => x.id === where.id);
        if (l) Object.assign(l, data);
        return l;
      },
    },
    targetTweetStock: {
      findMany: async () => [],
    },
    normalPostStock: {
      update: async () => ({}),
    },
  };

  // ------------------------------------------------------------------
  // 1. Owned Reads 料金修正・試算の検証
  // ------------------------------------------------------------------
  await t.test("1. Owned Reads料金 ($0.001) と通常単価 ($0.005) の試算・判定の検証", async () => {
    assert.equal(X_API_PRICING.OWNED_TWEET_READ_PER_ITEM_USD, 0.001, "Owned Reads must be exactly $0.001");
    assert.equal(X_API_PRICING.TWEET_READ_PER_ITEM_USD, 0.005, "Standard Other Reads must be $0.005");
    assert.equal(X_API_PRICING.BUZZ_BATCH_MAX_COST_OWNED_USD, 0.020, "20 items owned reads max cost must be $0.020");
    assert.equal(X_API_PRICING.BUZZ_BATCH_MAX_COST_USD, 0.100, "20 items fallback max cost must be $0.100");

    // Cost estimator check
    const ownedCost = estimateBuzzMonitoringCost(20, true);
    assert.equal(ownedCost.estimatedUsd, 0.020);
    assert.equal(ownedCost.rateType, "OWNED");

    const fallbackCost = estimateBuzzMonitoringCost(20, false);
    assert.equal(fallbackCost.estimatedUsd, 0.100);
    assert.equal(fallbackCost.rateType, "STANDARD");

    // Separated Quote costs check
    const quoteCost = estimateQuotePostCost(5, false);
    assert.equal(quoteCost.readCostUsd, 0.025); // 5 * $0.005
    assert.equal(quoteCost.writeCostUsd, 0.015);
    assert.equal(quoteCost.totalCostUsd, 0.040);
  });

  // ------------------------------------------------------------------
  // 2. 実投稿成功時刻を基準とした個別測定Job生成と冪等性
  // ------------------------------------------------------------------
  await t.test("2. 実投稿成功時刻基準の個別測定Job生成 (1分/5分/15分) とスロット冪等性", async () => {
    const publishedAt = new Date("2026-10-15T08:00:00.000Z");
    const tweetId = "tweet_success_101";

    const res = await enqueueBuzzMeasurementJobs(
      {
        xAccountId: "acc_p15_01",
        publishedTweetId: tweetId,
        publishedAt,
        timingsMinutes: [1, 5, 15],
        threshold: 1000,
      },
      mockPrisma
    );

    assert.equal(res.enqueuedCount, 3, "Must enqueue exactly 3 measurement jobs");
    assert.equal(mockState.postJobs.length, 3);

    // Verify scheduledAt of each job
    const job1m = mockState.postJobs.find((j) => j.idempotencyKey.endsWith(":1"));
    const job5m = mockState.postJobs.find((j) => j.idempotencyKey.endsWith(":5"));
    const job15m = mockState.postJobs.find((j) => j.idempotencyKey.endsWith(":15"));

    assert.ok(job1m && job5m && job15m);
    assert.equal(job1m.scheduledAt.getTime(), publishedAt.getTime() + 1 * 60 * 1000);
    assert.equal(job5m.scheduledAt.getTime(), publishedAt.getTime() + 5 * 60 * 1000);
    assert.equal(job15m.scheduledAt.getTime(), publishedAt.getTime() + 15 * 60 * 1000);

    // Duplicate creation attempt: must NOT duplicate!
    const dupRes = await enqueueBuzzMeasurementJobs(
      {
        xAccountId: "acc_p15_01",
        publishedTweetId: tweetId,
        publishedAt,
        timingsMinutes: [1, 5, 15],
      },
      mockPrisma
    );
    // Since mockPrisma catches duplicate idempotencyKey or returns 0 new
    assert.equal(mockState.postJobs.length, 3, "Duplicate measurement jobs must not be created");
  });

  // ------------------------------------------------------------------
  // 3. 設定時刻のみ測定実行 & 監視終了時間 (24h) 超過時の不要取得停止
  // ------------------------------------------------------------------
  await t.test("3. 設定時刻のみ測定実行 & 監視終了時間超過時の安全停止 (API呼出ゼロ)", async () => {
    const job1m = mockState.postJobs.find((j) => j.idempotencyKey.endsWith(":1"))!;
    const metricsFetcher = new MockTweetMetricsFetcher();
    const lineAdapter = new MockLinePushAdapter();

    metricsFetcher.setMockMetric("tweet_success_101", {
      tweetId: "tweet_success_101",
      impressions: 500, // Below 1000
      likes: 20,
      retweets: 2,
    });

    // Case A: Normal timing execution (1 minute later + small cron tick delay)
    const cronTickNow = new Date("2026-10-15T08:01:15.000Z"); // 15 seconds cron tick delay
    const measureRes1 = await processBuzzMeasurementJob(
      {
        job: job1m,
        account: mockState.accounts[0],
        now: cronTickNow,
        metricsFetcher,
        lineAdapter,
      },
      mockPrisma
    );

    assert.equal(measureRes1.status, "BELOW_THRESHOLD");
    assert.equal(measureRes1.costUsd, 0.001, "Owned reads rate must be $0.001");
    assert.equal(lineAdapter.sentMessages.length, 0, "No notification below threshold");

    // Case B: Window Expired (>24 hours)
    const job15m = mockState.postJobs.find((j) => j.idempotencyKey.endsWith(":15"))!;
    const expiredNow = new Date("2026-10-16T09:00:00.000Z"); // 25 hours later
    const measureExpired = await processBuzzMeasurementJob(
      {
        job: job15m,
        account: mockState.accounts[0],
        now: expiredNow,
        metricsFetcher,
        lineAdapter,
      },
      mockPrisma
    );

    assert.equal(measureExpired.status, "EXPIRED");
    assert.equal(measureExpired.costUsd, 0, "Zero API cost when window expired");
  });

  // ------------------------------------------------------------------
  // 4. メトリクス取得失敗時の安全な再試行 (指数バックオフ)
  // ------------------------------------------------------------------
  await t.test("4. メトリクス取得失敗時の安全な再試行 (Worker retry)", async () => {
    const job5m = mockState.postJobs.find((j) => j.idempotencyKey.endsWith(":5"))!;
    class FailingFetcher extends MockTweetMetricsFetcher {
      async fetchTweetMetrics(): Promise<any> {
        throw new Error("X API connection timeout (ETIMEDOUT)");
      }
    }

    const failRes = await processBuzzMeasurementJob(
      {
        job: job5m,
        account: mockState.accounts[0],
        now: new Date("2026-10-15T08:05:00.000Z"),
        metricsFetcher: new FailingFetcher(),
      },
      mockPrisma
    );

    assert.equal(failRes.status, "FETCH_FAILED");
    assert.equal(failRes.success, false);
    assert.ok(failRes.error?.includes("ETIMEDOUT"));
  });

  // ------------------------------------------------------------------
  // 5. 条件達成時のLINE通知 & 二重通知の完全防止
  // ------------------------------------------------------------------
  await t.test("5. 条件達成時のLINE通知 & 二重通知防止 (ALREADY_NOTIFIED)", async () => {
    const job5m = mockState.postJobs.find((j) => j.idempotencyKey.endsWith(":5"))!;
    const metricsFetcher = new MockTweetMetricsFetcher();
    const lineAdapter = new MockLinePushAdapter();

    metricsFetcher.setMockMetric("tweet_success_101", {
      tweetId: "tweet_success_101",
      impressions: 3500, // Buzz!
      likes: 250,
      retweets: 45,
    });

    const successRes = await processBuzzMeasurementJob(
      {
        job: job5m,
        account: mockState.accounts[0],
        now: new Date("2026-10-15T08:05:30.000Z"),
        metricsFetcher,
        lineAdapter,
      },
      mockPrisma
    );

    assert.equal(successRes.status, "NOTIFIED");
    assert.equal(lineAdapter.sentMessages.length, 1);
    assert.ok(lineAdapter.sentMessages[0].message.includes("3500"));

    // Verify PostLog record created
    const log = mockState.postLogs.find(
      (l) => l.postType === "BUZZ_NOTIFICATION" && l.originalPostId === "tweet_success_101"
    );
    assert.ok(log);

    // Immediate second check: must be skipped as ALREADY_NOTIFIED without calling API
    const secondCheck = await processBuzzMeasurementJob(
      {
        job: job5m,
        account: mockState.accounts[0],
        now: new Date("2026-10-15T08:06:00.000Z"),
        metricsFetcher,
        lineAdapter,
      },
      mockPrisma
    );

    assert.equal(secondCheck.status, "ALREADY_NOTIFIED");
    assert.equal(secondCheck.costUsd, 0, "Zero API cost when already notified");
    assert.equal(lineAdapter.sentMessages.length, 1, "Must not send second LINE message");
  });

  // ------------------------------------------------------------------
  // 6. LINE通知直前の先行PostLog記録によるWorkerクラッシュ時の二重通知防止検証
  // ------------------------------------------------------------------
  await t.test("6. LINE通知送信直前PostLog先行記録によるWorkerクラッシュ時の二重通知完全排除", async () => {
    const crashTestTweetId = "tweet_crash_test_999";
    const lineAdapter = new MockLinePushAdapter();
    const metricsFetcher = new MockTweetMetricsFetcher();

    metricsFetcher.setMockMetric(crashTestTweetId, {
      tweetId: crashTestTweetId,
      impressions: 4200,
      likes: 300,
      retweets: 50,
    });

    // Simulate scenario: Pre-dispatch PostLog record exists (as created before dispatch)
    mockState.postLogs.push({
      id: "log_predispatch_crash",
      xAccountId: "acc_p15_01",
      postType: "BUZZ_NOTIFICATION",
      originalPostId: crashTestTweetId,
      status: "SUCCESS",
    });

    // Simulate Worker restarting or retrying after crash
    const fakeJob: any = {
      id: "job_crash_retry",
      xAccountId: "acc_p15_01",
      jobType: JobType.BUZZ_REPLY,
      status: JobStatus.PENDING,
      scheduledAt: new Date(),
      payload: {
        targetTweetId: crashTestTweetId,
        extra: {
          isBuzzMeasurement: true,
          timingMinutes: 5,
          publishedAt: new Date().toISOString(),
          threshold: 1000,
        },
      },
    };

    const retryRes = await processBuzzMeasurementJob(
      {
        job: fakeJob,
        account: mockState.accounts[0],
        now: new Date(),
        metricsFetcher,
        lineAdapter,
      },
      mockPrisma
    );

    assert.equal(retryRes.status, "ALREADY_NOTIFIED");
    assert.equal(lineAdapter.sentMessages.length, 0, "Zero duplicate messages sent even after worker restart!");
  });

  // ------------------------------------------------------------------
  // 7. 引用投稿の実行時刻直前取得 (resolveQuoteTargetAtRuntime)
  // ------------------------------------------------------------------
  await t.test("7. 引用投稿の実行時刻直前取得 (resolveQuoteTargetAtRuntime) 完全検証", async () => {
    const targetFetcher = new MockTwitterTargetFetcher();
    targetFetcher.setMockTweets("tech_lead", [
      {
        id: "tweet_tl_10",
        authorHandle: "@tech_lead",
        text: "Newest breaking architecture update",
        createdAt: "2026-10-15T11:55:00.000Z", // Fresh!
        likeCount: 50,
      },
      {
        id: "tweet_tl_09",
        authorHandle: "@tech_lead",
        text: "Earlier morning post",
        createdAt: "2026-10-15T08:00:00.000Z",
        likeCount: 30,
      },
    ]);

    // Step A: Enqueue Quote Post with resolveAtRuntime: true (deferred resolution)
    // Clear out uncompleted leftover jobs from earlier measurement subtests to isolate this worker cycle
    mockState.postJobs = mockState.postJobs.filter((j) => j.status === JobStatus.COMPLETED);

    const enqRes = await enqueueQuotePost(
      {
        xAccountId: "acc_p15_01",
        scheduledAt: new Date("2026-10-15T12:00:00.000Z"),
        order: "NEWEST",
        commentText: "必見です！",
        resolveAtRuntime: true,
      },
      mockPrisma
    );

    assert.equal(enqRes.success, true);
    assert.ok(enqRes.job);
    const payload = enqRes.job.payload as any;
    assert.equal(payload.resolveAtRuntime, true);
    assert.equal(payload.targetTweetId, undefined, "targetTweetId must be undefined at enqueue time");

    // Step B: Worker claims the job and executes resolveQuoteTargetAtRuntime right before posting
    const runtimeRes = await resolveQuoteTargetAtRuntime(
      {
        jobId: enqRes.job.id,
        xAccountId: "acc_p15_01",
        order: "NEWEST",
        fetcherAdapter: targetFetcher,
      },
      mockPrisma
    );

    assert.equal(runtimeRes.success, true);
    assert.equal(runtimeRes.selectedTweet?.id, "tweet_tl_10", "Must select the newest tweet at runtime");
    assert.equal(runtimeRes.readCostUsd, 0.010, "2 tweets fetched = 2 * $0.005 = $0.010");

    // Step C: Run Worker cycle to process this quote job with mock poster adapter
    let postedPayload: any = null;
    const customPoster: TwitterPosterAdapter = {
      postTweet: async (params) => {
        postedPayload = params;
        return { success: true, tweetId: "tw_quote_published_888" };
      },
    };

    // Make job due
    enqRes.job.scheduledAt = new Date(Date.now() - 1000);

    const workerRes = await runJobWorkerCycle(
      {
        now: new Date(),
        posterAdapter: customPoster,
        targetFetcher,
      },
      mockPrisma
    );

    assert.equal(workerRes.successCount, 1);
    assert.equal(postedPayload?.quoteTweetId, "tweet_tl_10", "Worker must quote the runtime-resolved newest tweet");

    // Step D: Verify frozen snapshot (re-selection prohibited)
    const executedJob = mockState.postJobs.find((j) => j.id === enqRes.job!.id);
    assert.equal(executedJob.payload.resolveAtRuntime, false, "Must be frozen to false");
    assert.equal(executedJob.payload.targetTweetId, "tweet_tl_10", "Must preserve frozen tweet ID");
    assert.equal(executedJob.payload.extra.readCostUsd, 0.010);
    assert.equal(executedJob.payload.extra.writeCostUsd, 0.015);

    // Step E: Verify PostLog contains separated cost note
    const quoteLog = mockState.postLogs.find((l) => l.newPostId === "tw_quote_published_888");
    assert.ok(quoteLog);
    assert.ok(quoteLog.replyContent?.includes("read:$0.01"));
    assert.ok(quoteLog.replyContent?.includes("write:$0.015"));
  });

  // ------------------------------------------------------------------
  // 8. 引用直前取得API障害時の安全なスキップ検証 (投稿API不呼出)
  // ------------------------------------------------------------------
  await t.test("8. 引用直前取得API障害時の安全なスキップ (投稿API不呼出 & 費用ゼロ)", async () => {
    class FailingTargetFetcher extends MockTwitterTargetFetcher {
      async fetchTargetTweets(): Promise<TargetTweetItem[]> {
        throw new Error("X API target fetch error 503 Service Unavailable");
      }
    }

    // Create a job needing runtime resolution
    const failJob = await mockPrisma.postJob.create({
      data: {
        xAccountId: "acc_p15_01",
        jobType: JobType.QUOTE_POST,
        status: JobStatus.PENDING,
        scheduledAt: new Date(Date.now() - 1000),
        idempotencyKey: "fail_runtime_quote_key",
        payload: {
          content: "失敗テスト",
          resolveAtRuntime: true,
          jobType: JobType.QUOTE_POST,
          xAccountId: "acc_p15_01",
        },
      },
    });

    let postTweetCalled = false;
    const guardedPoster: TwitterPosterAdapter = {
      postTweet: async () => {
        postTweetCalled = true;
        return { success: true };
      },
    };

    const workerFailRes = await runJobWorkerCycle(
      {
        now: new Date(),
        posterAdapter: guardedPoster,
        targetFetcher: new FailingTargetFetcher(),
      },
      mockPrisma
    );

    assert.equal(workerFailRes.skippedCount, 1, "Must safely skip job on target fetch failure");
    assert.equal(postTweetCalled, false, "postTweet API must NEVER be called if target fetch failed!");

    const skippedJob = mockState.postJobs.find((j) => j.id === failJob.id);
    assert.equal(skippedJob.errorCode, "TARGET_FETCH_SKIPPED");
  });
});
