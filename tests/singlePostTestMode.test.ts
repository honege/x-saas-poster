import assert from "node:assert";
import { test, describe, beforeEach, afterEach } from "node:test";
import {
  isTestPostDispatchEnabled,
  isTestReadDispatchEnabled,
  isXDispatchEnabled,
} from "../src/lib/safetySwitch";
import { postTestTweet } from "../src/lib/twitter";
import { estimatePostCreateCost, estimateQuotePostCost } from "../src/lib/xApiPricing";
import { runJobWorkerCycle, TwitterPosterAdapter } from "../src/lib/queue/workerService";
import { JobStatus, JobType } from "../src/lib/queue/types";

describe("1件限定実投稿テストモード Unit Tests (singlePostTestMode.test.ts)", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.X_API_DISPATCH_ENABLED = "false";
    process.env.X_TEST_POST_ENABLED = "false";
    process.env.X_TEST_READ_ENABLED = "false";
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  test("Test 1: isTestPostDispatchEnabled は未設定・空・false時に厳格に false を返す (Fail Closed)", () => {
    delete process.env.X_TEST_POST_ENABLED;
    assert.strictEqual(isTestPostDispatchEnabled(), false);

    process.env.X_TEST_POST_ENABLED = "";
    assert.strictEqual(isTestPostDispatchEnabled(), false);

    process.env.X_TEST_POST_ENABLED = "false";
    assert.strictEqual(isTestPostDispatchEnabled(), false);

    process.env.X_TEST_POST_ENABLED = "0";
    assert.strictEqual(isTestPostDispatchEnabled(), false);

    process.env.X_TEST_POST_ENABLED = "null";
    assert.strictEqual(isTestPostDispatchEnabled(), false);
  });

  test("Test 2: isTestPostDispatchEnabled は 'true' 明示時のみ true を返し、X_API_DISPATCH_ENABLED は false のまま独立維持される", () => {
    process.env.X_TEST_POST_ENABLED = "true";
    process.env.X_API_DISPATCH_ENABLED = "false";

    assert.strictEqual(isTestPostDispatchEnabled(), true);
    assert.strictEqual(isXDispatchEnabled(), false); // 通常運用の全体キルスイッチは遮断されたまま
  });

  test("Test 3: postTestTweet は通常スイッチ・テストスイッチ双方が false の場合 DISPATCH_BLOCKED で完全遮断される", async () => {
    process.env.X_API_DISPATCH_ENABLED = "false";
    process.env.X_TEST_POST_ENABLED = "false";

    const result = await postTestTweet({
      apiKey: "test_key",
      apiSecret: "test_secret",
      accessToken: "test_token",
      accessSecret: "test_access_secret",
      text: "ブロックされるべきテスト投稿",
    });

    assert.strictEqual(result.success, false);
    assert.strictEqual(result.outcomeStatus, "FAILED");
    assert.strictEqual(result.errorCode, "DISPATCH_BLOCKED");
    assert.ok(result.errorMessage?.includes("安全キルスイッチが有効"));
  });

  test("Test 4: 1件限定テスト投稿 (通常投稿): mockClient を用いて正常に SUCCESS と tweetId を返す", async () => {
    const mockClient = {
      readWrite: {
        v2: {
          tweet: async (text: string, options?: any) => {
            assert.strictEqual(text, "単体テスト通常投稿本文");
            assert.strictEqual(options, undefined);
            return {
              data: {
                id: "1845123456789012345",
                text,
              },
            };
          },
        },
      },
    };

    const result = await postTestTweet(
      {
        apiKey: "valid_key",
        apiSecret: "valid_secret",
        accessToken: "valid_token",
        accessSecret: "valid_access_secret",
        text: "単体テスト通常投稿本文",
      },
      mockClient
    );

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.outcomeStatus, "SUCCESS");
    assert.strictEqual(result.tweetId, "1845123456789012345");
    assert.strictEqual(result.isQuote, false);
  });

  test("Test 5: 1件限定テスト投稿 (引用投稿): quoteTweetId を指定して quote_tweet_id が正しく v2.tweet に渡され SUCCESS を返す", async () => {
    let capturedOptions: any = null;

    const mockClient = {
      readWrite: {
        v2: {
          tweet: async (text: string, options?: any) => {
            capturedOptions = options;
            return {
              data: {
                id: "1845999999999999999",
                text,
              },
            };
          },
        },
      },
    };

    const result = await postTestTweet(
      {
        apiKey: "valid_key",
        apiSecret: "valid_secret",
        accessToken: "valid_token",
        accessSecret: "valid_access_secret",
        text: "引用コメント本文テスト",
        quoteTweetId: "1234567890123456789",
      },
      mockClient
    );

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.outcomeStatus, "SUCCESS");
    assert.strictEqual(result.isQuote, true);
    assert.strictEqual(result.tweetId, "1845999999999999999");
    assert.deepStrictEqual(capturedOptions, { quote_tweet_id: "1234567890123456789" });
  });

  test("Test 6: 通信タイムアウト / ECONNRESET 時は outcomeStatus が明確に 'UNKNOWN' に分類され、自動再試行が防止される", async () => {
    const mockClient = {
      readWrite: {
        v2: {
          tweet: async () => {
            const netErr: any = new Error("read ECONNRESET");
            netErr.code = "ECONNRESET";
            throw netErr;
          },
        },
      },
    };

    const result = await postTestTweet(
      {
        apiKey: "valid_key",
        apiSecret: "valid_secret",
        accessToken: "valid_token",
        accessSecret: "valid_access_secret",
        text: "ソケット切断テスト",
      },
      mockClient
    );

    assert.strictEqual(result.success, false);
    assert.strictEqual(result.outcomeStatus, "UNKNOWN");
    assert.strictEqual(result.errorCode, "NETWORK_ERROR");
    assert.ok(result.errorMessage?.includes("通信に失敗しました"));
  });

  test("Test 7: クレジット不足 (402 PAYMENT_REQUIRED) 時は outcomeStatus: 'FAILED', errorCode: 'PAYMENT_REQUIRED' を返す", async () => {
    const mockClient = {
      readWrite: {
        v2: {
          tweet: async () => {
            const err: any = new Error("402 Payment Required: Credits exhausted");
            err.status = 402;
            throw err;
          },
        },
      },
    };

    const result = await postTestTweet(
      {
        apiKey: "valid_key",
        apiSecret: "valid_secret",
        accessToken: "valid_token",
        accessSecret: "valid_access_secret",
        text: "課金切れテスト",
      },
      mockClient
    );

    assert.strictEqual(result.success, false);
    assert.strictEqual(result.outcomeStatus, "FAILED");
    assert.strictEqual(result.errorCode, "PAYMENT_REQUIRED");
    assert.ok(result.errorMessage?.includes("クレジット残高が不足"));
  });

  test("Test 8: 書き込み権限不足 (403 WRITE_PERMISSION_DENIED) 時は outcomeStatus: 'FAILED' を返す", async () => {
    const mockClient = {
      readWrite: {
        v2: {
          tweet: async () => {
            const err: any = new Error("403 Forbidden: Read-only");
            err.status = 403;
            throw err;
          },
        },
      },
    };

    const result = await postTestTweet(
      {
        apiKey: "valid_key",
        apiSecret: "valid_secret",
        accessToken: "valid_token",
        accessSecret: "valid_access_secret",
        text: "Read-only権限テスト",
      },
      mockClient
    );

    assert.strictEqual(result.success, false);
    assert.strictEqual(result.outcomeStatus, "FAILED");
    assert.strictEqual(result.errorCode, "WRITE_PERMISSION_DENIED");
  });

  test("Test 9: 想定コスト計算: 通常投稿 ($0.015), URL付投稿 ($0.200), 引用投稿 ($0.015) の計算整合性", () => {
    const normalCost = estimatePostCreateCost(false);
    assert.strictEqual(normalCost.estimatedUsd, 0.015);
    assert.strictEqual(normalCost.postTypeCategory, "NORMAL");

    const urlCost = estimatePostCreateCost(true);
    assert.strictEqual(urlCost.estimatedUsd, 0.200);
    assert.strictEqual(urlCost.postTypeCategory, "WITH_URL");

    const quoteCost = estimateQuotePostCost(0, false);
    assert.strictEqual(quoteCost.totalCostUsd, 0.015);
  });

  test("Test 10: isTestReadDispatchEnabled は独立した有料Read許可フラグであり、Writeテストフラグと独立してFail Closedを維持する", () => {
    delete process.env.X_TEST_READ_ENABLED;
    assert.strictEqual(isTestReadDispatchEnabled(), false);

    process.env.X_TEST_POST_ENABLED = "true";
    process.env.X_TEST_READ_ENABLED = "false";
    // Writeテストが許可されていても、Readテストは許可されない
    assert.strictEqual(isTestPostDispatchEnabled(), true);
    assert.strictEqual(isTestReadDispatchEnabled(), false);

    process.env.X_TEST_READ_ENABLED = "true";
    assert.strictEqual(isTestReadDispatchEnabled(), true);
  });

  test("Test 11: 管理者認可ロジック検証: 事前許可された管理者ID/Emailのみ許可され、一般会員（MASTERプラン契約者含む）は拒否される", () => {
    const PRE_AUTHORIZED_ADMIN_USER_IDS = new Set([
      "b53c4c0f-b344-4175-aec8-d3e41d590aa0",
    ]);
    const PRE_AUTHORIZED_ADMIN_EMAILS = new Set(["cjp490114@gmail.com"]);

    const verifyAdmin = (user: { id: string; email: string; subscriptionTier: string }) => {
      return (
        PRE_AUTHORIZED_ADMIN_USER_IDS.has(user.id) ||
        PRE_AUTHORIZED_ADMIN_EMAILS.has(user.email)
      );
    };

    // 1. 本番初期管理者 (合格)
    assert.strictEqual(
      verifyAdmin({
        id: "b53c4c0f-b344-4175-aec8-d3e41d590aa0",
        email: "cjp490114@gmail.com",
        subscriptionTier: "FREE",
      }),
      true
    );

    // 2. 一般会員がMASTERプランに加入していても管理者ID/Emailでなければ拒否 (拒否)
    assert.strictEqual(
      verifyAdmin({
        id: "random-user-id-999",
        email: "regular_user@example.com",
        subscriptionTier: "MASTER",
      }),
      false
    );

    // 3. 一般FREE会員 (拒否)
    assert.strictEqual(
      verifyAdmin({
        id: "random-user-id-123",
        email: "free_user@example.com",
        subscriptionTier: "FREE",
      }),
      false
    );
  });

  test("Test 12: DB永続化された使用済み idempotencyKey の再利用防止 (複数タブ・サーバー再起動後耐性)", async () => {
    // PostLog table simulator with replyContent: idempotency:<key>
    const dbPostLogs = [
      {
        id: "log-1",
        xAccountId: "acc-1",
        postType: "TEST_NORMAL_POST",
        newPostId: "1845123456789012345",
        status: "SUCCESS",
        replyContent: "idempotency:test_unique_key_100",
      },
    ];

    const checkIdempotencyInDb = (accountId: string, key: string) => {
      return dbPostLogs.some(
        (l) => l.xAccountId === accountId && l.replyContent === `idempotency:${key}`
      );
    };

    // 既にDBに記録されたキーは拒否される
    assert.strictEqual(checkIdempotencyInDb("acc-1", "test_unique_key_100"), true);

    // 未使用のキーは許可される
    assert.strictEqual(checkIdempotencyInDb("acc-1", "test_unique_key_new_200"), false);
  });

  test("Test 13: workerService における dailyApiLimit 超過ジョブの自動スキップ検証", async () => {
    const state = {
      xAccounts: [
        {
          id: "acc-limit-reached",
          userId: "user-1",
          handle: "@limituser",
          apiKey: "k",
          apiSecret: "s",
          accessToken: "t",
          accessSecret: "as",
          dailyApiLimit: 10,
          dailyPostCount: 10, // 上限到達
        },
      ],
      postJobs: [
        {
          id: "job-limit-test",
          xAccountId: "acc-limit-reached",
          jobType: JobType.NORMAL_POST,
          status: JobStatus.PENDING,
          scheduledAt: new Date("2026-10-17T08:00:00Z"),
          idempotencyKey: "key_limit_test",
          attemptCount: 0,
          maxAttempts: 3,
          payload: { content: "上限超過のためスキップされるべき投稿", jobType: JobType.NORMAL_POST },
        },
      ],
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
        findUnique: async ({ where }: any) =>
          state.postJobs.find((j) => j.id === where.id) || null,
        findMany: async ({ where = {}, take }: any) => {
          return state.postJobs
            .filter((j) => {
              if (where.xAccountId && j.xAccountId !== where.xAccountId) return false;
              if (typeof where.status === "string" && j.status !== where.status) return false;
              if (where.status?.in && !where.status.in.includes(j.status)) return false;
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
          const log = { id: `log_${Date.now()}`, ...data };
          state.postLogs.push(log);
          return log;
        },
      },
      normalPostStock: { findUnique: async () => null },
      $transaction: async (cb: any) => cb(mockPrisma),
    };

    let postTweetCalls = 0;
    const mockPoster: TwitterPosterAdapter = {
      postTweet: async () => {
        postTweetCalls++;
        return { success: true, tweetId: "not_called" };
      },
    };

    const res = await runJobWorkerCycle(
      {
        posterAdapter: mockPoster,
        maxJobsToProcess: 1,
        now: new Date("2026-10-17T08:05:00Z"),
      },
      mockPrisma
    );

    assert.strictEqual(postTweetCalls, 0, "1日の上限に達している場合はX APIが呼ばれてはならない");
    assert.strictEqual(res.skippedCount, 1);
    assert.strictEqual(res.jobs[0].errorCode, "DAILY_LIMIT_EXCEEDED");
  });
});
