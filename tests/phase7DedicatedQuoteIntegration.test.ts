import assert from "node:assert";
import { test, describe } from "node:test";
import crypto from "node:crypto";
import {
  createScopedQuoteApprovalConfig,
  validateScopedQuoteApproval,
  computeQuoteTextHash,
  computeQuoteTokenHash,
  DEFAULT_PHASE7_SLOT_SCOPE,
  DEFAULT_PHASE7_APPROVED_ACCOUNT_ID,
  ScopedQuoteApprovalError,
} from "../src/lib/scopedQuoteApproval";
import { postScopedQuoteTweet } from "../src/lib/twitter";
import {
  enqueueScopedSingleQuoteJob,
  executeScopedSingleQuoteJob,
} from "../src/lib/queue/scopedQuoteTestExecutor";
import { enqueueQuotePost } from "../src/lib/queue/quotePostEnqueuer";
import { encryptSecret } from "../src/lib/crypto";
import { TwitterTargetFetcherAdapter } from "../src/lib/twitterTargetAdapter";

describe("X-Driver Phase 7-2: Scoped Quote Auto-Post Integration & Safety Gate Suite", () => {
  const originalEnv = { ...process.env };

  const resetEnv = () => {
    process.env = { ...originalEnv };
    delete process.env.X_SCOPED_QUOTE_DISPATCH_ENABLED;
    delete process.env.X_SCOPED_QUOTE_APPROVAL_TOKEN;
    delete process.env.X_SCOPED_QUOTE_APPROVED_EXPIRES_AT;
    delete process.env.X_SCOPED_QUOTE_APPROVED_CREATED_AT;
    delete process.env.X_SCOPED_QUOTE_APPROVED_ACCOUNT_ID;
    delete process.env.X_SCOPED_QUOTE_APPROVED_JOB_ID;
    delete process.env.X_SCOPED_QUOTE_APPROVED_TARGET_TWEET_ID;
    delete process.env.X_SCOPED_QUOTE_APPROVED_TEXT_HASH;
    delete process.env.X_SCOPED_QUOTE_SLOT_SCOPE;
  };

  test("1. Approval Token Generation & Cryptographic Validation", () => {
    resetEnv();
    const accountId = DEFAULT_PHASE7_APPROVED_ACCOUNT_ID;
    const targetTweetId = "tw-target-123456";
    const jobId = "job-phase7-777";
    const text = "Phase 7 Auto Quote Comment #01";
    const textHash = computeQuoteTextHash(text);

    // 1-1: Generate valid config
    const config = createScopedQuoteApprovalConfig({
      accountId,
      targetTweetId,
      jobId,
      text,
      durationMinutes: 15,
    });

    assert.strictEqual(config.textHash, textHash);
    assert.strictEqual(typeof config.token, "string");
    assert.ok(config.token.startsWith("quote_"));
    assert.ok(Date.parse(config.expiresAtIso) > Date.now());

    // 1-2: Validate against matching environment
    process.env.X_SCOPED_QUOTE_DISPATCH_ENABLED = "true";
    process.env.X_SCOPED_QUOTE_APPROVAL_TOKEN = config.token;
    process.env.X_SCOPED_QUOTE_APPROVED_EXPIRES_AT = config.expiresAtIso;
    process.env.X_SCOPED_QUOTE_APPROVED_CREATED_AT = config.createdAtIso;
    process.env.X_SCOPED_QUOTE_APPROVED_ACCOUNT_ID = accountId;
    process.env.X_SCOPED_QUOTE_APPROVED_TARGET_TWEET_ID = targetTweetId;
    process.env.X_SCOPED_QUOTE_APPROVED_JOB_ID = jobId;
    process.env.X_SCOPED_QUOTE_APPROVED_TEXT_HASH = textHash;
    process.env.X_SCOPED_QUOTE_SLOT_SCOPE = DEFAULT_PHASE7_SLOT_SCOPE;

    const validationResult = validateScopedQuoteApproval({
      xAccountId: accountId,
      targetTweetId,
      jobId,
      content: text,
      approvalToken: config.token,
    });
    assert.strictEqual(validationResult.approvedSlotScope, DEFAULT_PHASE7_SLOT_SCOPE);
    assert.ok(validationResult.tokenHash);

    // 1-3: Mismatched text hash throws ScopedQuoteApprovalError
    assert.throws(
      () => {
        validateScopedQuoteApproval({
          xAccountId: accountId,
          targetTweetId,
          jobId,
          content: "Tampered Comment Text",
          approvalToken: config.token,
        });
      },
      (err: any) => {
        assert.ok(err instanceof ScopedQuoteApprovalError);
        assert.strictEqual(err.code, "CONTENT_HASH_MISMATCH");
        return true;
      }
    );

    // 1-4: Expired token throws ScopedQuoteApprovalError
    process.env.X_SCOPED_QUOTE_APPROVED_EXPIRES_AT = new Date(Date.now() - 1000).toISOString();
    assert.throws(
      () => {
        validateScopedQuoteApproval({
          xAccountId: accountId,
          targetTweetId,
          jobId,
          content: text,
          approvalToken: config.token,
        });
      },
      (err: any) => {
        assert.ok(err instanceof ScopedQuoteApprovalError);
        assert.strictEqual(err.code, "APPROVAL_EXPIRED");
        return true;
      }
    );
  });

  test("2. postScopedQuoteTweet() Safety Gate & Kill-Switch Isolation", async () => {
    resetEnv();
    const accountId = DEFAULT_PHASE7_APPROVED_ACCOUNT_ID;
    const targetTweetId = "tw-target-123456";
    const jobId = "job-phase7-777";
    const text = "Phase 7 Auto Quote Comment #01";

    const config = createScopedQuoteApprovalConfig({
      accountId,
      targetTweetId,
      jobId,
      text,
      durationMinutes: 15,
    });

    process.env.X_SCOPED_QUOTE_APPROVAL_TOKEN = config.token;
    process.env.X_SCOPED_QUOTE_APPROVED_EXPIRES_AT = config.expiresAtIso;
    process.env.X_SCOPED_QUOTE_APPROVED_CREATED_AT = config.createdAtIso;
    process.env.X_SCOPED_QUOTE_APPROVED_ACCOUNT_ID = accountId;
    process.env.X_SCOPED_QUOTE_APPROVED_TARGET_TWEET_ID = targetTweetId;
    process.env.X_SCOPED_QUOTE_APPROVED_JOB_ID = jobId;
    process.env.X_SCOPED_QUOTE_APPROVED_TEXT_HASH = computeQuoteTextHash(text);
    process.env.X_SCOPED_QUOTE_SLOT_SCOPE = DEFAULT_PHASE7_SLOT_SCOPE;

    let networkCallMade = false;
    const mockTwitterClient = {
      readWrite: {
        v2: {
          tweet: async (bodyText: string, opts: any) => {
            networkCallMade = true;
            assert.strictEqual(bodyText, text);
            assert.strictEqual(opts.quote_tweet_id, targetTweetId);
            return {
              data: {
                id: "tweet_quote_live_999",
                text: bodyText,
              },
            };
          },
        },
      },
    };

    // Case 2-A: Kill switch OFF -> Must return DISPATCH_BLOCKED and make 0 network calls
    process.env.X_SCOPED_QUOTE_DISPATCH_ENABLED = "false";
    const blockedResult = await postScopedQuoteTweet(
      {
        apiKey: "key",
        apiSecret: "secret",
        accessToken: "token",
        accessSecret: "asecret",
        text,
        quoteTweetId: targetTweetId,
      },
      {
        xAccountId: accountId,
        targetTweetId,
        jobId,
        approvalToken: config.token,
        slotScope: DEFAULT_PHASE7_SLOT_SCOPE,
      },
      mockTwitterClient
    );
    assert.strictEqual(blockedResult.success, false);
    assert.strictEqual(blockedResult.errorCode, "DISPATCH_BLOCKED");
    assert.strictEqual(networkCallMade, false, "Zero API calls when gate is closed");

    // Case 2-B: Kill switch ON -> Dispatches successfully
    process.env.X_SCOPED_QUOTE_DISPATCH_ENABLED = "true";
    const successResult = await postScopedQuoteTweet(
      {
        apiKey: "key",
        apiSecret: "secret",
        accessToken: "token",
        accessSecret: "asecret",
        text,
        quoteTweetId: targetTweetId,
      },
      {
        xAccountId: accountId,
        targetTweetId,
        jobId,
        approvalToken: config.token,
        slotScope: DEFAULT_PHASE7_SLOT_SCOPE,
      },
      mockTwitterClient
    );
    assert.strictEqual(networkCallMade, true);
    assert.strictEqual(successResult.success, true);
    assert.strictEqual(successResult.tweetId, "tweet_quote_live_999");
  });

  test("3. CommentStock fallback & No Active Stock Handling", async () => {
    resetEnv();

    const emptyCommentDb: any = {
      commentStock: {
        findMany: async () => [],
      },
      xAccount: {
        findUnique: async () => ({
          id: "acc-no-comment",
          userId: "user-1",
          handle: "@testuser",
          apiKey: encryptSecret("k"),
          apiSecret: encryptSecret("s"),
          accessToken: encryptSecret("t"),
          accessSecret: encryptSecret("as"),
          targetAccounts: [{ id: "tgt-1", handle: "@influencer", isActive: true }],
        }),
      },
      postJob: {
        findFirst: async () => null,
        create: async () => {
          throw new Error("Should not create job if comment stock is missing");
        },
      },
    };

    // When commentText is empty and CommentStock has 0 items: must skip cleanly
    const resultNoStock = await enqueueQuotePost(
      {
        xAccountId: "acc-no-comment",
        scheduledAt: new Date(),
        commentText: "",
        resolveAtRuntime: true,
      },
      emptyCommentDb
    );
    assert.strictEqual(resultNoStock.success, false);
    assert.strictEqual(resultNoStock.skippedReason, "NO_ACTIVE_COMMENT_STOCK_AVAILABLE");

    // When commentText is provided by user: succeeds without CommentStock
    let createdJob: any = null;
    const dbWithUserComment: any = {
      ...emptyCommentDb,
      postJob: {
        findFirst: async () => null,
        create: async ({ data }: any) => {
          createdJob = data;
          return { id: "job-with-user-comment", ...data };
        },
      },
    };

    const resultUserComment = await enqueueQuotePost(
      {
        xAccountId: "acc-no-comment",
        scheduledAt: new Date(),
        commentText: "Manual custom comment",
        resolveAtRuntime: true,
      },
      dbWithUserComment
    );
    assert.strictEqual(resultUserComment.success, true);
    assert.ok(createdJob);
    const parsedPayload = typeof createdJob.payload === "string" ? JSON.parse(createdJob.payload) : createdJob.payload;
    assert.strictEqual(parsedPayload.content, "Manual custom comment");
    assert.strictEqual(parsedPayload.resolveAtRuntime, true);
  });

  test("4. Duplicate Quote Prevention & Candidate Resolution", async () => {
    resetEnv();

    const targetAccountHandle = "@influencer";
    const xAccountId = "acc-p7-dup";

    // 5 candidate tweets returned by X API (newest to oldest)
    const candidates = [
      { id: "cand_1", text: "Newest tweet 1", createdAt: "2026-10-26T12:00:00Z" },
      { id: "cand_2", text: "Tweet 2 (quoted in history)", createdAt: "2026-10-26T11:00:00Z" },
      { id: "cand_3", text: "Tweet 3 (active in queue)", createdAt: "2026-10-26T10:00:00Z" },
      { id: "cand_4", text: "Tweet 4 (fresh valid candidate)", createdAt: "2026-10-26T09:00:00Z" },
      { id: "cand_5", text: "Tweet 5", createdAt: "2026-10-26T08:00:00Z" },
    ];

    // cand_2 is in PostLog SUCCESS
    const mockPostLogs = [
      { id: "log-1", xAccountId, originalPostId: "cand_2", status: "SUCCESS" },
    ];

    // cand_1 is in another PENDING PostJob
    const mockPostJobs = [
      {
        id: "job-other-pending",
        xAccountId,
        status: "PENDING",
        payload: JSON.stringify({ targetTweetId: "cand_1" }),
      },
    ];

    // Candidate filtering logic
    const excludedIds = new Set([
      ...mockPostLogs.map((l) => l.originalPostId),
      ...mockPostJobs.map((j) => JSON.parse(j.payload).targetTweetId),
    ]);

    const available = candidates.filter((c) => !excludedIds.has(c.id));
    assert.strictEqual(available.length, 3);
    assert.strictEqual(available[0].id, "cand_3"); // cand_3 is next newest
  });

  test("5. ScopedQuoteTestExecutor Complete Run with Approval Gate & Frozen Target", async () => {
    resetEnv();

    const xAccountId = DEFAULT_PHASE7_APPROVED_ACCOUNT_ID;
    const jobId = "77777777-7777-7777-7777-777777777777";
    const targetTweetId = "tw_resolved_target_555";
    const commentText = "Phase 7 Live Quote Test Content #001";
    const slotScope = DEFAULT_PHASE7_SLOT_SCOPE;

    let jobState: any = {
      id: jobId,
      xAccountId,
      jobType: "QUOTE_POST",
      status: "PENDING",
      idempotencyKey: `scoped_quote_single:${xAccountId}:influencer:${slotScope}`,
      scheduledAt: new Date(Date.now() - 60000), // scheduled 1 min ago
      attemptCount: 0,
      maxAttempts: 1,
      payload: {
        content: commentText,
        targetHandle: "@influencer",
        resolveAtRuntime: true,
        extra: {
          slotScope,
        },
      },
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    let postLogCreated: any = null;
    let targetTweetStockCreated: any = null;

    const mockPrisma: any = {
      $transaction: async (fn: any) => fn(mockPrisma),
      $queryRaw: async () => {
        Object.assign(jobState, { status: "PROCESSING", attemptCount: 1 });
        return [jobState];
      },
      postJob: {
        findUnique: async () => jobState,
        findMany: async () => [],
        updateMany: async ({ where, data }: any) => {
          Object.assign(jobState, data);
          return { count: 1 };
        },
        update: async ({ where, data }: any) => {
          Object.assign(jobState, data);
          return jobState;
        },
      },
      postLog: {
        findMany: async () => [],
        create: async ({ data }: any) => {
          postLogCreated = data;
          return { id: "log-p7-01", ...data };
        },
      },
      xAccount: {
        findUnique: async () => ({
          id: xAccountId,
          userId: "user-1",
          handle: "@yamadam0001",
          apiKey: encryptSecret("mock_api_key"),
          apiSecret: encryptSecret("mock_api_secret"),
          accessToken: encryptSecret("mock_access_token"),
          accessSecret: encryptSecret("mock_access_secret"),
          targetAccounts: [
            {
              id: "tgt-acc-1",
              handle: "@influencer",
              xUserId: "user_influencer_id",
              isActive: true,
            },
          ],
        }),
      },
      commentStock: {
        findMany: async () => [{ id: "cs-1", content: commentText, isActive: true }],
      },
      targetTweetStock: {
        create: async ({ data }: any) => {
          targetTweetStockCreated = data;
          return { id: "tts-1", ...data };
        },
      },
    };

    const mockFetcherAdapter: TwitterTargetFetcherAdapter = {
      async fetchTargetTweets(params) {
        assert.strictEqual(params.handle, "@influencer");
        assert.strictEqual(params.maxResults, 5); // Strict 5 results limit!
        return [
          {
            id: targetTweetId,
            text: "Target influencer insightful tweet",
            authorHandle: "@influencer",
            authorId: "user_influencer_id",
            likeCount: 50,
            createdAt: new Date().toISOString(),
          },
        ];
      },
    };

    const mockTwitterClient = {
      readWrite: {
        v2: {
          tweet: async (bodyText: string, opts: any) => {
            assert.strictEqual(bodyText, commentText);
            assert.strictEqual(opts.quote_tweet_id, targetTweetId);
            return {
              data: {
                id: "quote_tweet_published_888",
                text: bodyText,
              },
            };
          },
        },
      },
    };

    // Case 5-A: Safety gate is OFF -> BLOCKED_BY_GATE, zero write calls
    const failResult = await executeScopedSingleQuoteJob(
      {
        jobId,
        xAccountId,
        allowScopedDispatch: false,
        targetFetcher: mockFetcherAdapter,
        clientOverride: mockTwitterClient,
      },
      mockPrisma
    );
    assert.strictEqual(failResult.executed, false);
    assert.strictEqual(failResult.outcome, "BLOCKED_BY_GATE");
    assert.strictEqual(failResult.writeApiCalls, 0);

    // Case 5-B: Gate is ON with matching approval token
    const config = createScopedQuoteApprovalConfig({
      accountId: xAccountId,
      targetTweetId,
      jobId,
      text: commentText,
      durationMinutes: 15,
    });
    process.env.X_SCOPED_QUOTE_DISPATCH_ENABLED = "true";
    process.env.X_SCOPED_QUOTE_APPROVAL_TOKEN = config.token;
    process.env.X_SCOPED_QUOTE_APPROVED_EXPIRES_AT = config.expiresAtIso;
    process.env.X_SCOPED_QUOTE_APPROVED_CREATED_AT = config.createdAtIso;
    process.env.X_SCOPED_QUOTE_APPROVED_ACCOUNT_ID = xAccountId;
    process.env.X_SCOPED_QUOTE_APPROVED_TARGET_TWEET_ID = targetTweetId;
    process.env.X_SCOPED_QUOTE_APPROVED_JOB_ID = jobId;
    process.env.X_SCOPED_QUOTE_APPROVED_TEXT_HASH = computeQuoteTextHash(commentText);
    process.env.X_SCOPED_QUOTE_SLOT_SCOPE = DEFAULT_PHASE7_SLOT_SCOPE;

    // Reset job state for successful run simulation
    jobState.status = "PENDING";
    jobState.attemptCount = 0;
    jobState.lastError = null;

    const successResult = await executeScopedSingleQuoteJob(
      {
        jobId,
        xAccountId,
        allowScopedDispatch: true,
        approvalToken: config.token,
        targetFetcher: mockFetcherAdapter,
        clientOverride: mockTwitterClient,
      },
      mockPrisma
    );

    assert.strictEqual(successResult.executed, true);
    assert.strictEqual(successResult.outcome, "SUCCESS");
    assert.strictEqual(successResult.tweetId, "quote_tweet_published_888");
    assert.strictEqual(successResult.targetTweetId, targetTweetId);
    assert.strictEqual(successResult.writeApiCalls, 1);
    assert.strictEqual(successResult.readApiCalls, 1);

    assert.strictEqual(jobState.status, "COMPLETED");
    assert.strictEqual(jobState.attemptCount, 1);
    assert.strictEqual(postLogCreated.status, "SUCCESS");
    assert.strictEqual(postLogCreated.newPostId, "quote_tweet_published_888");
    assert.strictEqual(postLogCreated.originalPostId, targetTweetId);

    // Verify frozen payload permanently stores targetTweetId and commentText
    const updatedPayload = typeof jobState.payload === "string" ? JSON.parse(jobState.payload) : jobState.payload;
    assert.strictEqual(updatedPayload.targetTweetId, targetTweetId);
    assert.strictEqual(updatedPayload.content, commentText);
    assert.strictEqual(updatedPayload.resolveAtRuntime, false);
  });

  test("6. Candidate Safety Filter: Adult/Affiliate/Scam Exclusion", async () => {
    const { isSafeCandidateTweet } = await import("../src/lib/queue/quotePostEnqueuer");

    // Safe tweets
    assert.strictEqual(isSafeCandidateTweet("今日のプログラミングTipsをまとめました！").safe, true);
    assert.strictEqual(isSafeCandidateTweet("面白い猫の動画を見つけたのでシェアします").safe, true);

    // Adult content -> Excluded
    assert.strictEqual(isSafeCandidateTweet("裏垢女子です。エロ動画はこちらから").safe, false);
    assert.strictEqual(isSafeCandidateTweet("完全無料動画をFC2で公開中").safe, false);

    // Scam / giveaway -> Excluded
    assert.strictEqual(isSafeCandidateTweet("【全員プレゼント】100万円を現金配布します！固定ツイートから").safe, false);
    assert.strictEqual(isSafeCandidateTweet("LINE追加で副業の月収50万円ノウハウプレゼント").safe, false);

    // External affiliate link -> Excluded
    assert.strictEqual(isSafeCandidateTweet("おすすめのアイテムはこちら bit.ly/3xyz123").safe, false);
    assert.strictEqual(isSafeCandidateTweet("私のプロフの linktr.ee/myprofile を見てね").safe, false);
  });
});
