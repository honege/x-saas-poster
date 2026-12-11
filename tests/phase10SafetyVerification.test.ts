import assert from "node:assert";
import { test, describe } from "node:test";
import { runJobWorkerCycle, TwitterPosterAdapter, MAX_RECONCILIATION_ATTEMPTS } from "../src/lib/queue/workerService";
import { releaseStaleJobs } from "../src/lib/queue/jobQueueService";
import { enqueueQuotePost } from "../src/lib/queue/quotePostEnqueuer";
import { encryptSecret, decryptSecret, maskSecret } from "../src/lib/crypto";
import { JobStatus, JobType } from "../src/lib/queue/types";

describe("X-Driver Phase 10: Final Safety & Resilience Tests", () => {
  const createMockDb = () => {
    const state = {
      xAccounts: [
        {
          id: "acc-p10",
          userId: "user-p10",
          handle: "@p10user",
          apiKey: encryptSecret("plain_key_p10"),
          apiSecret: encryptSecret("plain_secret_p10"),
          accessToken: encryptSecret("plain_token_p10"),
          accessSecret: encryptSecret("plain_asecret_p10"),
          targetAccounts: [
            { id: "tgt-p10", handle: "@target_influencer", minLikesFilter: 10, isActive: true, xUserId: "uid_98765" },
          ],
        },
      ],
      normalPostStocks: [
        { id: "stk-p10", xAccountId: "acc-p10", content: "Stock content P10", isPosted: false },
      ],
      targetTweetStocks: [
        { id: "tts-old-1", xAccountId: "acc-p10", targetHandle: "@target_influencer", tweetId: "tw_hist_old_001", text: "Historical classic tweet #1", isQuoted: false, createdAt: new Date("2025-01-01T00:00:00Z") },
        { id: "tts-old-2", xAccountId: "acc-p10", targetHandle: "@target_influencer", tweetId: "tw_hist_old_002", text: "Historical classic tweet #2", isQuoted: false, createdAt: new Date("2025-02-01T00:00:00Z") },
      ],
      commentStocks: [
        { id: "cs-p10-1", xAccountId: "acc-p10", content: "P10 Comment Stock #1", isActive: true },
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
        findUnique: async ({ where }: any) => state.xAccounts.find((a) => a.id === where.id) || null,
        findFirst: async ({ where }: any) => state.xAccounts.find((a) => a.id === where.id) || null,
      },
      normalPostStock: {
        findUnique: async ({ where }: any) => state.normalPostStocks.find((s) => s.id === where.id) || null,
        update: async ({ where, data }: any) => {
          const item = state.normalPostStocks.find((s) => s.id === where.id);
          if (item) Object.assign(item, data);
          return item;
        },
      },
      targetAccount: {
        update: async ({ where, data }: any) => {
          const item = state.xAccounts[0].targetAccounts.find((t) => t.id === where.id);
          if (item) Object.assign(item, data);
          return item;
        },
      },
      targetTweetStock: {
        findMany: async ({ where, orderBy }: any) => {
          let items = state.targetTweetStocks.filter((s) => {
            if (where.xAccountId && s.xAccountId !== where.xAccountId) return false;
            if (where.targetHandle && s.targetHandle !== where.targetHandle) return false;
            if (where.isQuoted !== undefined && s.isQuoted !== where.isQuoted) return false;
            return true;
          });
          if (orderBy?.createdAt === "asc") {
            items.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
          }
          return items;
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
        create: async ({ data }: any) => {
          const job = { id: `job_${Date.now()}_${Math.random()}`, ...data, createdAt: new Date() };
          state.postJobs.push(job);
          return job;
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
        findMany: async ({ where }: any) => {
          return state.postLogs.filter((l) => {
            if (where.xAccountId && l.xAccountId !== where.xAccountId) return false;
            if (where.status && l.status !== where.status) return false;
            return true;
          });
        },
      },
      $transaction: async (cb: any) => cb(mockPrisma),
    };

    return { state, mockPrisma };
  };

  test("Test 1: 通信切断（ECONNRESET）直後の反映遅延シミュレーション - 1回目未検出時は再照合待機し、2回目検出時にCOMPLETEDへ安全復旧", async () => {
    const { state, mockPrisma } = createMockDb();

    // Job initially failed with ECONNRESET
    state.postJobs.push({
      id: "job-delay-1",
      xAccountId: "acc-p10",
      jobType: JobType.NORMAL_POST,
      status: JobStatus.PENDING,
      scheduledAt: new Date(Date.now() - 5000),
      idempotencyKey: "idem-delay-1",
      payload: { content: "Delayed propagation tweet", xAccountId: "acc-p10", jobType: JobType.NORMAL_POST, extra: {} },
      errorCode: "RECONCILIATION_REQUIRED",
      errorMessage: "ECONNRESET socket hang up",
      sourceStockId: "stk-p10",
      attemptCount: 1,
      maxAttempts: 3,
    });

    let checkCallCount = 0;
    let postTweetCalled = false;

    // Simulate X eventual consistency: 1st check returns found: false, 2nd check returns found: true
    const mockAdapter: TwitterPosterAdapter = {
      postTweet: async () => {
        postTweetCalled = true;
        return { success: true, tweetId: "duplicate_bad_id" };
      },
      checkRecentPost: async () => {
        checkCallCount++;
        if (checkCallCount === 1) {
          return { found: false }; // X has not indexed yet
        }
        return { found: true, tweetId: "tw_eventual_success_777" }; // Now indexed on X
      },
    };

    // Cycle 1: Check fails -> Worker must NOT call postTweet; must defer to next retry
    const res1 = await runJobWorkerCycle({ maxJobsToProcess: 5, posterAdapter: mockAdapter }, mockPrisma);
    assert.strictEqual(postTweetCalled, false);
    assert.strictEqual(res1.retriedCount, 1);
    assert.strictEqual(state.postJobs[0].status, JobStatus.PENDING);
    assert.strictEqual(state.postJobs[0].errorCode, "RECONCILIATION_REQUIRED");
    assert.ok(state.postJobs[0].errorMessage.includes("再照合待機中"));

    // Cycle 2: Check succeeds -> Worker recovers job to COMPLETED with zero duplicate post!
    state.postJobs[0].scheduledAt = new Date(Date.now() - 1000); // simulate cooldown passed
    const res2 = await runJobWorkerCycle({ maxJobsToProcess: 5, posterAdapter: mockAdapter }, mockPrisma);
    assert.strictEqual(postTweetCalled, false); // Still NEVER called!
    assert.strictEqual(res2.successCount, 1);
    assert.strictEqual(res2.reconciledCount, 1);
    assert.strictEqual(state.postJobs[0].status, JobStatus.COMPLETED);
    assert.strictEqual(state.postJobs[0].publishedTweetId, "tw_eventual_success_777");
    assert.strictEqual(state.normalPostStocks[0].isPosted, true);
  });

  test("Test 2: 照合不能（反映されず上限到達）時は自動再送せず MANUAL_VERIFICATION_REQUIRED（要手動確認）で安全停止", async () => {
    const { state, mockPrisma } = createMockDb();

    state.postJobs.push({
      id: "job-unverifiable-1",
      xAccountId: "acc-p10",
      jobType: JobType.NORMAL_POST,
      status: JobStatus.PENDING,
      scheduledAt: new Date(Date.now() - 5000),
      idempotencyKey: "idem-unverifiable-1",
      payload: {
        content: "Lost packet tweet",
        xAccountId: "acc-p10",
        jobType: JobType.NORMAL_POST,
        extra: { reconciliationAttempts: MAX_RECONCILIATION_ATTEMPTS }, // Already reached max
      },
      errorCode: "RECONCILIATION_REQUIRED",
      attemptCount: 2,
      maxAttempts: 3,
    });

    let postTweetCalled = false;
    const mockAdapter: TwitterPosterAdapter = {
      postTweet: async () => {
        postTweetCalled = true;
        return { success: true, tweetId: "never_call_this" };
      },
      checkRecentPost: async () => ({ found: false }),
    };

    const res = await runJobWorkerCycle({ maxJobsToProcess: 5, posterAdapter: mockAdapter }, mockPrisma);

    assert.strictEqual(postTweetCalled, false); // Never post!
    assert.strictEqual(res.failedCount, 1);
    assert.strictEqual(state.postJobs[0].status, JobStatus.FAILED);
    assert.strictEqual(state.postJobs[0].errorCode, "MANUAL_VERIFICATION_REQUIRED");
    assert.ok(state.postJobs[0].errorMessage.includes("自動再送を停止"));
  });

  test("Test 3: Worker残り時間ガード - タイムアウト迫害時に新規Jobの実行を開始せず安全に次回へ持ち越す", async () => {
    const { state, mockPrisma } = createMockDb();

    // 2 jobs queued
    state.postJobs.push(
      {
        id: "job-timeout-guard-1",
        xAccountId: "acc-p10",
        jobType: JobType.NORMAL_POST,
        status: JobStatus.PENDING,
        scheduledAt: new Date(Date.now() - 5000),
        idempotencyKey: "idem-time-guard-1",
        payload: { content: "First job taking time", xAccountId: "acc-p10", jobType: JobType.NORMAL_POST },
        attemptCount: 0,
        maxAttempts: 3,
      },
      {
        id: "job-timeout-guard-2",
        xAccountId: "acc-p10",
        jobType: JobType.NORMAL_POST,
        status: JobStatus.PENDING,
        scheduledAt: new Date(Date.now() - 4000),
        idempotencyKey: "idem-time-guard-2",
        payload: { content: "Second job should halt", xAccountId: "acc-p10", jobType: JobType.NORMAL_POST },
        attemptCount: 0,
        maxAttempts: 3,
      }
    );

    let job2Executed = false;
    const mockAdapter: TwitterPosterAdapter = {
      postTweet: async ({ text }) => {
        if (text === "Second job should halt") {
          job2Executed = true;
        }
        // Artificial delay of 45ms to exceed 35ms time limit
        await new Promise((r) => setTimeout(r, 45));
        return { success: true, tweetId: "tw_first_ok" };
      },
    };

    // timeLimit is 35ms: Job 1 takes 25ms, leaving only 10ms (< required buffer), so Job 2 must halt!
    const res = await runJobWorkerCycle(
      { maxJobsToProcess: 5, timeLimitMs: 35, posterAdapter: mockAdapter },
      mockPrisma
    );

    assert.strictEqual(job2Executed, false);
    assert.strictEqual(res.processedCount, 1);
    assert.strictEqual(res.timedOut, true);
    assert.strictEqual(state.postJobs[0].status, JobStatus.COMPLETED);
    assert.strictEqual(state.postJobs[1].status, JobStatus.PENDING);
  });

  test("Test 4: 動画長時間Jobのバッファガード - 動画処理に必要な30秒バッファが不足している場合は安全に先送り", async () => {
    const { state, mockPrisma } = createMockDb();

    state.postJobs.push({
      id: "job-video-guard-1",
      xAccountId: "acc-p10",
      jobType: JobType.VIDEO_POST,
      status: JobStatus.PENDING,
      scheduledAt: new Date(Date.now() - 5000),
      idempotencyKey: "idem-video-guard",
      payload: { content: "Video job", mediaUrls: ["https://example.com/video.mp4"], xAccountId: "acc-p10", jobType: JobType.VIDEO_POST },
      attemptCount: 0,
      maxAttempts: 3,
    });

    let postTweetCalled = false;
    const mockAdapter: TwitterPosterAdapter = {
      postTweet: async () => {
        postTweetCalled = true;
        return { success: true };
      },
    };

    // Remaining time is 15000ms (< 30000ms required for video)
    const res = await runJobWorkerCycle(
      { maxJobsToProcess: 5, timeLimitMs: 15000, posterAdapter: mockAdapter },
      mockPrisma
    );

    assert.strictEqual(postTweetCalled, false);
    assert.strictEqual(res.timedOut, true);
    assert.strictEqual(state.postJobs[0].status, JobStatus.PENDING);
    assert.ok(state.postJobs[0].errorMessage.includes("video job deferred"));
  });

  test("Test 5: Stale Recoveryによる二重送信防止 - 復旧されたStale Jobには RECONCILIATION_REQUIRED が付与される", async () => {
    const { state, mockPrisma } = createMockDb();

    state.postJobs.push({
      id: "job-stale-1",
      xAccountId: "acc-p10",
      jobType: JobType.NORMAL_POST,
      status: JobStatus.PROCESSING,
      lockedAt: new Date(Date.now() - 15 * 60 * 1000), // 15 mins ago
      scheduledAt: new Date(Date.now() - 20 * 60 * 1000),
      idempotencyKey: "idem-stale-1",
      payload: { content: "Stale job", xAccountId: "acc-p10", jobType: JobType.NORMAL_POST },
      attemptCount: 1,
      maxAttempts: 3,
    });

    const recoveredCount = await releaseStaleJobs(10, new Date(), mockPrisma);
    assert.strictEqual(recoveredCount, 1);
    assert.strictEqual(state.postJobs[0].status, JobStatus.PENDING);
    assert.strictEqual(state.postJobs[0].errorCode, "RECONCILIATION_REQUIRED");
    assert.ok(state.postJobs[0].errorMessage.includes("Verification required before retry"));
  });

  test("Test 6: 引用投稿の「直近取得分の最古」と「過去の古い投稿（HISTORICAL_OLDEST）」の厳格な区別", async () => {
    const { state, mockPrisma } = createMockDb();

    // Mode A: OLDEST selects the oldest within the current 5-item batch
    const resBatchOldest = await enqueueQuotePost(
      {
        xAccountId: "acc-p10",
        scheduledAt: new Date(Date.now() + 1000),
        order: "OLDEST",
      },
      mockPrisma
    );
    assert.strictEqual(resBatchOldest.success, true);
    // Mock target fetcher returns oldest_103 as the oldest of the current timeline
    assert.strictEqual(resBatchOldest.targetTweetId, "mock_tweet_oldest_103");

    // Mode B: HISTORICAL_OLDEST selects the truly oldest from TargetTweetStock
    const resHistoricalOldest = await enqueueQuotePost(
      {
        xAccountId: "acc-p10",
        scheduledAt: new Date(Date.now() + 2000),
        order: "HISTORICAL_OLDEST",
      },
      mockPrisma
    );
    assert.strictEqual(resHistoricalOldest.success, true);
    assert.strictEqual(resHistoricalOldest.targetTweetId, "tw_hist_old_001"); // from 2025-01-01 stock!
  });

  test("Test 7: BYOK AES-256-GCM 暗号化・復号・マスキング検証", () => {
    const rawApiKey = "x_byok_api_key_secret_value_2026";
    const encrypted = encryptSecret(rawApiKey);

    assert.ok(encrypted.startsWith("enc:v1:"));
    assert.notStrictEqual(encrypted, rawApiKey);

    const decrypted = decryptSecret(encrypted);
    assert.strictEqual(decrypted, rawApiKey);

    // Backward compatibility for legacy plaintext
    const plainLegacy = "legacy_unencrypted_token";
    assert.strictEqual(decryptSecret(plainLegacy), plainLegacy);

    // Masking
    const masked = maskSecret(rawApiKey);
    assert.strictEqual(masked, "x_by...2026");
  });

  test("Test 8: BYOK_ENCRYPTION_KEY 優先順位・同一鍵保証・鍵不一致時のDecryptionError安全停止", () => {
    const origByok = process.env.BYOK_ENCRYPTION_KEY;
    const origEnc = process.env.ENCRYPTION_KEY;

    try {
      const keyA = "key_alpha_primary_secret_32bytes_value";
      const keyB = "key_beta_fallback_secret_32bytes_value";

      process.env.BYOK_ENCRYPTION_KEY = keyA;
      process.env.ENCRYPTION_KEY = keyB;

      const plain = "super_confidential_byok_api_token";
      const encrypted = encryptSecret(plain);

      // Decrypt using environment (which prioritizes BYOK_ENCRYPTION_KEY)
      const decrypted = decryptSecret(encrypted);
      assert.strictEqual(decrypted, plain, "Must decrypt cleanly when using BYOK_ENCRYPTION_KEY");

      // Verify that decrypting with the fallback keyB fails cleanly with DecryptionError
      assert.throws(
        () => {
          decryptSecret(encrypted, keyB);
        },
        (err: any) => {
          assert.strictEqual(err.name, "DecryptionError");
          assert.strictEqual(err.code, "DECRYPTION_FAILED");
          return true;
        },
        "Must throw DecryptionError on key mismatch without throwing unexpected exceptions"
      );
    } finally {
      if (origByok !== undefined) process.env.BYOK_ENCRYPTION_KEY = origByok;
      else delete process.env.BYOK_ENCRYPTION_KEY;
      if (origEnc !== undefined) process.env.ENCRYPTION_KEY = origEnc;
      else delete process.env.ENCRYPTION_KEY;
    }
  });
});
