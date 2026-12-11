import assert from "node:assert";
import { test, describe } from "node:test";
import { verifyXCredentials } from "../src/lib/twitter";


describe("X-Driver X API Credentials Verification Unit Tests", () => {
  test("Test 1: 認証情報不足時に INVALID_CREDENTIALS (400) エラーを返す", async () => {
    const result = await verifyXCredentials({
      apiKey: "",
      apiSecret: "secret",
      accessToken: "token",
      accessSecret: "access_secret",
    });

    assert.strictEqual(result.success, false);
    assert.strictEqual(result.errorCode, "INVALID_CREDENTIALS");
    assert.ok(result.errorMessage?.includes("すべて入力してください"));
  });

  test("Test 3 & 4: 正しいMock本人情報およびhandle一致時に success: true を返す", async () => {
    const mockClient = {
      v2: {
        me: async () => ({
          data: {
            id: "123456789",
            username: "TestAccount",
            name: "Test Account Name",
          },
        }),
      },
    };

    const result = await verifyXCredentials(
      {
        apiKey: "valid_key",
        apiSecret: "valid_secret",
        accessToken: "valid_token",
        accessSecret: "valid_access_secret",
        expectedHandle: "@testaccount", // Case insensitive & @ stripped
      },
      mockClient
    );

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.xUserId, "123456789");
    assert.strictEqual(result.username, "TestAccount");
    assert.strictEqual(result.name, "Test Account Name");
  });

  test("Test 5: handle不一致時に HANDLE_MISMATCH を返す", async () => {
    const mockClient = {
      v2: {
        me: async () => ({
          data: {
            id: "987654321",
            username: "ActualOwner",
            name: "Actual Owner Name",
          },
        }),
      },
    };

    const result = await verifyXCredentials(
      {
        apiKey: "key",
        apiSecret: "secret",
        accessToken: "token",
        accessSecret: "access_secret",
        expectedHandle: "@WrongHandle",
      },
      mockClient
    );

    assert.strictEqual(result.success, false);
    assert.strictEqual(result.errorCode, "HANDLE_MISMATCH");
    assert.strictEqual(result.username, "ActualOwner");
    assert.ok(result.errorMessage?.includes("一致しません"));
  });

  test("Test 6: X API 401時に INVALID_CREDENTIALS を返す", async () => {
    const mockClient = {
      v2: {
        me: async () => {
          const err: any = new Error("401 Unauthorized");
          err.status = 401;
          throw err;
        },
      },
    };

    const result = await verifyXCredentials(
      {
        apiKey: "bad_key",
        apiSecret: "bad_secret",
        accessToken: "bad_token",
        accessSecret: "bad_access_secret",
      },
      mockClient
    );

    assert.strictEqual(result.success, false);
    assert.strictEqual(result.errorCode, "INVALID_CREDENTIALS");
  });

  test("Test 7: X API 429時に RATE_LIMITED を返す", async () => {
    const mockClient = {
      v2: {
        me: async () => {
          const err: any = new Error("429 Too Many Requests");
          err.status = 429;
          throw err;
        },
      },
    };

    const result = await verifyXCredentials(
      {
        apiKey: "key",
        apiSecret: "secret",
        accessToken: "token",
        accessSecret: "access_secret",
      },
      mockClient
    );

    assert.strictEqual(result.success, false);
    assert.strictEqual(result.errorCode, "RATE_LIMITED");
  });

  test("Test 8: Secret情報がレスポンスに含まれないことを確認", async () => {
    const mockClient = {
      v2: {
        me: async () => ({
          data: {
            id: "100",
            username: "SecretCheck",
            name: "Secret Check Account",
          },
        }),
      },
    };

    const result: any = await verifyXCredentials(
      {
        apiKey: "super_secret_api_key",
        apiSecret: "super_secret_api_secret",
        accessToken: "super_secret_access_token",
        accessSecret: "super_secret_access_secret",
      },
      mockClient
    );

    assert.strictEqual(result.apiKey, undefined);
    assert.strictEqual(result.apiSecret, undefined);
    assert.strictEqual(result.accessToken, undefined);
    assert.strictEqual(result.accessSecret, undefined);
  });
});
