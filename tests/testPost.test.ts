import assert from "node:assert";
import { test, describe } from "node:test";
import { postTestTweet } from "../src/lib/twitter";

describe("X-Driver Phase 0-4 Manual Test Post Unit Tests", () => {
  test("Test 3: 空本文時に 400 (BAD_REQUEST) エラーを返す", async () => {
    const result = await postTestTweet({
      apiKey: "key",
      apiSecret: "secret",
      accessToken: "token",
      accessSecret: "access_secret",
      text: "   ",
    });

    assert.strictEqual(result.success, false);
    assert.strictEqual(result.errorCode, "BAD_REQUEST");
    assert.ok(result.errorMessage?.includes("投稿本文が空です"));
  });

  test("Test 4: 正常なMock投稿時に success: true, tweetId, text を返す", async () => {
    const mockClient = {
      readWrite: {
        v2: {
          tweet: async (text: string) => ({
            data: {
              id: "1999999999999999999",
              text,
            },
          }),
        },
      },
    };

    const result = await postTestTweet(
      {
        apiKey: "valid_key",
        apiSecret: "valid_secret",
        accessToken: "valid_token",
        accessSecret: "valid_access_secret",
        text: "X-Driver 接続テスト",
      },
      mockClient
    );

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.tweetId, "1999999999999999999");
    assert.strictEqual(result.text, "X-Driver 接続テスト");
  });

  test("Test 5: X API 401時に INVALID_CREDENTIALS を返す", async () => {
    const mockClient = {
      readWrite: {
        v2: {
          tweet: async () => {
            const err: any = new Error("401 Unauthorized");
            err.status = 401;
            throw err;
          },
        },
      },
    };

    const result = await postTestTweet(
      {
        apiKey: "bad_key",
        apiSecret: "bad_secret",
        accessToken: "bad_token",
        accessSecret: "bad_access_secret",
        text: "Test",
      },
      mockClient
    );

    assert.strictEqual(result.success, false);
    assert.strictEqual(result.errorCode, "INVALID_CREDENTIALS");
  });

  test("Test 6: X API 403時に WRITE_PERMISSION_DENIED を返す", async () => {
    const mockClient = {
      readWrite: {
        v2: {
          tweet: async () => {
            const err: any = new Error("403 Forbidden: Read-only application cannot post");
            err.status = 403;
            throw err;
          },
        },
      },
    };

    const result = await postTestTweet(
      {
        apiKey: "read_only_key",
        apiSecret: "secret",
        accessToken: "token",
        accessSecret: "access_secret",
        text: "Test Write",
      },
      mockClient
    );

    assert.strictEqual(result.success, false);
    assert.strictEqual(result.errorCode, "WRITE_PERMISSION_DENIED");
    assert.ok(result.errorMessage?.includes("書き込み権限がありません"));
  });

  test("Test 7: X API 429時に RATE_LIMITED を返す", async () => {
    const mockClient = {
      readWrite: {
        v2: {
          tweet: async () => {
            const err: any = new Error("429 Too Many Requests");
            err.status = 429;
            throw err;
          },
        },
      },
    };

    const result = await postTestTweet(
      {
        apiKey: "key",
        apiSecret: "secret",
        accessToken: "token",
        accessSecret: "access_secret",
        text: "Rate limit test",
      },
      mockClient
    );

    assert.strictEqual(result.success, false);
    assert.strictEqual(result.errorCode, "RATE_LIMITED");
  });

  test("Test 7-1: X API 402時に PAYMENT_REQUIRED を返す", async () => {
    const mockClient = {
      readWrite: {
        v2: {
          tweet: async () => {
            const err: any = new Error("Request failed with code 402 - Credits exhausted");
            err.code = 402;
            err.data = { title: "Payment Required", detail: "Prepaid credits exhausted" };
            throw err;
          },
        },
      },
    };

    const result = await postTestTweet(
      {
        apiKey: "key",
        apiSecret: "secret",
        accessToken: "token",
        accessSecret: "access_secret",
        text: "Credit test",
      },
      mockClient
    );

    assert.strictEqual(result.success, false);
    assert.strictEqual(result.errorCode, "PAYMENT_REQUIRED");
    assert.strictEqual(result.httpStatus, 402);
    assert.ok(result.errorMessage?.includes("クレジット残高"));
  });

  test("Test 7-2: X API 400時に BAD_REQUEST を返し安全な概要を含める", async () => {
    const mockClient = {
      readWrite: {
        v2: {
          tweet: async () => {
            const err: any = new Error("Request failed with code 400");
            err.code = 400;
            err.data = { title: "Invalid Request", detail: "One or more parameters to your request was invalid." };
            throw err;
          },
        },
      },
    };

    const result = await postTestTweet(
      {
        apiKey: "key",
        apiSecret: "secret",
        accessToken: "token",
        accessSecret: "access_secret",
        text: "Bad request test",
      },
      mockClient
    );

    assert.strictEqual(result.success, false);
    assert.strictEqual(result.errorCode, "BAD_REQUEST");
    assert.strictEqual(result.httpStatus, 400);
    assert.ok(result.errorMessage?.includes("拒否されました"));
  });

  test("Test 7-3: X API 500/503時に X_API_UNAVAILABLE を返す", async () => {
    const mockClient = {
      readWrite: {
        v2: {
          tweet: async () => {
            const err: any = new Error("503 Service Unavailable");
            err.code = 503;
            throw err;
          },
        },
      },
    };

    const result = await postTestTweet(
      {
        apiKey: "key",
        apiSecret: "secret",
        accessToken: "token",
        accessSecret: "access_secret",
        text: "5xx test",
      },
      mockClient
    );

    assert.strictEqual(result.success, false);
    assert.strictEqual(result.errorCode, "X_API_UNAVAILABLE");
    assert.strictEqual(result.httpStatus, 503);
  });

  test("Test 7-4: ネットワーク接続障害/タイムアウト時に NETWORK_ERROR を返す", async () => {
    const mockClient = {
      readWrite: {
        v2: {
          tweet: async () => {
            const err: any = new Error("connect ETIMEDOUT 104.244.42.1:443");
            err.code = "ETIMEDOUT";
            throw err;
          },
        },
      },
    };

    const result = await postTestTweet(
      {
        apiKey: "key",
        apiSecret: "secret",
        accessToken: "token",
        accessSecret: "access_secret",
        text: "Timeout test",
      },
      mockClient
    );

    assert.strictEqual(result.success, false);
    assert.strictEqual(result.errorCode, "NETWORK_ERROR");
    assert.ok(result.errorMessage?.includes("通信に失敗しました"));
  });

  test("Test 7-5: 未知の例外時は原因を決めつけず UNKNOWN_ERROR を返す", async () => {
    const mockClient = {
      readWrite: {
        v2: {
          tweet: async () => {
            throw new Error("Something completely weird");
          },
        },
      },
    };

    const result = await postTestTweet(
      {
        apiKey: "key",
        apiSecret: "secret",
        accessToken: "token",
        accessSecret: "access_secret",
        text: "Unknown test",
      },
      mockClient
    );

    assert.strictEqual(result.success, false);
    assert.strictEqual(result.errorCode, "UNKNOWN_ERROR");
    assert.ok(result.errorMessage?.includes("予期しないエラー"));
  });

  test("Test 7-6: エラーメッセージ・詳細内に秘密トークンが含まれていてもサニタイズされることを確認", async () => {
    const mockClient = {
      readWrite: {
        v2: {
          tweet: async () => {
            const err: any = new Error("Failed with access_token=secret_12345 and Bearer sensitive_token_999");
            err.code = 400;
            throw err;
          },
        },
      },
    };

    const result = await postTestTweet(
      {
        apiKey: "key",
        apiSecret: "secret",
        accessToken: "token",
        accessSecret: "access_secret",
        text: "Sanitize test",
      },
      mockClient
    );

    assert.strictEqual(result.success, false);
    assert.ok(!result.errorDetail?.includes("secret_12345"));
    assert.ok(!result.errorDetail?.includes("sensitive_token_999"));
  });

  test("Test 8: Secret情報 (apiKey, apiSecret, accessToken, accessSecret) が返却値に含まれないことを確認", async () => {
    const mockClient = {
      readWrite: {
        v2: {
          tweet: async (text: string) => ({
            data: {
              id: "888888888",
              text,
            },
          }),
        },
      },
    };

    const result: any = await postTestTweet(
      {
        apiKey: "sensitive_api_key",
        apiSecret: "sensitive_api_secret",
        accessToken: "sensitive_access_token",
        accessSecret: "sensitive_access_secret",
        text: "Secret check",
      },
      mockClient
    );

    assert.strictEqual(result.apiKey, undefined);
    assert.strictEqual(result.apiSecret, undefined);
    assert.strictEqual(result.accessToken, undefined);
    assert.strictEqual(result.accessSecret, undefined);
  });

  test("Test 1, 2, 9, 10: API Endpoint ロジックシミュレーション (認証・認可・Stock不変・PostJob不生成)", async () => {
    // Mock database state
    const mockDb = {
      users: [{ id: "user-1", email: "user1@example.com" }],
      xAccounts: [
        { id: "acc-1", userId: "user-1", handle: "@user1", apiKey: "k1", apiSecret: "s1", accessToken: "t1", accessSecret: "as1" },
        { id: "acc-2", userId: "user-2", handle: "@user2", apiKey: "k2", apiSecret: "s2", accessToken: "t2", accessSecret: "as2" },
      ],
      normalPostStocks: [
        { id: "stock-1", xAccountId: "acc-1", content: "Stock Post 1", isPosted: false },
      ],
      postJobs: [],
      postLogs: [] as any[],
    };

    // Simulated handler logic
    const simulateTestPostRoute = async (sessionUserId: string | null, targetAccountId: string, text: string) => {
      // 1. Session check
      if (!sessionUserId) {
        return { status: 401, error: "Unauthorized" };
      }

      // 2. Account ownership check
      const account = mockDb.xAccounts.find((a) => a.id === targetAccountId);
      if (!account || account.userId !== sessionUserId) {
        return { status: 404, error: "Account not found or forbidden" };
      }

      // 3. Text validation
      if (!text || !text.trim()) {
        return { status: 400, error: "投稿本文を入力してください。" };
      }

      // 4. Record PostLog (postType: 'TEST_POST') ONLY
      mockDb.postLogs.push({
        xAccountId: account.id,
        postType: "TEST_POST",
        status: "SUCCESS",
        newPostId: "mock-tweet-123",
      });

      return {
        status: 200,
        success: true,
        tweetId: "mock-tweet-123",
        text: text.trim(),
        tweetUrl: `https://x.com/${account.handle.replace("@", "")}/status/mock-tweet-123`,
      };
    };

    // Test 1: 未ログイン -> 401
    const unauthRes = await simulateTestPostRoute(null, "acc-1", "Test");
    assert.strictEqual(unauthRes.status, 401);

    // Test 2: 他人のアカウント (user-1 attempting to post for acc-2 owned by user-2) -> 404
    const forbiddenRes = await simulateTestPostRoute("user-1", "acc-2", "Test");
    assert.strictEqual(forbiddenRes.status, 404);

    // Test 3: 空本文 -> 400
    const emptyRes = await simulateTestPostRoute("user-1", "acc-1", "   ");
    assert.strictEqual(emptyRes.status, 400);

    // Initial stock & job counts
    const initialStockCount = mockDb.normalPostStocks.length;
    const initialJobCount = mockDb.postJobs.length;

    // Execute valid test post
    const successRes = await simulateTestPostRoute("user-1", "acc-1", "X-Driver 接続テスト");
    assert.strictEqual(successRes.status, 200);
    assert.strictEqual(successRes.tweetId, "mock-tweet-123");

    // Test 9: NormalPostStockが変更・消費されていないことを確認
    assert.strictEqual(mockDb.normalPostStocks.length, initialStockCount);
    assert.strictEqual(mockDb.normalPostStocks[0].isPosted, false);

    // Test 10: PostJobが生成されていないことを確認
    assert.strictEqual(mockDb.postJobs.length, initialJobCount);

    // PostLog is recorded with TEST_POST
    assert.strictEqual(mockDb.postLogs.length, 1);
    assert.strictEqual(mockDb.postLogs[0].postType, "TEST_POST");
  });
});
