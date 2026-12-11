import assert from "node:assert";
import { test, describe } from "node:test";
import { enqueueQuotePost } from "../src/lib/queue/quotePostEnqueuer";
import { runJobWorkerCycle, TwitterPosterAdapter } from "../src/lib/queue/workerService";
import { TwitterTargetFetcherAdapter, TargetTweetItem } from "../src/lib/twitterTargetAdapter";
import { JobStatus, JobType } from "../src/lib/queue/types";
import { X_API_PRICING, estimateQuotePostCost } from "../src/lib/xApiPricing";

describe("引用投稿の最終包括モック検証 (quotePostComprehensiveMock.test.ts)", () => {
  const createMockDb = () => {
    const state = {
      xAccounts: [
        {
          id: "acc-comprehensive",
          userId: "user-1",
          handle: "@iroiro0029",
          apiKey: "valid_api_key",
          apiSecret: "valid_api_secret",
          accessToken: "valid_access_token",
          accessSecret: "valid_access_secret",
          dailyApiLimit: 45,
          dailyPostCount: 0,
          selfReplyMode: "NOTIFY_ONLY",
          targetAccounts: [
            { id: "tgt-1", handle: "@influencerA", minLikesFilter: 100, isActive: true, xUserId: "user_id_A" },
            { id: "tgt-2", handle: "@influencerB", minLikesFilter: 50, isActive: true, xUserId: "user_id_B" },
          ],
        },
      ],
      targetTweetStocks: [] as any[],
      commentStocks: [
        { id: "cs-comp-1", xAccountId: "acc-comprehensive", content: "包括モック用コメント #01", isActive: true },
      ] as any[],
      postJobs: [] as any[],
      postLogs: [] as any[],
    };

    const mockPrisma: any = {
      commentStock: {
        findMany: async ({ where }: any) =>
          state.commentStocks.filter((c: any) => {
            if (where.xAccountId && c.xAccountId !== where.xAccountId) return false;
            if (where.isActive !== undefined && c.isActive !== where.isActive) return false;
            return true;
          }),
      },
      xAccount: {
        findUnique: async ({ where }: any) =>
          state.xAccounts.find((a) => a.id === where.id) || null,
        update: async ({ where, data }: any) => {
          const a = state.xAccounts.find((acc) => acc.id === where.id);
          if (a) Object.assign(a, data);
          return a;
        },
      },
      targetAccount: {
        update: async ({ where, data }: any) => {
          for (const acc of state.xAccounts) {
            const tgt = acc.targetAccounts.find((t: any) => t.id === where.id);
            if (tgt) {
              Object.assign(tgt, data);
              return tgt;
            }
          }
          return null;
        },
      },
      targetTweetStock: {
        findMany: async ({ where, orderBy, take }: any) => {
          return state.targetTweetStocks
            .filter((s) => {
              if (where.xAccountId && s.xAccountId !== where.xAccountId) return false;
              if (where.targetHandle && s.targetHandle !== where.targetHandle) return false;
              if (where.isQuoted !== undefined && s.isQuoted !== where.isQuoted) return false;
              return true;
            })
            .slice(0, take || undefined);
        },
      },
      postJob: {
        create: async ({ data }: any) => {
          // Check uniqueness of idempotencyKey
          if (state.postJobs.some((j) => j.idempotencyKey === data.idempotencyKey)) {
            const err: any = new Error("Unique constraint failed on PostJob_idempotencyKey_key");
            err.code = "P2002";
            throw err;
          }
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
        findMany: async ({ where = {} }: any) => {
          return state.postLogs.filter((l) => {
            if (where.xAccountId && l.xAccountId !== where.xAccountId) return false;
            if (where.postType && l.postType !== where.postType) return false;
            if (where.status && l.status !== where.status) return false;
            return true;
          });
        },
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

  test("Test 1: 複数ターゲットアカウントからの候補選択とハンドル指定オーバーライド", async () => {
    const { mockPrisma } = createMockDb();

    const mockFetcher: TwitterTargetFetcherAdapter = {
      fetchTargetTweets: async (params) => {
        return [
          {
            id: "tweet_from_override",
            text: "特定アカウントからのツイート",
            authorHandle: params.handle,
            createdAt: new Date().toISOString(),
            likeCount: 150,
          },
        ];
      },
    };

    const res = await enqueueQuotePost(
      {
        xAccountId: "acc-comprehensive",
        scheduledAt: new Date(),
        targetAccountHandleOverride: "@influencerB",
        fetcherAdapter: mockFetcher,
      },
      mockPrisma
    );

    assert.strictEqual(res.success, true);
    assert.strictEqual(res.targetHandle, "@influencerB");
    assert.strictEqual((res.job?.payload as any)?.targetTweetId, "tweet_from_override");
  });

  test("Test 2: 並び順制御: NEWEST, OLDEST (直近最古), HISTORICAL_OLDEST (過去蓄積最古)", async () => {
    const { state, mockPrisma } = createMockDb();

    const candidateTweets: TargetTweetItem[] = [
      { id: "tweet_1_old", text: "直近取得最古", authorHandle: "@influencerA", createdAt: "2026-10-10T10:00:00Z", likeCount: 200 },
      { id: "tweet_2_mid", text: "直近中間", authorHandle: "@influencerA", createdAt: "2026-10-12T10:00:00Z", likeCount: 300 },
      { id: "tweet_3_new", text: "直近最新", authorHandle: "@influencerA", createdAt: "2026-10-15T10:00:00Z", likeCount: 400 },
    ];

    const mockFetcher: TwitterTargetFetcherAdapter = {
      fetchTargetTweets: async () => candidateTweets,
    };

    // A. NEWEST
    const resNew = await enqueueQuotePost(
      {
        xAccountId: "acc-comprehensive",
        scheduledAt: new Date("2026-10-16T10:00:00Z"),
        order: "NEWEST",
        fetcherAdapter: mockFetcher,
        customIdempotencyKey: "key_newest",
      },
      mockPrisma
    );
    assert.strictEqual(resNew.success, true);
    assert.strictEqual((resNew.job?.payload as any)?.targetTweetId, "tweet_3_new");

    // B. OLDEST (直近取得分の中の最古)
    const resOld = await enqueueQuotePost(
      {
        xAccountId: "acc-comprehensive",
        scheduledAt: new Date("2026-10-16T11:00:00Z"),
        order: "OLDEST",
        fetcherAdapter: mockFetcher,
        customIdempotencyKey: "key_oldest",
      },
      mockPrisma
    );
    assert.strictEqual(resOld.success, true);
    assert.strictEqual((resOld.job?.payload as any)?.targetTweetId, "tweet_1_old");

    // C. HISTORICAL_OLDEST (DBのtargetTweetStock蓄積から最古を選択)
    state.targetTweetStocks.push({
      id: "stock-1",
      xAccountId: "acc-comprehensive",
      targetHandle: "@influencerA",
      tweetId: "tweet_historical_1",
      text: "過去の蓄積ツイート",
      isQuoted: false,
      createdAt: new Date("2026-09-01T00:00:00Z"),
    });

    const resHist = await enqueueQuotePost(
      {
        xAccountId: "acc-comprehensive",
        scheduledAt: new Date("2026-10-16T12:00:00Z"),
        order: "HISTORICAL_OLDEST",
        targetAccountHandleOverride: "@influencerA",
        fetcherAdapter: mockFetcher,
        customIdempotencyKey: "key_hist_oldest",
      },
      mockPrisma
    );
    assert.strictEqual(resHist.success, true);
    assert.strictEqual((resHist.job?.payload as any)?.targetTweetId, "tweet_historical_1");
  });

  test("Test 3: 重複引用防止: 過去に成功したPostLogおよび待機中キューのTweet IDは自動除外される", async () => {
    const { state, mockPrisma } = createMockDb();

    // tweet_A は過去に投稿成功済み
    state.postLogs.push({
      id: "log-1",
      xAccountId: "acc-comprehensive",
      postType: JobType.QUOTE_POST,
      originalPostId: "tweet_already_quoted",
      newPostId: "new_1",
      status: "SUCCESS",
    });

    // tweet_B は現在PENDINGキューに存在
    state.postJobs.push({
      id: "job-pending",
      xAccountId: "acc-comprehensive",
      jobType: JobType.QUOTE_POST,
      status: JobStatus.PENDING,
      payload: { targetTweetId: "tweet_in_queue", content: "待機中" },
      scheduledAt: new Date(),
      idempotencyKey: "pending_key",
    });

    const mockFetcher: TwitterTargetFetcherAdapter = {
      fetchTargetTweets: async () => [
        { id: "tweet_already_quoted", text: "引用済み", authorHandle: "@influencerA", createdAt: "2026-10-15T12:00:00Z", likeCount: 500 },
        { id: "tweet_in_queue", text: "キュー待機中", authorHandle: "@influencerA", createdAt: "2026-10-15T11:00:00Z", likeCount: 400 },
        { id: "tweet_available", text: "未引用の新規投稿", authorHandle: "@influencerA", createdAt: "2026-10-15T10:00:00Z", likeCount: 300 },
      ],
    };

    const res = await enqueueQuotePost(
      {
        xAccountId: "acc-comprehensive",
        scheduledAt: new Date(),
        order: "NEWEST",
        fetcherAdapter: mockFetcher,
      },
      mockPrisma
    );

    assert.strictEqual(res.success, true);
    assert.strictEqual((res.job?.payload as any)?.targetTweetId, "tweet_available");
  });

  test("Test 4: 実行直前解決 (resolveAtRuntime: true) モック動作: エンキュー時は遅延され、実行時にツイートが凍結される", async () => {
    const { state, mockPrisma } = createMockDb();

    const res = await enqueueQuotePost(
      {
        xAccountId: "acc-comprehensive",
        scheduledAt: new Date("2026-10-15T15:00:00Z"),
        order: "NEWEST",
        resolveAtRuntime: true,
        commentText: "直前解決コメント",
      },
      mockPrisma
    );

    assert.strictEqual(res.success, true);
    assert.strictEqual((res.job?.payload as any)?.resolveAtRuntime, true);
    assert.strictEqual((res.job?.payload as any)?.targetTweetId, undefined); // エンキュー時は未確定

    // Worker実行時のモックアダプター
    let postedQuoteId: string | undefined;
    const mockPoster: TwitterPosterAdapter = {
      postTweet: async (params) => {
        postedQuoteId = params.quoteTweetId;
        return {
          success: true,
          tweetId: "new_tweet_999",
          isQuote: !!params.quoteTweetId,
        };
      },
    };

    const mockFetcher: TwitterTargetFetcherAdapter = {
      fetchTargetTweets: async () => [
        { id: "fresh_runtime_tweet_100", text: "直前に投稿された最新ツイート", authorHandle: "@influencerA", createdAt: new Date().toISOString(), likeCount: 100 },
      ],
    };

    const workerResult = await runJobWorkerCycle(
      {
        posterAdapter: mockPoster,
        targetFetcher: mockFetcher,
        maxJobsToProcess: 1,
        now: new Date("2026-10-15T15:01:00Z"),
      },
      mockPrisma
    );

    assert.strictEqual(workerResult.successCount, 1);
    assert.strictEqual(postedQuoteId, "fresh_runtime_tweet_100");

    // DB上のJobペイロードが確定値に更新され、resolveAtRuntimeがfalseに凍結されていること
    const updatedJob = state.postJobs.find((j) => j.id === res.job?.id);
    assert.strictEqual((updatedJob?.payload as any)?.targetTweetId, "fresh_runtime_tweet_100");
    assert.strictEqual((updatedJob?.payload as any)?.resolveAtRuntime, false);
  });

  test("Test 5: ネイティブ引用投稿ID (quote_tweet_id) の指定検証", async () => {
    const { mockPrisma } = createMockDb();

    let passedQuoteTweetId: string | undefined;
    const mockPoster: TwitterPosterAdapter = {
      postTweet: async (params) => {
        passedQuoteTweetId = params.quoteTweetId;
        return {
          success: true,
          tweetId: "created_quote_tweet_888",
          isQuote: true,
        };
      },
    };

    await mockPrisma.postJob.create({
      data: {
        xAccountId: "acc-comprehensive",
        jobType: JobType.QUOTE_POST,
        status: JobStatus.PENDING,
        scheduledAt: new Date("2026-10-15T10:00:00Z"),
        idempotencyKey: "key_quote_native",
        payload: {
          content: "ネイティブ引用コメント",
          targetTweetId: "target_native_12345",
          targetHandle: "@influencerA",
          jobType: JobType.QUOTE_POST,
        },
      },
    });

    const result = await runJobWorkerCycle(
      {
        posterAdapter: mockPoster,
        maxJobsToProcess: 1,
        now: new Date("2026-10-15T10:05:00Z"),
      },
      mockPrisma
    );

    assert.strictEqual(result.successCount, 1);
    assert.strictEqual(passedQuoteTweetId, "target_native_12345");
  });

  test("Test 6: 課金保護: 取得件数上限 (maxResults = 5) とAPIコスト計算の整合性", () => {
    const quoteCost = estimateQuotePostCost(5, false);
    // 5 reads * $0.005 = $0.025 (Read), 1 write = $0.015 (Write) -> Total: $0.040
    assert.strictEqual(quoteCost.readCostUsd, 0.025);
    assert.strictEqual(quoteCost.writeCostUsd, 0.015);
    assert.strictEqual(quoteCost.totalCostUsd, 0.040);
  });

  test("Test 7: 引用元が削除・非公開・取得失敗時の安全停止 (TARGET_FETCH_SKIPPED でX実投稿を行わずに安全にスキップ)", async () => {
    const { state, mockPrisma } = createMockDb();

    let postTweetCalled = false;
    const mockPoster: TwitterPosterAdapter = {
      postTweet: async () => {
        postTweetCalled = true;
        return { success: true, tweetId: "should_not_be_called" };
      },
    };

    // 取得失敗をシミュレートするFetcher
    const failingFetcher: TwitterTargetFetcherAdapter = {
      fetchTargetTweets: async () => {
        throw new Error("Target account tweets are protected or user not found");
      },
    };

    // 実行時解決ジョブ
    await mockPrisma.postJob.create({
      data: {
        xAccountId: "acc-comprehensive",
        jobType: JobType.QUOTE_POST,
        status: JobStatus.PENDING,
        scheduledAt: new Date("2026-10-15T10:00:00Z"),
        idempotencyKey: "key_fail_fetch",
        payload: {
          content: "失敗するはずの引用",
          resolveAtRuntime: true,
          jobType: JobType.QUOTE_POST,
        },
      },
    });

    const result = await runJobWorkerCycle(
      {
        posterAdapter: mockPoster,
        targetFetcher: failingFetcher,
        maxJobsToProcess: 1,
        now: new Date("2026-10-15T10:05:00Z"),
      },
      mockPrisma
    );

    assert.strictEqual(postTweetCalled, false, "取得失敗時にXへのpostTweetが呼ばれてはならない");
    assert.strictEqual(result.skippedCount, 1);
    assert.strictEqual(result.jobs[0].errorCode, "TARGET_FETCH_SKIPPED");

    // PostLogにSKIPPEDが安全に記録されていること
    const logged = state.postLogs.find((l) => l.status === "SKIPPED");
    assert.ok(logged);
  });

  test("Test 8: 重複スロット登録時の二重投稿防止 (DUPLICATE_IDEMPOTENCY_SLOT)", async () => {
    const { mockPrisma } = createMockDb();

    const res1 = await enqueueQuotePost(
      {
        xAccountId: "acc-comprehensive",
        scheduledAt: new Date("2026-10-16T15:00:00Z"),
        resolveAtRuntime: true,
        customIdempotencyKey: "same_slot_key",
      },
      mockPrisma
    );
    assert.strictEqual(res1.success, true);

    const res2 = await enqueueQuotePost(
      {
        xAccountId: "acc-comprehensive",
        scheduledAt: new Date("2026-10-16T15:00:00Z"),
        resolveAtRuntime: true,
        customIdempotencyKey: "same_slot_key",
      },
      mockPrisma
    );
    assert.strictEqual(res2.success, false);
    assert.strictEqual(res2.skippedReason, "DUPLICATE_IDEMPOTENCY_SLOT");
  });
});
