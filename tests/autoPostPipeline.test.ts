import assert from "node:assert";
import { test, describe } from "node:test";
import { enqueueNormalPost } from "../src/lib/queue/enqueuerService";
import { runJobWorkerCycle, TwitterPosterAdapter } from "../src/lib/queue/workerService";
import { JobStatus, JobType } from "../src/lib/queue/types";

describe("X-Driver Phase 3: Auto Normal Post Pipeline Tests", () => {
  const createMockDb = () => {
    const state = {
      xAccounts: [
        {
          id: "acc-1",
          userId: "user-1",
          handle: "@testuser",
          apiKey: "k1",
          apiSecret: "s1",
          accessToken: "t1",
          accessSecret: "as1",
        },
      ],
      normalPostStocks: [
        {
          id: "stock-1",
          xAccountId: "acc-1",
          content: "First Auto Thread Tweet",
          mediaUrls: "https://example.com/img1.jpg,https://example.com/img2.jpg",
          replyContent: "Self thread reply comment",
          replyMediaUrls: null,
          isPosted: false,
          createdAt: new Date("2026-01-01"),
        },
        {
          id: "stock-2",
          xAccountId: "acc-1",
          content: "Second Auto Thread Tweet",
          mediaUrls: null,
          replyContent: null,
          replyMediaUrls: null,
          isPosted: false,
          createdAt: new Date("2026-01-02"),
        },
      ],
      postJobs: [] as any[],
      postLogs: [] as any[],
    };

    const mockPrisma: any = {
      xAccount: {
        findUnique: async ({ where }: any) => state.xAccounts.find((a) => a.id === where.id) || null,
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

  test("Test 1: 通常ストックから予約Jobを生成し、本文・画像・リプライがスナップショットとして固定される", async () => {
    const { state, mockPrisma } = createMockDb();
    const scheduledAt = new Date("2026-10-14T08:00:00Z");

    const enqueueRes = await enqueueNormalPost(
      {
        xAccountId: "acc-1",
        scheduledAt,
        order: "SEQUENTIAL",
      },
      mockPrisma
    );

    assert.strictEqual(enqueueRes.success, true);
    assert.strictEqual(state.postJobs.length, 1);

    const job = state.postJobs[0];
    assert.strictEqual(job.jobType, JobType.NORMAL_POST);
    assert.strictEqual(job.status, JobStatus.PENDING);
    assert.strictEqual(job.sourceStockId, "stock-1");
    assert.strictEqual(job.payload.content, "First Auto Thread Tweet");
    assert.deepStrictEqual(job.payload.mediaUrls, ["https://example.com/img1.jpg", "https://example.com/img2.jpg"]);
    assert.strictEqual(job.payload.replyContent, "Self thread reply comment");
  });

  test("Test 2: 重複予約防止 - 予約済みストックは次回エンキュー時に再選択されない", async () => {
    const { state, mockPrisma } = createMockDb();

    // Enqueue first stock
    const res1 = await enqueueNormalPost(
      { xAccountId: "acc-1", scheduledAt: new Date("2026-10-14T08:00:00Z"), order: "SEQUENTIAL" },
      mockPrisma
    );
    assert.strictEqual(res1.sourceStockId, "stock-1");

    // Enqueue second stock
    const res2 = await enqueueNormalPost(
      { xAccountId: "acc-1", scheduledAt: new Date("2026-10-14T12:00:00Z"), order: "SEQUENTIAL" },
      mockPrisma
    );
    assert.strictEqual(res2.sourceStockId, "stock-2");

    // Third attempt - all stocks are reserved
    const res3 = await enqueueNormalPost(
      { xAccountId: "acc-1", scheduledAt: new Date("2026-10-14T18:00:00Z"), order: "SEQUENTIAL" },
      mockPrisma
    );
    assert.strictEqual(res3.success, false);
    assert.strictEqual(res3.skippedReason, "ALL_STOCKS_ALREADY_RESERVED");
  });

  test("Test 3: E2Eフロー - 予約Job生成 -> Worker処理 -> モック投稿 -> PostLog記録 & Stock isPosted更新", async () => {
    const { state, mockPrisma } = createMockDb();
    const scheduledAt = new Date(Date.now() - 1000);

    // 1. Enqueue job
    await enqueueNormalPost({ xAccountId: "acc-1", scheduledAt, order: "SEQUENTIAL" }, mockPrisma);
    assert.strictEqual(state.postJobs.length, 1);
    assert.strictEqual(state.normalPostStocks[0].isPosted, false);

    // 2. Worker executes job
    const postedPayloads: any[] = [];
    const mockAdapter: TwitterPosterAdapter = {
      postTweet: async (params) => {
        postedPayloads.push(params);
        return { success: true, tweetId: "tweet_mock_auto_999" };
      },
    };

    const workerRes = await runJobWorkerCycle(
      { maxJobsToProcess: 5, posterAdapter: mockAdapter },
      mockPrisma
    );

    // 3. Verify assertions
    assert.strictEqual(workerRes.successCount, 1);
    assert.strictEqual(state.postJobs[0].status, JobStatus.COMPLETED);
    assert.strictEqual(state.postJobs[0].publishedTweetId, "tweet_mock_auto_999");
    assert.strictEqual(state.normalPostStocks[0].isPosted, true);

    // Verify adapter received frozen snapshot
    assert.strictEqual(postedPayloads[0].text, "First Auto Thread Tweet");
    assert.deepStrictEqual(postedPayloads[0].mediaUrls, ["https://example.com/img1.jpg", "https://example.com/img2.jpg"]);

    // Verify PostLog recorded
    assert.strictEqual(state.postLogs.length, 1);
    assert.strictEqual(state.postLogs[0].newPostId, "tweet_mock_auto_999");
    assert.strictEqual(state.postLogs[0].replyContent, "Self thread reply comment");
  });
});
