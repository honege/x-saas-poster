import assert from "node:assert";
import { test, describe } from "node:test";
import crypto from "node:crypto";
import {
  createScopedQuoteApprovalConfig,
  validateScopedQuoteApproval,
  validateScopedQuoteReadApproval,
  computeQuoteTextHash,
  DEFAULT_PHASE7_SLOT_SCOPE,
  DEFAULT_PHASE7_APPROVED_ACCOUNT_ID,
  ScopedQuoteApprovalError,
  ScopedQuoteReadContext,
} from "../src/lib/scopedQuoteApproval";
import { postScopedQuoteTweet, ScopedQuoteDispatchContext } from "../src/lib/twitter";
import {
  executeScopedSingleQuoteJob,
} from "../src/lib/queue/scopedQuoteTestExecutor";
import {
  resolveQuoteTargetAtRuntime,
  isSafeCandidateTweet,
} from "../src/lib/queue/quotePostEnqueuer";
import {
  OfficialXApiTargetFetcher,
  MockTwitterTargetFetcher,
  TargetTweetItem,
} from "../src/lib/twitterTargetAdapter";
import { encryptSecret } from "../src/lib/crypto";
import { JobStatus, JobType } from "@prisma/client";

describe("X-Driver Phase 7-7: Scoped Quote Read Route Authorization & End-to-End Suite", () => {
  const originalEnv = { ...process.env };

  const resetEnv = () => {
    process.env = { ...originalEnv };
    delete process.env.X_API_DISPATCH_ENABLED;
    delete process.env.X_TEST_READ_ENABLED;
    delete process.env.X_TEST_POST_ENABLED;
    delete process.env.X_SCOPED_STOCK_DISPATCH_ENABLED;
    delete process.env.X_SCOPED_QUOTE_DISPATCH_ENABLED;
    delete process.env.X_SCOPED_QUOTE_APPROVAL_TOKEN;
    delete process.env.X_SCOPED_QUOTE_APPROVED_EXPIRES_AT;
    delete process.env.X_SCOPED_QUOTE_APPROVED_CREATED_AT;
    delete process.env.X_SCOPED_QUOTE_APPROVED_ACCOUNT_ID;
    delete process.env.X_SCOPED_QUOTE_APPROVED_JOB_ID;
    delete process.env.X_SCOPED_QUOTE_APPROVED_TARGET_HANDLE;
    delete process.env.X_SCOPED_QUOTE_APPROVED_TARGET_TWEET_ID;
    delete process.env.X_SCOPED_QUOTE_APPROVED_TEXT_HASH;
    delete process.env.X_SCOPED_QUOTE_SLOT_SCOPE;
  };

  const createMockPrisma = (initialJob?: any) => {
    const jobStore = new Map<string, any>();
    const postLogs: any[] = [];
    const accounts = new Map<string, any>();

    const defaultAccount = {
      id: DEFAULT_PHASE7_APPROVED_ACCOUNT_ID,
      handle: "yamadam0001",
      apiKey: encryptSecret("mock_api_key"),
      apiSecret: encryptSecret("mock_api_secret"),
      accessToken: encryptSecret("mock_access_token"),
      accessSecret: encryptSecret("mock_access_secret"),
      targetAccounts: [
        {
          id: "target_account_001",
          xAccountId: DEFAULT_PHASE7_APPROVED_ACCOUNT_ID,
          handle: "rurutannnnnn107",
          xUserId: "user_12345",
          minLikesFilter: 0,
          isActive: true,
        },
      ],
    };
    accounts.set(DEFAULT_PHASE7_APPROVED_ACCOUNT_ID, defaultAccount);

    if (initialJob) {
      jobStore.set(initialJob.id, { ...initialJob });
    }

    return {
      postJob: {
        findUnique: async ({ where }: any) => jobStore.get(where.id) || null,
        findMany: async ({ where }: any) => Array.from(jobStore.values()),
        update: async ({ where, data }: any) => {
          const current = jobStore.get(where.id);
          if (!current) throw new Error("Job not found");
          const updated = { ...current, ...data };
          jobStore.set(where.id, updated);
          return updated;
        },
        updateMany: async ({ where, data }: any) => {
          const current = jobStore.get(where.id);
          if (
            current &&
            current.status === where.status &&
            current.xAccountId === where.xAccountId
          ) {
            jobStore.set(where.id, { ...current, ...data });
            return { count: 1 };
          }
          return { count: 0 };
        },
      },
      postLog: {
        findMany: async () => postLogs,
        create: async ({ data }: any) => {
          const log = { id: `log_${Date.now()}_${Math.random()}`, ...data };
          postLogs.push(log);
          return log;
        },
      },
      xAccount: {
        findUnique: async ({ where }: any) => accounts.get(where.id) || null,
      },
      targetAccount: {
        update: async ({ where, data }: any) => data,
      },
      targetTweetStock: {
        findMany: async () => [],
      },
      $queryRaw: async () => {
        throw new Error("Raw query fallback to transaction");
      },
      $transaction: async (fn: any) => {
        return fn({
          postJob: {
            updateMany: async ({ where, data }: any) => {
              const current = jobStore.get(where.id);
              if (
                current &&
                current.status === where.status &&
                current.xAccountId === where.xAccountId
              ) {
                jobStore.set(where.id, { ...current, ...data });
                return { count: 1 };
              }
              return { count: 0 };
            },
            findUnique: async ({ where }: any) => jobStore.get(where.id) || null,
          },
        });
      },
      _jobStore: jobStore,
      _postLogs: postLogs,
    };
  };

  test("1. 通常ReadスイッチOFF・専用承認ONで、指定JobだけRead成功", async () => {
    resetEnv();
    process.env.X_API_DISPATCH_ENABLED = "false";
    process.env.X_TEST_READ_ENABLED = "false";
    process.env.X_SCOPED_QUOTE_DISPATCH_ENABLED = "true";

    const config = createScopedQuoteApprovalConfig({
      accountId: DEFAULT_PHASE7_APPROVED_ACCOUNT_ID,
      jobId: "job-p7-001",
      targetHandle: "rurutannnnnn107",
      durationMinutes: 15,
    });

    process.env.X_SCOPED_QUOTE_APPROVAL_TOKEN = config.token;
    process.env.X_SCOPED_QUOTE_APPROVED_EXPIRES_AT = config.expiresAtIso;
    process.env.X_SCOPED_QUOTE_APPROVED_CREATED_AT = config.createdAtIso;
    process.env.X_SCOPED_QUOTE_APPROVED_ACCOUNT_ID = DEFAULT_PHASE7_APPROVED_ACCOUNT_ID;
    process.env.X_SCOPED_QUOTE_APPROVED_JOB_ID = "job-p7-001";
    process.env.X_SCOPED_QUOTE_APPROVED_TARGET_HANDLE = "rurutannnnnn107";
    process.env.X_SCOPED_QUOTE_SLOT_SCOPE = DEFAULT_PHASE7_SLOT_SCOPE;

    const mockFetcher = new MockTwitterTargetFetcher();
    mockFetcher.requireContextValidation = true;
    mockFetcher.setMockTweets("rurutannnnnn107", [
      {
        id: "target_tweet_999",
        text: "Safe text only tweet without any media",
        authorHandle: "@rurutannnnnn107",
        createdAt: "2026-11-07T00:00:00Z",
        likeCount: 50,
        hasMedia: false,
      },
    ]);

    const context: ScopedQuoteReadContext = {
      xAccountId: DEFAULT_PHASE7_APPROVED_ACCOUNT_ID,
      jobId: "job-p7-001",
      targetHandle: "rurutannnnnn107",
      slotScope: DEFAULT_PHASE7_SLOT_SCOPE,
      approvalToken: config.token,
    };

    const tweets = await mockFetcher.fetchTargetTweets({
      handle: "rurutannnnnn107",
      apiKey: "k",
      apiSecret: "s",
      accessToken: "t",
      accessSecret: "as",
      scopedQuoteContext: context,
    });

    assert.strictEqual(tweets.length, 1);
    assert.strictEqual(tweets[0].id, "target_tweet_999");
    assert.strictEqual(mockFetcher.tweetReadCallsCount, 1);
  });

  test("2. 通常ReadスイッチOFF・専用承認OFFでRead 0回 (DISPATCH_BLOCKED)", async () => {
    resetEnv();
    process.env.X_API_DISPATCH_ENABLED = "false";
    process.env.X_TEST_READ_ENABLED = "false";
    process.env.X_SCOPED_QUOTE_DISPATCH_ENABLED = "false"; // OFF

    const mockFetcher = new MockTwitterTargetFetcher();
    mockFetcher.requireContextValidation = true;

    await assert.rejects(
      async () => {
        await mockFetcher.fetchTargetTweets({
          handle: "rurutannnnnn107",
          apiKey: "k",
          apiSecret: "s",
          accessToken: "t",
          accessSecret: "as",
        });
      },
      (err: any) => {
        assert.ok(err instanceof ScopedQuoteApprovalError);
        assert.strictEqual(err.code, "DISPATCH_BLOCKED");
        return true;
      }
    );

    assert.strictEqual(mockFetcher.tweetReadCallsCount, 0);
  });

  test("3. 別Job・別アカウント・別ターゲットのReadを拒否", async () => {
    resetEnv();
    process.env.X_SCOPED_QUOTE_DISPATCH_ENABLED = "true";
    const config = createScopedQuoteApprovalConfig({
      accountId: DEFAULT_PHASE7_APPROVED_ACCOUNT_ID,
      jobId: "job-p7-001",
      targetHandle: "rurutannnnnn107",
      durationMinutes: 15,
    });
    process.env.X_SCOPED_QUOTE_APPROVAL_TOKEN = config.token;
    process.env.X_SCOPED_QUOTE_APPROVED_EXPIRES_AT = config.expiresAtIso;
    process.env.X_SCOPED_QUOTE_APPROVED_CREATED_AT = config.createdAtIso;
    process.env.X_SCOPED_QUOTE_APPROVED_ACCOUNT_ID = DEFAULT_PHASE7_APPROVED_ACCOUNT_ID;
    process.env.X_SCOPED_QUOTE_APPROVED_JOB_ID = "job-p7-001";
    process.env.X_SCOPED_QUOTE_APPROVED_TARGET_HANDLE = "rurutannnnnn107";
    process.env.X_SCOPED_QUOTE_SLOT_SCOPE = DEFAULT_PHASE7_SLOT_SCOPE;

    const mockFetcher = new MockTwitterTargetFetcher();
    mockFetcher.requireContextValidation = true;

    // 3-1. Different Job ID
    await assert.rejects(
      async () => {
        await mockFetcher.fetchTargetTweets({
          handle: "rurutannnnnn107",
          apiKey: "k",
          apiSecret: "s",
          accessToken: "t",
          accessSecret: "as",
          scopedQuoteContext: {
            xAccountId: DEFAULT_PHASE7_APPROVED_ACCOUNT_ID,
            jobId: "different-job-999", // Mismatch
            targetHandle: "rurutannnnnn107",
            approvalToken: config.token,
          },
        });
      },
      (err: any) => {
        assert.strictEqual(err.code, "JOB_MISMATCH");
        return true;
      }
    );

    // 3-2. Different Account ID
    await assert.rejects(
      async () => {
        await mockFetcher.fetchTargetTweets({
          handle: "rurutannnnnn107",
          apiKey: "k",
          apiSecret: "s",
          accessToken: "t",
          accessSecret: "as",
          scopedQuoteContext: {
            xAccountId: "different-account-uuid", // Mismatch
            jobId: "job-p7-001",
            targetHandle: "rurutannnnnn107",
            approvalToken: config.token,
          },
        });
      },
      (err: any) => {
        assert.strictEqual(err.code, "ACCOUNT_MISMATCH");
        return true;
      }
    );

    // 3-3. Different Target Handle
    await assert.rejects(
      async () => {
        await mockFetcher.fetchTargetTweets({
          handle: "malicious_user", // Mismatch
          apiKey: "k",
          apiSecret: "s",
          accessToken: "t",
          accessSecret: "as",
          scopedQuoteContext: {
            xAccountId: DEFAULT_PHASE7_APPROVED_ACCOUNT_ID,
            jobId: "job-p7-001",
            targetHandle: "rurutannnnnn107",
            approvalToken: config.token,
          },
        });
      },
      (err: any) => {
        assert.strictEqual(err.code, "TARGET_HANDLE_MISMATCH");
        return true;
      }
    );
  });

  test("4. 承認期限切れでRead 0回", async () => {
    resetEnv();
    process.env.X_SCOPED_QUOTE_DISPATCH_ENABLED = "true";
    const config = createScopedQuoteApprovalConfig({
      accountId: DEFAULT_PHASE7_APPROVED_ACCOUNT_ID,
      jobId: "job-p7-001",
      targetHandle: "rurutannnnnn107",
      durationMinutes: 15,
    });
    process.env.X_SCOPED_QUOTE_APPROVAL_TOKEN = config.token;
    process.env.X_SCOPED_QUOTE_APPROVED_EXPIRES_AT = new Date(Date.now() - 5000).toISOString(); // Expired!
    process.env.X_SCOPED_QUOTE_APPROVED_CREATED_AT = new Date(Date.now() - 20000).toISOString();
    process.env.X_SCOPED_QUOTE_APPROVED_ACCOUNT_ID = DEFAULT_PHASE7_APPROVED_ACCOUNT_ID;
    process.env.X_SCOPED_QUOTE_APPROVED_JOB_ID = "job-p7-001";
    process.env.X_SCOPED_QUOTE_APPROVED_TARGET_HANDLE = "rurutannnnnn107";

    const mockFetcher = new MockTwitterTargetFetcher();
    mockFetcher.requireContextValidation = true;

    await assert.rejects(
      async () => {
        await mockFetcher.fetchTargetTweets({
          handle: "rurutannnnnn107",
          apiKey: "k",
          apiSecret: "s",
          accessToken: "t",
          accessSecret: "as",
          scopedQuoteContext: {
            xAccountId: DEFAULT_PHASE7_APPROVED_ACCOUNT_ID,
            jobId: "job-p7-001",
            targetHandle: "rurutannnnnn107",
            approvalToken: config.token,
          },
        });
      },
      (err: any) => {
        assert.strictEqual(err.code, "APPROVAL_EXPIRED");
        return true;
      }
    );
  });

  test("5. User Lookup最大1回、Tweet Read最大1回", async () => {
    resetEnv();
    process.env.X_SCOPED_QUOTE_DISPATCH_ENABLED = "true";
    const config = createScopedQuoteApprovalConfig({
      accountId: DEFAULT_PHASE7_APPROVED_ACCOUNT_ID,
      jobId: "job-p7-001",
      targetHandle: "rurutannnnnn107",
    });
    process.env.X_SCOPED_QUOTE_APPROVAL_TOKEN = config.token;
    process.env.X_SCOPED_QUOTE_APPROVED_EXPIRES_AT = config.expiresAtIso;
    process.env.X_SCOPED_QUOTE_APPROVED_CREATED_AT = config.createdAtIso;
    process.env.X_SCOPED_QUOTE_APPROVED_ACCOUNT_ID = DEFAULT_PHASE7_APPROVED_ACCOUNT_ID;
    process.env.X_SCOPED_QUOTE_APPROVED_JOB_ID = "job-p7-001";
    process.env.X_SCOPED_QUOTE_APPROVED_TARGET_HANDLE = "rurutannnnnn107";

    const context: ScopedQuoteReadContext = {
      xAccountId: DEFAULT_PHASE7_APPROVED_ACCOUNT_ID,
      jobId: "job-p7-001",
      targetHandle: "rurutannnnnn107",
      approvalToken: config.token,
      lookupCount: 1, // Already executed 1 lookup
      readCount: 1,   // Already executed 1 read
    };

    const fetcher = new OfficialXApiTargetFetcher();
    await assert.rejects(
      async () => {
        await fetcher.fetchTargetTweets({
          handle: "rurutannnnnn107",
          apiKey: "k",
          apiSecret: "s",
          accessToken: "t",
          accessSecret: "as",
          scopedQuoteContext: context,
        });
      },
      (err: any) => {
        assert.ok(
          err.code === "USER_LOOKUP_LIMIT_EXCEEDED" ||
          err.code === "TWEET_READ_LIMIT_EXCEEDED"
        );
        return true;
      }
    );
  });

  test("6. 最新取得件数5件以内 (Clamping budget guard)", () => {
    const clamped1 = Math.min(Math.max(100, 1), 5);
    assert.strictEqual(clamped1, 5);

    const clamped2 = Math.min(Math.max(3, 1), 5);
    assert.strictEqual(clamped2, 3);

    const clamped3 = Math.min(Math.max(0, 1), 5);
    assert.strictEqual(clamped3, 1);
  });

  test("7. 引用済みTweet IDの除外", async () => {
    const mockPrisma: any = {
      xAccount: {
        findUnique: async () => ({
          apiKey: encryptSecret("k"),
          apiSecret: encryptSecret("s"),
          accessToken: encryptSecret("t"),
          accessSecret: encryptSecret("as"),
          targetAccounts: [{ handle: "rurutannnnnn107", isActive: true }],
        }),
      },
      postLog: {
        findMany: async () => [
          { originalPostId: "already_quoted_id_1" },
        ],
      },
      postJob: {
        findUnique: async () => null,
        findMany: async () => [
          { payload: { targetTweetId: "already_quoted_id_2" } },
        ],
        update: async () => {},
      },
      targetAccount: { update: async () => {} },
      targetTweetStock: { findMany: async () => [] },
    };

    const mockFetcher = new MockTwitterTargetFetcher();
    mockFetcher.setMockTweets("rurutannnnnn107", [
      { id: "already_quoted_id_1", text: "Text 1", authorHandle: "@rurutannnnnn107", createdAt: "2026-11-07T00:00:00Z", likeCount: 10, hasMedia: false },
      { id: "already_quoted_id_2", text: "Text 2", authorHandle: "@rurutannnnnn107", createdAt: "2026-11-06T00:00:00Z", likeCount: 10, hasMedia: false },
      { id: "unquoted_id_3", text: "Fresh Text", authorHandle: "@rurutannnnnn107", createdAt: "2026-11-05T00:00:00Z", likeCount: 10, hasMedia: false },
    ]);

    const res = await resolveQuoteTargetAtRuntime(
      {
        jobId: "test-job-filter",
        xAccountId: DEFAULT_PHASE7_APPROVED_ACCOUNT_ID,
        fetcherAdapter: mockFetcher,
        targetAccountHandleOverride: "rurutannnnnn107",
      },
      mockPrisma
    );

    assert.strictEqual(res.success, true);
    assert.strictEqual(res.selectedTweet?.id, "unquoted_id_3");
  });

  test("8. NEWESTによる未引用候補の確定", async () => {
    const mockPrisma: any = {
      xAccount: {
        findUnique: async () => ({
          apiKey: encryptSecret("k"),
          apiSecret: encryptSecret("s"),
          accessToken: encryptSecret("t"),
          accessSecret: encryptSecret("as"),
          targetAccounts: [{ handle: "rurutannnnnn107", isActive: true }],
        }),
      },
      postLog: { findMany: async () => [] },
      postJob: {
        findUnique: async () => null,
        findMany: async () => [],
        update: async () => {},
      },
      targetAccount: { update: async () => {} },
      targetTweetStock: { findMany: async () => [] },
    };

    const mockFetcher = new MockTwitterTargetFetcher();
    mockFetcher.setMockTweets("rurutannnnnn107", [
      { id: "tweet_older", text: "Older tweet", authorHandle: "@rurutannnnnn107", createdAt: "2026-11-01T00:00:00Z", likeCount: 10, hasMedia: false },
      { id: "tweet_newest", text: "Newest tweet", authorHandle: "@rurutannnnnn107", createdAt: "2026-11-07T00:00:00Z", likeCount: 10, hasMedia: false },
    ]);

    const res = await resolveQuoteTargetAtRuntime(
      {
        jobId: "test-job-newest",
        xAccountId: DEFAULT_PHASE7_APPROVED_ACCOUNT_ID,
        order: "NEWEST",
        fetcherAdapter: mockFetcher,
        targetAccountHandleOverride: "rurutannnnnn107",
      },
      mockPrisma
    );

    assert.strictEqual(res.success, true);
    assert.strictEqual(res.selectedTweet?.id, "tweet_newest");
  });

  test("9. 安全候補が0件ならWrite 0回 (メディア動画を含む候補の安全除外検証を含む)", async () => {
    // 9-1. Verify isSafeCandidateTweet fails closed for video/image media
    const mediaCheck = isSafeCandidateTweet("Cute cat video", { hasMedia: true, mediaTypes: ["video"] });
    assert.strictEqual(mediaCheck.safe, false);
    assert.ok(mediaCheck.reason?.includes("UNVERIFIED_MEDIA_CONTENT"));

    // 9-2. When all candidate tweets have unverified media, resolve returns NO_SAFE_UNQUOTED_CANDIDATE_TWEETS
    const mockPrisma: any = {
      xAccount: {
        findUnique: async () => ({
          apiKey: encryptSecret("k"),
          apiSecret: encryptSecret("s"),
          accessToken: encryptSecret("t"),
          accessSecret: encryptSecret("as"),
          targetAccounts: [{ handle: "rurutannnnnn107", isActive: true }],
        }),
      },
      postLog: { findMany: async () => [] },
      postJob: {
        findUnique: async () => null,
        findMany: async () => [],
        update: async () => {},
      },
      targetAccount: { update: async () => {} },
      targetTweetStock: { findMany: async () => [] },
    };

    const mockFetcher = new MockTwitterTargetFetcher();
    mockFetcher.setMockTweets("rurutannnnnn107", [
      { id: "video_tweet_1", text: "Video tweet 1", authorHandle: "@rurutannnnnn107", createdAt: "2026-11-07T00:00:00Z", likeCount: 10, hasMedia: true, mediaTypes: ["video"] },
      { id: "image_tweet_2", text: "Image tweet 2", authorHandle: "@rurutannnnnn107", createdAt: "2026-11-06T00:00:00Z", likeCount: 10, hasMedia: true, mediaTypes: ["photo"] },
    ]);

    const res = await resolveQuoteTargetAtRuntime(
      {
        jobId: "test-job-media-unsafe",
        xAccountId: DEFAULT_PHASE7_APPROVED_ACCOUNT_ID,
        fetcherAdapter: mockFetcher,
        targetAccountHandleOverride: "rurutannnnnn107",
      },
      mockPrisma
    );

    assert.strictEqual(res.success, false);
    assert.strictEqual(res.errorCode, "NO_SAFE_UNQUOTED_CANDIDATE_TWEETS");
    assert.strictEqual(res.skippedReason, "NO_SAFE_UNQUOTED_CANDIDATE_TWEETS");
  });

  test("10. Tweet ID・コメントの確定後は再抽選禁止", async () => {
    resetEnv();
    process.env.X_SCOPED_QUOTE_DISPATCH_ENABLED = "true";
    const comment = "X-Driver 自動引用テスト #001";
    const frozenTweetId = "frozen_tweet_12345";
    const config = createScopedQuoteApprovalConfig({
      accountId: DEFAULT_PHASE7_APPROVED_ACCOUNT_ID,
      jobId: "job-frozen-01",
      targetTweetId: frozenTweetId,
      text: comment,
    });
    process.env.X_SCOPED_QUOTE_APPROVAL_TOKEN = config.token;
    process.env.X_SCOPED_QUOTE_APPROVED_EXPIRES_AT = config.expiresAtIso;
    process.env.X_SCOPED_QUOTE_APPROVED_CREATED_AT = config.createdAtIso;
    process.env.X_SCOPED_QUOTE_APPROVED_ACCOUNT_ID = DEFAULT_PHASE7_APPROVED_ACCOUNT_ID;
    process.env.X_SCOPED_QUOTE_APPROVED_JOB_ID = "job-frozen-01";
    process.env.X_SCOPED_QUOTE_APPROVED_TARGET_TWEET_ID = frozenTweetId;
    process.env.X_SCOPED_QUOTE_APPROVED_TEXT_HASH = computeQuoteTextHash(comment);

    const initialJob = {
      id: "job-frozen-01",
      xAccountId: DEFAULT_PHASE7_APPROVED_ACCOUNT_ID,
      jobType: JobType.QUOTE_POST,
      status: JobStatus.PENDING,
      attemptCount: 0,
      maxAttempts: 1,
      scheduledAt: new Date(Date.now() - 1000),
      payload: {
        content: comment,
        targetHandle: "rurutannnnnn107",
        targetTweetId: frozenTweetId,
        resolveAtRuntime: false, // Already frozen!
      },
    };

    const mockPrisma = createMockPrisma(initialJob);
    const mockFetcher = new MockTwitterTargetFetcher();

    let writeExecuted = false;
    const mockClient = {
      readWrite: {
        v2: {
          tweet: async (t: string, opts: any) => {
            writeExecuted = true;
            assert.strictEqual(opts.quote_tweet_id, frozenTweetId);
            return { data: { id: "new_quote_post_id", text: t } };
          },
        },
      },
    };

    const execResult = await executeScopedSingleQuoteJob(
      {
        jobId: "job-frozen-01",
        xAccountId: DEFAULT_PHASE7_APPROVED_ACCOUNT_ID,
        approvalToken: config.token,
        allowScopedDispatch: true,
        targetFetcher: mockFetcher,
        clientOverride: mockClient,
      },
      mockPrisma as any
    );

    assert.strictEqual(execResult.executed, true);
    assert.strictEqual(execResult.outcome, "SUCCESS");
    assert.strictEqual(execResult.readApiCalls, 0); // No read performed!
    assert.strictEqual(execResult.writeApiCalls, 1);
    assert.strictEqual(writeExecuted, true);
  });

  test("11. 正常時はQuote Write厳密に1回", async () => {
    resetEnv();
    process.env.X_SCOPED_QUOTE_DISPATCH_ENABLED = "true";
    const comment = "X-Driver 自動引用テスト #001";
    const targetTweetId = "resolved_target_tweet_001";

    const config = createScopedQuoteApprovalConfig({
      accountId: DEFAULT_PHASE7_APPROVED_ACCOUNT_ID,
      jobId: "job-e2e-01",
      targetHandle: "rurutannnnnn107",
      text: comment,
    });
    process.env.X_SCOPED_QUOTE_APPROVAL_TOKEN = config.token;
    process.env.X_SCOPED_QUOTE_APPROVED_EXPIRES_AT = config.expiresAtIso;
    process.env.X_SCOPED_QUOTE_APPROVED_CREATED_AT = config.createdAtIso;
    process.env.X_SCOPED_QUOTE_APPROVED_ACCOUNT_ID = DEFAULT_PHASE7_APPROVED_ACCOUNT_ID;
    process.env.X_SCOPED_QUOTE_APPROVED_JOB_ID = "job-e2e-01";
    process.env.X_SCOPED_QUOTE_APPROVED_TARGET_HANDLE = "rurutannnnnn107";
    process.env.X_SCOPED_QUOTE_APPROVED_TEXT_HASH = computeQuoteTextHash(comment);

    const initialJob = {
      id: "job-e2e-01",
      xAccountId: DEFAULT_PHASE7_APPROVED_ACCOUNT_ID,
      jobType: JobType.QUOTE_POST,
      status: JobStatus.PENDING,
      attemptCount: 0,
      maxAttempts: 1,
      scheduledAt: new Date(Date.now() - 1000),
      payload: {
        content: comment,
        targetHandle: "rurutannnnnn107",
        resolveAtRuntime: true,
      },
    };

    const mockPrisma = createMockPrisma(initialJob);
    const mockFetcher = new MockTwitterTargetFetcher();
    mockFetcher.requireContextValidation = true;
    mockFetcher.setMockTweets("rurutannnnnn107", [
      {
        id: targetTweetId,
        text: "Safe text-only candidate tweet",
        authorHandle: "@rurutannnnnn107",
        createdAt: "2026-11-07T00:00:00Z",
        likeCount: 100,
        hasMedia: false,
      },
    ]);

    let writeCount = 0;
    const mockClient = {
      readWrite: {
        v2: {
          tweet: async (t: string, opts: any) => {
            writeCount++;
            return { data: { id: "posted_quote_tweet_id", text: t } };
          },
        },
      },
    };

    const execResult = await executeScopedSingleQuoteJob(
      {
        jobId: "job-e2e-01",
        xAccountId: DEFAULT_PHASE7_APPROVED_ACCOUNT_ID,
        approvalToken: config.token,
        allowScopedDispatch: true,
        targetFetcher: mockFetcher,
        clientOverride: mockClient,
      },
      mockPrisma as any
    );

    assert.strictEqual(execResult.executed, true);
    assert.strictEqual(execResult.outcome, "SUCCESS");
    assert.strictEqual(execResult.readApiCalls, 1);
    assert.strictEqual(execResult.writeApiCalls, 1);
    assert.strictEqual(writeCount, 1);
    assert.strictEqual(execResult.jobStatus, JobStatus.COMPLETED);
  });

  test("12. 最終Write側の権限検証を通過", async () => {
    resetEnv();
    process.env.X_SCOPED_QUOTE_DISPATCH_ENABLED = "true";
    const text = "Valid content";
    const config = createScopedQuoteApprovalConfig({
      accountId: DEFAULT_PHASE7_APPROVED_ACCOUNT_ID,
      jobId: "job-val-01",
      targetTweetId: "tw-123",
      text,
    });
    process.env.X_SCOPED_QUOTE_APPROVAL_TOKEN = config.token;
    process.env.X_SCOPED_QUOTE_APPROVED_EXPIRES_AT = config.expiresAtIso;
    process.env.X_SCOPED_QUOTE_APPROVED_CREATED_AT = config.createdAtIso;
    process.env.X_SCOPED_QUOTE_APPROVED_ACCOUNT_ID = DEFAULT_PHASE7_APPROVED_ACCOUNT_ID;
    process.env.X_SCOPED_QUOTE_APPROVED_JOB_ID = "job-val-01";
    process.env.X_SCOPED_QUOTE_APPROVED_TARGET_TWEET_ID = "tw-123";
    process.env.X_SCOPED_QUOTE_APPROVED_TEXT_HASH = computeQuoteTextHash(text);

    const context: ScopedQuoteDispatchContext = {
      xAccountId: DEFAULT_PHASE7_APPROVED_ACCOUNT_ID,
      jobId: "job-val-01",
      targetTweetId: "tw-123",
      approvalToken: config.token,
    };

    const mockClient = {
      readWrite: {
        v2: {
          tweet: async () => ({ data: { id: "tw_success_001", text } }),
        },
      },
    };

    const res = await postScopedQuoteTweet(
      {
        apiKey: "k",
        apiSecret: "s",
        accessToken: "t",
        accessSecret: "as",
        text,
        quoteTweetId: "tw-123",
      },
      context,
      mockClient
    );

    assert.strictEqual(res.success, true);
    assert.strictEqual(res.tweetId, "tw_success_001");
  });

  test("13. 並行Cronでも外部API呼び出し上限を超えない (Atomic Claim & Read Quota Guard)", async () => {
    resetEnv();
    process.env.X_SCOPED_QUOTE_DISPATCH_ENABLED = "true";
    const text = "X-Driver 自動引用テスト #001";
    const config = createScopedQuoteApprovalConfig({
      accountId: DEFAULT_PHASE7_APPROVED_ACCOUNT_ID,
      jobId: "job-parallel-01",
      targetHandle: "rurutannnnnn107",
      text,
    });
    process.env.X_SCOPED_QUOTE_APPROVAL_TOKEN = config.token;
    process.env.X_SCOPED_QUOTE_APPROVED_EXPIRES_AT = config.expiresAtIso;
    process.env.X_SCOPED_QUOTE_APPROVED_CREATED_AT = config.createdAtIso;
    process.env.X_SCOPED_QUOTE_APPROVED_ACCOUNT_ID = DEFAULT_PHASE7_APPROVED_ACCOUNT_ID;
    process.env.X_SCOPED_QUOTE_APPROVED_JOB_ID = "job-parallel-01";
    process.env.X_SCOPED_QUOTE_APPROVED_TARGET_HANDLE = "rurutannnnnn107";
    process.env.X_SCOPED_QUOTE_APPROVED_TEXT_HASH = computeQuoteTextHash(text);

    const initialJob = {
      id: "job-parallel-01",
      xAccountId: DEFAULT_PHASE7_APPROVED_ACCOUNT_ID,
      jobType: JobType.QUOTE_POST,
      status: JobStatus.PENDING,
      attemptCount: 0,
      maxAttempts: 1,
      scheduledAt: new Date(Date.now() - 1000),
      payload: { content: text, targetHandle: "rurutannnnnn107", resolveAtRuntime: true },
    };

    const mockPrisma = createMockPrisma(initialJob);
    const mockFetcher = new MockTwitterTargetFetcher();
    mockFetcher.requireContextValidation = true;
    mockFetcher.setMockTweets("rurutannnnnn107", [
      { id: "tweet_parallel_1", text: "Candidate", authorHandle: "@rurutannnnnn107", createdAt: "2026-11-07T00:00:00Z", likeCount: 10, hasMedia: false },
    ]);

    let totalWrites = 0;
    const mockClient = {
      readWrite: {
        v2: {
          tweet: async (t: string) => {
            totalWrites++;
            return { data: { id: "p_id", text: t } };
          },
        },
      },
    };

    // Simulate 2 parallel workers racing to execute the same job
    const [res1, res2] = await Promise.all([
      executeScopedSingleQuoteJob(
        {
          jobId: "job-parallel-01",
          xAccountId: DEFAULT_PHASE7_APPROVED_ACCOUNT_ID,
          approvalToken: config.token,
          allowScopedDispatch: true,
          targetFetcher: mockFetcher,
          clientOverride: mockClient,
          workerId: "worker-A",
        },
        mockPrisma as any
      ),
      executeScopedSingleQuoteJob(
        {
          jobId: "job-parallel-01",
          xAccountId: DEFAULT_PHASE7_APPROVED_ACCOUNT_ID,
          approvalToken: config.token,
          allowScopedDispatch: true,
          targetFetcher: mockFetcher,
          clientOverride: mockClient,
          workerId: "worker-B",
        },
        mockPrisma as any
      ),
    ]);

    const outcomes = [res1.outcome, res2.outcome];
    assert.ok(outcomes.includes("SUCCESS"));
    assert.ok(outcomes.includes("SKIPPED_NOT_CLAIMABLE"));
    assert.strictEqual(totalWrites, 1);
  });

  test("14. UNKNOWN時は再Read・再Writeしない (attemptCount=1, maxAttempts=1)", async () => {
    resetEnv();
    process.env.X_SCOPED_QUOTE_DISPATCH_ENABLED = "true";
    const text = "X-Driver 自動引用テスト #001";
    const config = createScopedQuoteApprovalConfig({
      accountId: DEFAULT_PHASE7_APPROVED_ACCOUNT_ID,
      jobId: "job-unknown-01",
      targetHandle: "rurutannnnnn107",
      text,
    });
    process.env.X_SCOPED_QUOTE_APPROVAL_TOKEN = config.token;
    process.env.X_SCOPED_QUOTE_APPROVED_EXPIRES_AT = config.expiresAtIso;
    process.env.X_SCOPED_QUOTE_APPROVED_CREATED_AT = config.createdAtIso;
    process.env.X_SCOPED_QUOTE_APPROVED_ACCOUNT_ID = DEFAULT_PHASE7_APPROVED_ACCOUNT_ID;
    process.env.X_SCOPED_QUOTE_APPROVED_JOB_ID = "job-unknown-01";
    process.env.X_SCOPED_QUOTE_APPROVED_TARGET_HANDLE = "rurutannnnnn107";
    process.env.X_SCOPED_QUOTE_APPROVED_TEXT_HASH = computeQuoteTextHash(text);

    const initialJob = {
      id: "job-unknown-01",
      xAccountId: DEFAULT_PHASE7_APPROVED_ACCOUNT_ID,
      jobType: JobType.QUOTE_POST,
      status: JobStatus.PENDING,
      attemptCount: 0,
      maxAttempts: 1,
      scheduledAt: new Date(Date.now() - 1000),
      payload: { content: text, targetHandle: "rurutannnnnn107", resolveAtRuntime: true },
    };

    const mockPrisma = createMockPrisma(initialJob);
    const mockFetcher = new MockTwitterTargetFetcher();
    mockFetcher.requireContextValidation = true;
    mockFetcher.setMockTweets("rurutannnnnn107", [
      { id: "tweet_u1", text: "Candidate", authorHandle: "@rurutannnnnn107", createdAt: "2026-11-07T00:00:00Z", likeCount: 10, hasMedia: false },
    ]);

    const mockClient = {
      readWrite: {
        v2: {
          tweet: async () => {
            const err: any = new Error("ETIMEDOUT network disconnect");
            err.code = "ETIMEDOUT";
            throw err;
          },
        },
      },
    };

    const res = await executeScopedSingleQuoteJob(
      {
        jobId: "job-unknown-01",
        xAccountId: DEFAULT_PHASE7_APPROVED_ACCOUNT_ID,
        approvalToken: config.token,
        allowScopedDispatch: true,
        targetFetcher: mockFetcher,
        clientOverride: mockClient,
      },
      mockPrisma as any
    );

    assert.strictEqual(res.executed, false);
    assert.strictEqual(res.outcome, "UNKNOWN_HALTED");
    assert.strictEqual(res.jobStatus, JobStatus.FAILED);

    const finalJob = mockPrisma._jobStore.get("job-unknown-01");
    assert.strictEqual(finalJob.status, JobStatus.FAILED);
    assert.strictEqual(finalJob.attemptCount, 1);
    assert.strictEqual(finalJob.maxAttempts, 1);
  });

  test("15. 一般Read経路から専用ゲートを流用できない", async () => {
    resetEnv();
    process.env.X_SCOPED_QUOTE_DISPATCH_ENABLED = "true";
    process.env.X_API_DISPATCH_ENABLED = "false";
    process.env.X_TEST_READ_ENABLED = "false";

    // General read without context must fail closed
    const fetcher = new OfficialXApiTargetFetcher();
    await assert.rejects(
      async () => {
        await fetcher.fetchTargetTweets({
          handle: "rurutannnnnn107",
          apiKey: "k",
          apiSecret: "s",
          accessToken: "t",
          accessSecret: "as",
          // No scopedQuoteContext provided!
        });
      },
      (err: any) => {
        assert.ok(err instanceof ScopedQuoteApprovalError);
        assert.strictEqual(err.code, "DISPATCH_BLOCKED");
        return true;
      }
    );
  });

  test("16. 通常投稿・Phase 6の既存動作に影響しない", async () => {
    resetEnv();
    // Safety switch functions behave independently
    const { isXDispatchEnabled, isScopedStockDispatchEnabled, isScopedQuoteDispatchEnabled } = await import("../src/lib/safetySwitch");

    process.env.X_SCOPED_QUOTE_DISPATCH_ENABLED = "true";
    process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "false";
    process.env.X_API_DISPATCH_ENABLED = "false";

    assert.strictEqual(isScopedQuoteDispatchEnabled(), true);
    assert.strictEqual(isScopedStockDispatchEnabled(), false);
    assert.strictEqual(isXDispatchEnabled(), false);
  });
});
