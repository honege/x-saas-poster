import assert from "node:assert";
import { test, describe } from "node:test";
import { enqueueQuotePost } from "../src/lib/queue/quotePostEnqueuer";
import { runJobWorkerCycle, TwitterPosterAdapter } from "../src/lib/queue/workerService";
import { MockTwitterTargetFetcher } from "../src/lib/twitterTargetAdapter";
import { JobStatus, JobType } from "../src/lib/queue/types";

describe("X-Driver Phase 4: Automated Quote Post Pipeline Tests", () => {
  const createMockDb = () => {
    const state = {
      xAccounts: [
        {
          id: "acc-1",
          userId: "user-1",
          handle: "@myaccount",
          apiKey: "k1",
          apiSecret: "s1",
          accessToken: "t1",
          accessSecret: "as1",
          targetAccounts: [
            { id: "tgt-1", handle: "@influencer1", minLikesFilter: 100, isActive: true },
          ],
        },
      ],
      postJobs: [] as any[],
      postLogs: [] as any[],
    };

    const mockPrisma: any = {
      xAccount: {
        findUnique: async ({ where }: any) => state.xAccounts.find((a) => a.id === where.id) || null,
      },
      postJob: {
        create: async ({ data }: any) => {
          const job = { id: `job_${Date.now()}_${Math.random()}`, ...data, createdAt: new Date() };
          state.postJobs.push(job);
          return job;
        },
        findUnique: async ({ where }: any) => state.postJobs.find((j) => j.id === where.id) || null,
        findMany: async ({ where, take }: any) => {
          return state.postJobs
            .filter((j) => {
              if (where.xAccountId && j.xAccountId !== where.xAccountId) return false;
              if (where.jobType && j.jobType !== where.jobType) return false;
              if (where.status?.in && !where.status.in.includes(j.status)) return false;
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
            return true;
          });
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

  test("Test 1: NEWEST優先指定時に最も新しいツイートが選択されてJobが生成される", async () => {
    const { state, mockPrisma } = createMockDb();
    const mockFetcher = new MockTwitterTargetFetcher();

    const result = await enqueueQuotePost(
      {
        xAccountId: "acc-1",
        scheduledAt: new Date("2026-10-14T12:00:00Z"),
        order: "NEWEST",
        commentText: "これは必読！",
        fetcherAdapter: mockFetcher,
      },
      mockPrisma
    );

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.targetTweetId, "mock_tweet_newest_101");
    assert.strictEqual(state.postJobs.length, 1);
    assert.strictEqual(state.postJobs[0].jobType, JobType.QUOTE_POST);
    assert.strictEqual(state.postJobs[0].payload.targetTweetId, "mock_tweet_newest_101");
    assert.strictEqual(state.postJobs[0].payload.content, "これは必読！");
  });

  test("Test 2: OLDEST優先指定時に最も古いツイートが選択されてJobが生成される", async () => {
    const { state, mockPrisma } = createMockDb();
    const mockFetcher = new MockTwitterTargetFetcher();

    const result = await enqueueQuotePost(
      {
        xAccountId: "acc-1",
        scheduledAt: new Date("2026-10-14T12:00:00Z"),
        order: "OLDEST",
        commentText: "過去の名作ポスト",
        fetcherAdapter: mockFetcher,
      },
      mockPrisma
    );

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.targetTweetId, "mock_tweet_oldest_103");
    assert.strictEqual(state.postJobs[0].payload.targetTweetId, "mock_tweet_oldest_103");
  });

  test("Test 3: 重複引用防止 - 過去にPostLogに記録済みのTweet IDは除外され次候補が選ばれる", async () => {
    const { state, mockPrisma } = createMockDb();
    const mockFetcher = new MockTwitterTargetFetcher();

    // Record mock_tweet_newest_101 as already quoted
    state.postLogs.push({
      id: "log-prev-1",
      xAccountId: "acc-1",
      postType: JobType.QUOTE_POST,
      originalPostId: "mock_tweet_newest_101",
      status: "SUCCESS",
    });

    const result = await enqueueQuotePost(
      {
        xAccountId: "acc-1",
        scheduledAt: new Date("2026-10-14T12:00:00Z"),
        order: "NEWEST",
        commentText: "最新チェック",
        fetcherAdapter: mockFetcher,
      },
      mockPrisma
    );

    assert.strictEqual(result.success, true);
    // Since 101 was already quoted, 102 (next newest) should be selected
    assert.strictEqual(result.targetTweetId, "mock_tweet_mid_102");
  });

  test("Test 4: E2Eフロー - 引用Job生成 -> Worker処理 -> quote_tweet_id付き投稿 -> PostLog記録", async () => {
    const { state, mockPrisma } = createMockDb();
    const mockFetcher = new MockTwitterTargetFetcher();

    // 1. Enqueue quote post job
    await enqueueQuotePost(
      {
        xAccountId: "acc-1",
        scheduledAt: new Date(Date.now() - 1000),
        order: "NEWEST",
        commentText: "素晴らしい視点です",
        fetcherAdapter: mockFetcher,
      },
      mockPrisma
    );

    assert.strictEqual(state.postJobs.length, 1);

    // 2. Worker executes job
    let passedQuoteId: string | undefined;
    let passedText: string | undefined;

    const mockAdapter: TwitterPosterAdapter = {
      postTweet: async ({ text, quoteTweetId }) => {
        passedText = text;
        passedQuoteId = quoteTweetId;
        return { success: true, tweetId: "tweet_quoted_success_888" };
      },
    };

    const workerResult = await runJobWorkerCycle(
      { maxJobsToProcess: 5, posterAdapter: mockAdapter },
      mockPrisma
    );

    assert.strictEqual(workerResult.successCount, 1);
    assert.strictEqual(passedText, "素晴らしい視点です");
    assert.strictEqual(passedQuoteId, "mock_tweet_newest_101");
    assert.strictEqual(state.postJobs[0].status, JobStatus.COMPLETED);
    assert.strictEqual(state.postJobs[0].publishedTweetId, "tweet_quoted_success_888");

    // PostLog verification
    assert.strictEqual(state.postLogs.length, 1);
    assert.strictEqual(state.postLogs[0].postType, JobType.QUOTE_POST);
    assert.strictEqual(state.postLogs[0].originalPostId, "mock_tweet_newest_101");
    assert.strictEqual(state.postLogs[0].newPostId, "tweet_quoted_success_888");
  });
});
