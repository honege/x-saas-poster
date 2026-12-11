import assert from "node:assert";
import { test, describe } from "node:test";
import { runJobWorkerCycle, TwitterPosterAdapter } from "../src/lib/queue/workerService";
import { JobStatus, JobType } from "../src/lib/queue/types";

describe("停止解除時の一斉投稿防止・バースト制御検証 (staleBurstPrevention.test.ts)", () => {
  const createMockDb = () => {
    const state = {
      xAccounts: [
        {
          id: "acc-stale-test",
          userId: "user-1",
          handle: "@iroiro0029",
          apiKey: "valid_k",
          apiSecret: "valid_s",
          accessToken: "valid_t",
          accessSecret: "valid_as",
          dailyApiLimit: 45,
          dailyPostCount: 0,
          selfReplyMode: "NOTIFY_ONLY",
        },
      ],
      postJobs: [] as any[],
      postLogs: [] as any[],
    };

    const mockPrisma: any = {
      xAccount: {
        findUnique: async ({ where }: any) =>
          state.xAccounts.find((a) => a.id === where.id) || null,
        update: async ({ where, data }: any) => {
          const a = state.xAccounts.find((acc) => acc.id === where.id);
          if (a) Object.assign(a, data);
          return a;
        },
      },
      postJob: {
        create: async ({ data }: any) => {
          const job = {
            id: `job_${Date.now()}_${Math.random()}`,
            ...data,
            attemptCount: 0,
            maxAttempts: data.maxAttempts || 3,
            status: data.status || JobStatus.PENDING,
            createdAt: new Date(),
          };
          state.postJobs.push(job);
          return job;
        },
        findUnique: async ({ where }: any) =>
          state.postJobs.find((j) => j.id === where.id) || null,
        findMany: async ({ where = {}, take }: any) => {
          return state.postJobs
            .filter((j) => {
              if (where.xAccountId && j.xAccountId !== where.xAccountId) return false;
              if (where.jobType && j.jobType !== where.jobType) return false;
              if (typeof where.status === "string" && j.status !== where.status) return false;
              if (where.status?.in && !where.status.in.includes(j.status)) return false;
              if (where.scheduledAt?.lte && new Date(j.scheduledAt).getTime() > new Date(where.scheduledAt.lte).getTime()) return false;
              return true;
            })
            .slice(0, take || undefined);
        },
        update: async ({ where, data }: any) => {
          const item = state.postJobs.find((j) => j.id === where.id);
          if (item) Object.assign(item, data);
          return item;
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
      },
      postLog: {
        findMany: async () => state.postLogs,
        create: async ({ data }: any) => {
          const log = { id: `log_${Date.now()}_${Math.random()}`, ...data, createdAt: new Date() };
          state.postLogs.push(log);
          return log;
        },
      },
      normalPostStock: {
        findUnique: async () => null,
      },
      $transaction: async (cb: any) => cb(mockPrisma),
    };

    return { state, mockPrisma };
  };

  test("Test 1: 60分超過Jobの自動失効: 予約時刻から60分以上経過した滞留Jobは EXPIRED_STALE_JOB で自動失効しX APIを呼ばない", async () => {
    const { state, mockPrisma } = createMockDb();

    let postTweetCalls = 0;
    const mockPoster: TwitterPosterAdapter = {
      postTweet: async () => {
        postTweetCalls++;
        return { success: true, tweetId: "tweet_should_not_exist" };
      },
    };

    const currentTime = new Date("2026-10-16T12:00:00Z");
    const staleScheduledAt = new Date("2026-10-16T10:30:00Z"); // 90分前 (60分超過)

    state.postJobs.push({
      id: "stale-job-90m",
      xAccountId: "acc-stale-test",
      jobType: JobType.NORMAL_POST,
      status: JobStatus.PENDING,
      scheduledAt: staleScheduledAt,
      idempotencyKey: "stale_key_1",
      attemptCount: 0,
      maxAttempts: 3,
      payload: { content: "古い投稿内容", jobType: JobType.NORMAL_POST },
    });

    const result = await runJobWorkerCycle(
      {
        posterAdapter: mockPoster,
        maxJobsToProcess: 5,
        maxStaleJobWindowMs: 60 * 60 * 1000, // 60分上限
        now: currentTime,
      },
      mockPrisma
    );

    assert.strictEqual(postTweetCalls, 0, "60分超過ジョブに対してX APIが呼び出されてはならない");
    assert.strictEqual(result.skippedCount, 1);
    assert.strictEqual(result.jobs[0].errorCode, "EXPIRED_STALE_JOB");

    const updatedJob = state.postJobs.find((j) => j.id === "stale-job-90m");
    assert.strictEqual(updatedJob?.status, JobStatus.FAILED);
    assert.strictEqual(updatedJob?.errorCode, "EXPIRED_STALE_JOB");
    assert.ok(updatedJob?.errorMessage?.includes("自動スキップ"));
  });

  test("Test 2: 60分以内の直近滞留Job: 許容時間内（例: 20分前）のJobは正常に処理される", async () => {
    const { state, mockPrisma } = createMockDb();

    let postTweetCalls = 0;
    const mockPoster: TwitterPosterAdapter = {
      postTweet: async () => {
        postTweetCalls++;
        return { success: true, tweetId: "valid_tweet_20m" };
      },
    };

    const currentTime = new Date("2026-10-16T12:00:00Z");
    const validScheduledAt = new Date("2026-10-16T11:40:00Z"); // 20分前 (60分以内)

    state.postJobs.push({
      id: "valid-job-20m",
      xAccountId: "acc-stale-test",
      jobType: JobType.NORMAL_POST,
      status: JobStatus.PENDING,
      scheduledAt: validScheduledAt,
      idempotencyKey: "valid_key_1",
      attemptCount: 0,
      maxAttempts: 3,
      payload: { content: "有効な投稿内容", jobType: JobType.NORMAL_POST },
    });

    const result = await runJobWorkerCycle(
      {
        posterAdapter: mockPoster,
        maxJobsToProcess: 5,
        maxStaleJobWindowMs: 60 * 60 * 1000,
        now: currentTime,
      },
      mockPrisma
    );

    assert.strictEqual(postTweetCalls, 1, "60分以内の有効なジョブは正常に投稿されること");
    assert.strictEqual(result.successCount, 1);
    assert.strictEqual(result.jobs[0].tweetId, "valid_tweet_20m");
  });

  test("Test 3: 複数Job滞留時の一斉暴発（バースト）完全防止: 過去数日分の未処理ジョブが一斉に失効処理され、X通信は0件", async () => {
    const { state, mockPrisma } = createMockDb();

    let postTweetCalls = 0;
    const mockPoster: TwitterPosterAdapter = {
      postTweet: async () => {
        postTweetCalls++;
        return { success: true, tweetId: "burst_tweet" };
      },
    };

    const currentTime = new Date("2026-10-16T12:00:00Z");

    // 過去の複数の滞留ジョブ (2時間前〜6時間前)
    for (let i = 2; i <= 6; i++) {
      state.postJobs.push({
        id: `stale-job-past-${i}h`,
        xAccountId: "acc-stale-test",
        jobType: JobType.NORMAL_POST,
        status: JobStatus.PENDING,
        scheduledAt: new Date(currentTime.getTime() - i * 60 * 60 * 1000),
        idempotencyKey: `burst_prevent_key_${i}`,
        attemptCount: 0,
        maxAttempts: 3,
        payload: { content: `過去ジョブ ${i}`, jobType: JobType.NORMAL_POST },
      });
    }

    const result = await runJobWorkerCycle(
      {
        posterAdapter: mockPoster,
        maxJobsToProcess: 10,
        maxStaleJobWindowMs: 60 * 60 * 1000,
        now: currentTime,
      },
      mockPrisma
    );

    assert.strictEqual(postTweetCalls, 0, "滞留ジョブの一斉送信による暴発通信はゼロでなければならない");
    assert.strictEqual(result.skippedCount, 5);
    assert.strictEqual(result.successCount, 0);

    for (let i = 2; i <= 6; i++) {
      const j = state.postJobs.find((job) => job.id === `stale-job-past-${i}h`);
      assert.strictEqual(j?.status, JobStatus.FAILED);
      assert.strictEqual(j?.errorCode, "EXPIRED_STALE_JOB");
    }
  });

  test("Test 4: 通信切断・結果不明後の照合再送防止 (RECONCILIATION_REQUIRED & checkRecentPost)", async () => {
    const { state, mockPrisma } = createMockDb();

    let postTweetCalls = 0;
    let checkRecentPostCalls = 0;

    const mockPoster: TwitterPosterAdapter = {
      postTweet: async () => {
        postTweetCalls++;
        return { success: true, tweetId: "should_not_post_again" };
      },
      checkRecentPost: async () => {
        checkRecentPostCalls++;
        // タイムライン確認により、切断前に実は投稿が成功していたことが判明
        return { found: true, tweetId: "already_posted_on_x_123" };
      },
    };

    const currentTime = new Date("2026-10-16T12:00:00Z");

    // 直前に通信切断で結果不明となったジョブ
    state.postJobs.push({
      id: "reconcile-job-1",
      xAccountId: "acc-stale-test",
      jobType: JobType.NORMAL_POST,
      status: JobStatus.PENDING,
      scheduledAt: new Date(currentTime.getTime() - 5 * 60 * 1000), // 5分前
      idempotencyKey: "reconcile_key_1",
      attemptCount: 1,
      maxAttempts: 3,
      errorCode: "RECONCILIATION_REQUIRED",
      errorMessage: "ECONNRESET network disconnect",
      payload: { content: "再照合対象の投稿", jobType: JobType.NORMAL_POST },
    });

    const result = await runJobWorkerCycle(
      {
        posterAdapter: mockPoster,
        maxJobsToProcess: 1,
        now: currentTime,
      },
      mockPrisma
    );

    assert.strictEqual(checkRecentPostCalls, 1, "タイムライン照合が実行されること");
    assert.strictEqual(postTweetCalls, 0, "二重投稿を防ぐため postTweet は実行されないこと");
    assert.strictEqual(result.successCount, 1);
    assert.strictEqual(result.reconciledCount, 1);
    assert.strictEqual(result.jobs[0].tweetId, "already_posted_on_x_123");

    const finishedJob = state.postJobs.find((j) => j.id === "reconcile-job-1");
    assert.strictEqual(finishedJob?.status, JobStatus.COMPLETED);
    assert.strictEqual(finishedJob?.publishedTweetId, "already_posted_on_x_123");
  });

  test("Test 5: 照合上限（3回）到達時の安全自動停止 (MANUAL_VERIFICATION_REQUIRED): 投稿存否不明のままの無限再送を防止", async () => {
    const { state, mockPrisma } = createMockDb();

    let postTweetCalls = 0;
    const mockPoster: TwitterPosterAdapter = {
      postTweet: async () => {
        postTweetCalls++;
        return { success: true, tweetId: "should_not_post" };
      },
      checkRecentPost: async () => {
        // X側の反映遅延で未検出が続く
        return { found: false };
      },
    };

    const currentTime = new Date("2026-10-16T12:00:00Z");

    // 既に2回照合を試行済みのジョブ
    state.postJobs.push({
      id: "reconcile-exhaust-job",
      xAccountId: "acc-stale-test",
      jobType: JobType.NORMAL_POST,
      status: JobStatus.PENDING,
      scheduledAt: new Date(currentTime.getTime() - 10 * 60 * 1000),
      idempotencyKey: "reconcile_exhaust_key",
      attemptCount: 2,
      maxAttempts: 3,
      errorCode: "RECONCILIATION_REQUIRED",
      errorMessage: "再照合待機中",
      payload: {
        content: "照合上限到達ジョブ",
        jobType: JobType.NORMAL_POST,
        extra: { reconciliationAttempts: 2 }, // 3回目に突入
      },
    });

    const result = await runJobWorkerCycle(
      {
        posterAdapter: mockPoster,
        maxJobsToProcess: 1,
        now: currentTime,
      },
      mockPrisma
    );

    assert.strictEqual(postTweetCalls, 0, "二重投稿を避けるためpostTweetは絶対に行わない");
    assert.strictEqual(result.failedCount, 1);
    assert.strictEqual(result.jobs[0].errorCode, "MANUAL_VERIFICATION_REQUIRED");

    const failedJob = state.postJobs.find((j) => j.id === "reconcile-exhaust-job");
    assert.strictEqual(failedJob?.status, JobStatus.FAILED);
    assert.strictEqual(failedJob?.errorCode, "MANUAL_VERIFICATION_REQUIRED");
    assert.ok(failedJob?.errorMessage?.includes("自動再送を停止しました"));
  });
});
