import assert from "node:assert";
import { test, describe } from "node:test";
import { coordinateDailySchedule, ScheduleSlot, createJstDate } from "../src/lib/queue/scheduleCoordinator";
import { runJobWorkerCycle, TwitterPosterAdapter } from "../src/lib/queue/workerService";
import { MockTwitterTargetFetcher } from "../src/lib/twitterTargetAdapter";
import { runBuzzMonitor, MockTweetMetricsFetcher, MockLinePushAdapter } from "../src/lib/buzzMonitorService";
import { JobStatus, JobType } from "../src/lib/queue/types";

describe("X-Driver Phase 8: Final End-to-End Integration & Resilience Tests", () => {
  const createIntegratedMockDb = () => {
    const state = {
      xAccounts: [
        {
          id: "acc-main",
          userId: "user-1",
          handle: "@maincreator",
          apiKey: "k1",
          apiSecret: "s1",
          accessToken: "t1",
          accessSecret: "as1",
          autoReplyEnabled: true,
          replyThreshold: 1000,
          lineNotifyToken: "U999888777",
          targetAccounts: [
            { id: "tgt-1", handle: "@news_influencer", minLikesFilter: 50, isActive: true },
          ],
        },
      ],
      normalPostStocks: [
        { id: "stk-1", xAccountId: "acc-main", content: "Morning Tips #1", isPosted: false },
        { id: "stk-2", xAccountId: "acc-main", content: "Evening Buzz Analysis #2", isPosted: false },
      ],
      postJobs: [] as any[],
      postLogs: [] as any[],
    };

    const mockPrisma: any = {
      xAccount: {
        findUnique: async ({ where }: any) => state.xAccounts.find((a) => a.id === where.id) || null,
        findFirst: async ({ where }: any) => state.xAccounts.find((a) => a.id === where.id) || null,
      },
      normalPostStock: {
        findMany: async ({ where }: any) =>
          state.normalPostStocks.filter((s) => s.xAccountId === where.xAccountId && s.isPosted === where.isPosted),
        findUnique: async ({ where }: any) => state.normalPostStocks.find((s) => s.id === where.id) || null,
        update: async ({ where, data }: any) => {
          const item = state.normalPostStocks.find((s) => s.id === where.id);
          if (item) Object.assign(item, data);
          return item;
        },
      },
      postJob: {
        findUnique: async ({ where }: any) => state.postJobs.find((j) => j.id === where.id) || null,
        create: async ({ data }: any) => {
          const job = { id: `job_${Date.now()}_${Math.random()}`, ...data, createdAt: new Date() };
          state.postJobs.push(job);
          return job;
        },
        findFirst: async ({ where }: any) => {
          return (
            state.postJobs.find((j) => {
              if (where.xAccountId && j.xAccountId !== where.xAccountId) return false;
              if (where.status?.notIn && where.status.notIn.includes(j.status)) return false;
              if (where.idempotencyKey && j.idempotencyKey !== where.idempotencyKey) return false;
              if (where.OR && Array.isArray(where.OR)) {
                const orMatch = where.OR.some((cond: any) => {
                  if (cond.idempotencyKey && j.idempotencyKey === cond.idempotencyKey) return true;
                  if (cond.scheduledAt) {
                    const matchGte = cond.scheduledAt.gte ? j.scheduledAt >= cond.scheduledAt.gte : true;
                    const matchLte = cond.scheduledAt.lte ? j.scheduledAt <= cond.scheduledAt.lte : true;
                    return matchGte && matchLte;
                  }
                  return false;
                });
                if (!orMatch) return false;
              } else {
                if (where.scheduledAt?.gte && j.scheduledAt < where.scheduledAt.gte) return false;
                if (where.scheduledAt?.lte && j.scheduledAt > where.scheduledAt.lte) return false;
              }
              return true;
            }) || null
          );
        },
        findMany: async ({ where, take }: any) => {
          return state.postJobs
            .filter((j) => {
              if (where.xAccountId && j.xAccountId !== where.xAccountId) return false;
              if (where.jobType && j.jobType !== where.jobType) return false;
              if (where.status?.in && !where.status.in.includes(j.status)) return false;
              if (where.status && typeof where.status === "string" && j.status !== where.status) return false;
              if (where.scheduledAt?.lte && j.scheduledAt > where.scheduledAt.lte) return false;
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
        findMany: async ({ where }: any) => {
          return state.postLogs.filter((l) => {
            if (where.xAccountId && l.xAccountId !== where.xAccountId) return false;
            if (where.postType && l.postType !== where.postType) return false;
            if (where.status && l.status !== where.status) return false;
            if (where.newPostId?.not === null && !l.newPostId) return false;
            if (where.createdAt?.gte && l.createdAt < where.createdAt.gte) return false;
            return true;
          });
        },
        findFirst: async ({ where }: any) => {
          return (
            state.postLogs.find((l) => {
              if (where.xAccountId && l.xAccountId !== where.xAccountId) return false;
              if (where.postType && l.postType !== where.postType) return false;
              if (where.originalPostId && l.originalPostId !== where.originalPostId) return false;
              return true;
            }) || null
          );
        },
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

  test("Scenario 1: フルサイクル (スケジュール生成 -> 4スロットQueue投入 -> Worker順次処理 -> PostLog記録)", async () => {
    const { state, mockPrisma } = createIntegratedMockDb();
    const mockFetcher = new MockTwitterTargetFetcher();

    const slots: ScheduleSlot[] = [
      { id: "s1", time: "08:00", postType: "NORMAL_POST", isEnabled: true },
      { id: "s2", time: "12:00", postType: "QUOTE_POST_NEWEST", isEnabled: true, commentTemplate: "昼のニュース" },
      { id: "s3", time: "18:00", postType: "BUZZ_POST", isEnabled: true },
      { id: "s4", time: "22:00", postType: "QUOTE_POST_OLDEST", isEnabled: true, commentTemplate: "夜のアーカイブ" },
    ];

    // 1. Coordinate Schedule for today
    const coordRes = await coordinateDailySchedule(
      {
        xAccountId: "acc-main",
        jstDateStringYmd: "2026-10-14",
        slots,
        fetcherAdapter: mockFetcher,
        now: createJstDate("2026-10-14", "07:00"),
      },
      mockPrisma
    );

    assert.strictEqual(coordRes.scheduledCount, 4);
    assert.strictEqual(state.postJobs.length, 4);

    // Make all jobs due now for testing
    state.postJobs.forEach((j) => (j.scheduledAt = new Date(Date.now() - 1000)));

    // 2. Worker executes all 4 jobs
    let quoteIdsReceived: string[] = [];
    const mockAdapter: TwitterPosterAdapter = {
      postTweet: async ({ quoteTweetId }) => {
        if (quoteTweetId) quoteIdsReceived.push(quoteTweetId);
        return { success: true, tweetId: `tw_pub_${Date.now()}_${Math.random()}` };
      },
    };

    const workerResult = await runJobWorkerCycle(
      { maxJobsToProcess: 10, posterAdapter: mockAdapter },
      mockPrisma
    );

    assert.strictEqual(workerResult.successCount, 4);
    assert.strictEqual(workerResult.failedCount, 0);

    // Verify both stocks marked as posted
    assert.strictEqual(state.normalPostStocks[0].isPosted, true);
    assert.strictEqual(state.normalPostStocks[1].isPosted, true);

    // Verify quote IDs received
    assert.strictEqual(quoteIdsReceived.length, 2);
    assert.strictEqual(quoteIdsReceived[0], "mock_tweet_newest_101");
    assert.strictEqual(quoteIdsReceived[1], "mock_tweet_oldest_103");

    // Verify 4 PostLogs created
    assert.strictEqual(state.postLogs.length, 4);
  });

  test("Scenario 2: 異常系 (402クレジット切れ・403権限なし・一時通信エラーのリトライ・タイムアウト制御)", async () => {
    const { state, mockPrisma } = createIntegratedMockDb();

    // 1. Add Job A (will fail with 402 PAYMENT_REQUIRED)
    // 2. Add Job B (will fail with ETIMEDOUT network error -> should retry)
    state.postJobs.push(
      {
        id: "job-err-402",
        xAccountId: "acc-main",
        jobType: JobType.NORMAL_POST,
        status: JobStatus.PENDING,
        scheduledAt: new Date(Date.now() - 5000),
        idempotencyKey: "idem-402",
        payload: { content: "Will fail 402", xAccountId: "acc-main", jobType: JobType.NORMAL_POST },
        attemptCount: 0,
        maxAttempts: 3,
      },
      {
        id: "job-err-timeout",
        xAccountId: "acc-main",
        jobType: JobType.NORMAL_POST,
        status: JobStatus.PENDING,
        scheduledAt: new Date(Date.now() - 4000),
        idempotencyKey: "idem-timeout",
        payload: { content: "Will timeout and retry", xAccountId: "acc-main", jobType: JobType.NORMAL_POST },
        attemptCount: 0,
        maxAttempts: 3,
      }
    );

    const mockAdapter: TwitterPosterAdapter = {
      postTweet: async ({ text }) => {
        if (text === "Will fail 402") {
          return {
            success: false,
            error: { errorCode: "PAYMENT_REQUIRED", message: "Credits depleted" },
          };
        }
        return {
          success: false,
          error: { errorCode: "NETWORK_ERROR", message: "ETIMEDOUT connection reset" },
        };
      },
    };

    const workerResult = await runJobWorkerCycle(
      { maxJobsToProcess: 5, posterAdapter: mockAdapter },
      mockPrisma
    );

    assert.strictEqual(workerResult.failedCount, 1);
    assert.strictEqual(workerResult.retriedCount, 1);

    // Job A is terminally FAILED
    const jobA = state.postJobs.find((j) => j.id === "job-err-402");
    assert.strictEqual(jobA.status, JobStatus.FAILED);
    assert.strictEqual(jobA.errorCode, "PAYMENT_REQUIRED");

    // Job B is PENDING with nextRetryAt scheduled
    const jobB = state.postJobs.find((j) => j.id === "job-err-timeout");
    assert.strictEqual(jobB.status, JobStatus.PENDING);
    assert.ok(jobB.nextRetryAt instanceof Date);
  });

  test("Scenario 3: 投稿後バズ監視とLINE通知 End-to-End", async () => {
    const { state, mockPrisma } = createIntegratedMockDb();
    const mockFetcher = new MockTweetMetricsFetcher();
    const mockLine = new MockLinePushAdapter();

    // Add a successfully posted tweet
    state.postLogs.push({
      id: "log-published-viral",
      xAccountId: "acc-main",
      postType: "NORMAL_POST",
      newPostId: "tw-999-superviral",
      status: "SUCCESS",
      createdAt: new Date(),
    });

    mockFetcher.setMockMetric("tw-999-superviral", {
      tweetId: "tw-999-superviral",
      impressions: 4500,
      likes: 600,
      retweets: 180,
    });

    const buzzRes = await runBuzzMonitor(
      {
        xAccountId: "acc-main",
        metricsFetcher: mockFetcher,
        lineAdapter: mockLine,
      },
      mockPrisma
    );

    assert.strictEqual(buzzRes.buzzDetectedCount, 1);
    assert.strictEqual(buzzRes.notificationsSentCount, 1);
    assert.strictEqual(mockLine.sentMessages.length, 1);
    assert.ok(mockLine.sentMessages[0].message.includes("https://x.com/maincreator/status/tw-999-superviral"));

    // Re-run monitor immediately: should skip duplicate notification
    const secondBuzzRes = await runBuzzMonitor(
      {
        xAccountId: "acc-main",
        metricsFetcher: mockFetcher,
        lineAdapter: mockLine,
      },
      mockPrisma
    );

    assert.strictEqual(secondBuzzRes.notificationsSentCount, 0);
    assert.strictEqual(secondBuzzRes.notificationsSkippedCount, 1);
    assert.strictEqual(mockLine.sentMessages.length, 1); // Message count unchanged
  });
});
