import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "pg";
import {
  initiateOAuthFlow,
  completeOAuthCallback,
  checkExistingDeveloperApp,
  updateDeveloperAppCredentials,
  OAuthError,
} from "../src/lib/oauthService";
import {
  createOAuthStateCookie,
  parseAndVerifyOAuthStateCookie,
  OAuthStateData,
  OAUTH_STATE_MAX_AGE_SECONDS,
} from "../src/lib/oauthSession";
import { encryptSecret, decryptSecret } from "../src/lib/crypto";

const PG_PORT = 5434;
const OAUTH_TEST_DB = "test_xdriver_oauth_flow";

test("X-Driver Phase 4: OAuth 1.0a 複数アカウント連携 総合検証スイート", async (suite) => {
  // =========================================================================
  // 1. OAuth State Cookie 暗号化・改ざん検知・有効期限の単体テスト
  // =========================================================================
  await suite.test("1. OAuthStateCookie: 正常暗号化、復号、構造検証", () => {
    const validState: OAuthStateData = {
      userId: "user_test_001",
      oauthToken: "mock_req_token_123",
      oauthTokenSecret: "mock_req_secret_456",
      apiKey: "mock_app_key_789",
      apiSecret: "mock_app_secret_abc",
      csrfState: "csrf_uuid_xyz",
      expiresAt: Date.now() + 600 * 1000,
    };

    const cookieValue = createOAuthStateCookie(validState);
    assert.ok(cookieValue.startsWith("enc:v1:"), "Cookie value must be AES-256-GCM encrypted");

    const parsed = parseAndVerifyOAuthStateCookie(cookieValue);
    assert.ok(parsed, "Parsed state must not be null");
    assert.equal(parsed?.userId, validState.userId);
    assert.equal(parsed?.oauthToken, validState.oauthToken);
    assert.equal(parsed?.oauthTokenSecret, validState.oauthTokenSecret);
    assert.equal(parsed?.apiKey, validState.apiKey);
    assert.equal(parsed?.apiSecret, validState.apiSecret);
    assert.equal(parsed?.csrfState, validState.csrfState);
  });

  await suite.test("2. OAuthStateCookie: 改ざん・破損・期限切れの安全遮断", () => {
    // 破損データ
    assert.equal(parseAndVerifyOAuthStateCookie("invalid_unencrypted_cookie"), null);
    assert.equal(parseAndVerifyOAuthStateCookie("enc:v1:tampered:tag:data"), null);
    assert.equal(parseAndVerifyOAuthStateCookie(""), null);
    assert.equal(parseAndVerifyOAuthStateCookie(null), null);

    // 期限切れデータ
    const expiredState: OAuthStateData = {
      userId: "user_test_001",
      oauthToken: "tok",
      oauthTokenSecret: "sec",
      apiKey: "key",
      apiSecret: "sec2",
      csrfState: "csrf",
      expiresAt: Date.now() - 1000, // 過去時刻
    };
    const expiredCookie = createOAuthStateCookie(expiredState);
    assert.equal(parseAndVerifyOAuthStateCookie(expiredCookie), null, "Expired cookie must return null");
  });

  // =========================================================================
  // 2. 認可リクエスト生成 (initiateOAuthFlow) の検証
  // =========================================================================
  await suite.test("3. initiateOAuthFlow: 正常な認可URL生成と状態データ作成", async () => {
    const mockClientFactory = (appKey: string, appSecret: string) => ({
      generateAuthLink: async (callbackUrl: string) => {
        assert.equal(appKey, "mock_app_key");
        assert.equal(appSecret, "mock_app_secret");
        assert.ok(callbackUrl.includes("/api/auth/x/callback"));
        return {
          url: `https://api.twitter.com/oauth/authenticate?oauth_token=mock_tok_111`,
          oauth_token: "mock_tok_111",
          oauth_token_secret: "mock_secret_222",
        };
      },
    });

    const result = await initiateOAuthFlow({
      userId: "user_test_100",
      apiKey: "mock_app_key",
      apiSecret: "mock_app_secret",
      callbackUrl: "https://x-driver.toolking.jp/api/auth/x/callback",
      clientFactory: mockClientFactory,
    });

    assert.ok(result.url.includes("mock_tok_111"));
    assert.equal(result.stateData.userId, "user_test_100");
    assert.equal(result.stateData.oauthToken, "mock_tok_111");
    assert.equal(result.stateData.oauthTokenSecret, "mock_secret_222");
    assert.equal(result.stateData.apiKey, "mock_app_key");
    assert.equal(result.stateData.apiSecret, "mock_app_secret");
  });

  await suite.test("4. initiateOAuthFlow: 既存Developer App認証情報の自動共有（BYOK堅持）", async () => {
    const mockDb = {
      xAccount: {
        findFirst: async ({ where }: any) => {
          assert.equal(where.userId, "user_existing_app");
          return {
            handle: "@master_existing",
            apiKey: encryptSecret("shared_app_key"),
            apiSecret: encryptSecret("shared_app_secret"),
          };
        },
      },
    };

    const mockClientFactory = (appKey: string, appSecret: string) => ({
      generateAuthLink: async () => {
        assert.equal(appKey, "shared_app_key");
        assert.equal(appSecret, "shared_app_secret");
        return {
          url: "https://api.twitter.com/oauth/authenticate?oauth_token=shared_tok",
          oauth_token: "shared_tok",
          oauth_token_secret: "shared_secret",
        };
      },
    });

    const result = await initiateOAuthFlow({
      userId: "user_existing_app",
      useExistingApp: true,
      callbackUrl: "https://x-driver.toolking.jp/api/auth/x/callback",
      clientFactory: mockClientFactory,
      prismaClient: mockDb,
    });

    assert.equal(result.stateData.apiKey, "shared_app_key");
    assert.equal(result.stateData.apiSecret, "shared_app_secret");
  });

  await suite.test("5. initiateOAuthFlow: 他ユーザー・未登録ユーザーのキー不正流用の防止", async () => {
    const mockDb = {
      xAccount: {
        findFirst: async ({ where }: any) => {
          // 一般ユーザーBには既存キーが存在しない
          return null;
        },
      },
    };

    // 一般ユーザーが useExistingApp を指定しても、自身のアカウントが存在しなければエラー
    await assert.rejects(
      async () => {
        await initiateOAuthFlow({
          userId: "user_general_b",
          useExistingApp: true,
          callbackUrl: "https://x-driver.toolking.jp/api/auth/x/callback",
          prismaClient: mockDb,
        });
      },
      (err: any) => {
        assert.ok(err instanceof OAuthError);
        assert.equal(err.code, "NO_EXISTING_APP");
        return true;
      }
    );
  });

  // =========================================================================
  // 3. コールバック処理 (completeOAuthCallback) の検証
  // =========================================================================
  await suite.test("6. completeOAuthCallback: テナント分離違反（他人のセッションでの完了試行）の遮断", async () => {
    const stateData: OAuthStateData = {
      userId: "user_victim_1",
      oauthToken: "tok_1",
      oauthTokenSecret: "sec_1",
      apiKey: "key_1",
      apiSecret: "sec_2",
      csrfState: "csrf_1",
      expiresAt: Date.now() + 600 * 1000,
    };

    // 攻撃者 attacker_2 のセッションで victim_1 の state を使用してコールバック
    await assert.rejects(
      async () => {
        await completeOAuthCallback({
          sessionUserId: "user_attacker_2",
          oauthToken: "tok_1",
          oauthVerifier: "verifier_123",
          stateData,
        });
      },
      (err: any) => {
        assert.ok(err instanceof OAuthError);
        assert.equal(err.code, "UNAUTHORIZED_USER");
        return true;
      }
    );
  });

  await suite.test("7. completeOAuthCallback: CSRF・トークン不一致の遮断", async () => {
    const stateData: OAuthStateData = {
      userId: "user_1",
      oauthToken: "legit_token",
      oauthTokenSecret: "legit_secret",
      apiKey: "k",
      apiSecret: "s",
      csrfState: "csrf",
      expiresAt: Date.now() + 600 * 1000,
    };

    // Xから返却されたトークンがstateと不一致
    await assert.rejects(
      async () => {
        await completeOAuthCallback({
          sessionUserId: "user_1",
          oauthToken: "mismatched_token",
          oauthVerifier: "verifier_123",
          stateData,
        });
      },
      (err: any) => {
        assert.ok(err instanceof OAuthError);
        assert.equal(err.code, "TOKEN_MISMATCH");
        return true;
      }
    );
  });

  await suite.test("8. completeOAuthCallback: 期限切れリクエストの遮断", async () => {
    const expiredStateData: OAuthStateData = {
      userId: "user_1",
      oauthToken: "tok",
      oauthTokenSecret: "sec",
      apiKey: "k",
      apiSecret: "s",
      csrfState: "csrf",
      expiresAt: Date.now() - 5000, // 過去
    };

    await assert.rejects(
      async () => {
        await completeOAuthCallback({
          sessionUserId: "user_1",
          oauthToken: "tok",
          oauthVerifier: "verifier_123",
          stateData: expiredStateData,
        });
      },
      (err: any) => {
        assert.ok(err instanceof OAuthError);
        assert.equal(err.code, "TOKEN_EXPIRED");
        return true;
      }
    );
  });

  await suite.test("9. completeOAuthCallback: 既登録アカウント（他ユーザー保有）の乗っ取り登録防止", async () => {
    const stateData: OAuthStateData = {
      userId: "user_sneaky",
      oauthToken: "tok",
      oauthTokenSecret: "sec",
      apiKey: "k",
      apiSecret: "s",
      csrfState: "csrf",
      expiresAt: Date.now() + 600 * 1000,
    };

    const mockClientFactory = () => ({
      login: async () => ({
        accessToken: "acc_tok",
        accessSecret: "acc_sec",
        screenName: "iroiro0029", // 既にマスターが所有しているハンドル
        userId: "x_user_9999",
      }),
    });

    const mockDb = {
      xAccount: {
        findFirst: async ({ where }: any) => {
          if (where.userId && where.userId.not === "user_sneaky") {
            // 他ユーザー（マスター）が既に登録済み
            return { id: "acc_existing_master", handle: "@iroiro0029", userId: "user_master" };
          }
          return null;
        },
      },
    };

    await assert.rejects(
      async () => {
        await completeOAuthCallback({
          sessionUserId: "user_sneaky",
          oauthToken: "tok",
          oauthVerifier: "verifier_123",
          stateData,
          clientFactory: mockClientFactory,
          prismaClient: mockDb,
        });
      },
      (err: any) => {
        assert.ok(err instanceof OAuthError);
        assert.equal(err.code, "ACCOUNT_ALREADY_REGISTERED");
        return true;
      }
    );
  });

  // =========================================================================
  // 4. 独立ローカルPostgreSQL 18を用いた実DB統合検証
  // =========================================================================
  await suite.test("10. [実PostgreSQL] 正常な新規アカウント登録、暗号化保存、既存キー保護の検証", async (t) => {
    // 独立PostgreSQLに接続
    const adminClient = new Client({
      user: "postgres",
      password: "password",
      port: PG_PORT,
      host: "localhost",
      database: "postgres",
    });
    try {
      await adminClient.connect();
    } catch (e: any) {
      t.skip(`Local PostgreSQL (port ${PG_PORT}) is not reachable: ${e?.message}`);
      return;
    }
    await adminClient.query(`DROP DATABASE IF EXISTS ${OAUTH_TEST_DB};`);
    await adminClient.query(`CREATE DATABASE ${OAUTH_TEST_DB};`);
    await adminClient.end();

    const client = new Client({
      user: "postgres",
      password: "password",
      port: PG_PORT,
      host: "localhost",
      database: OAUTH_TEST_DB,
    });
    await client.connect();

    // DDL初期化
    await client.query(`
      CREATE TABLE "User" (
        "id" TEXT PRIMARY KEY,
        "email" TEXT UNIQUE,
        "subscriptionTier" TEXT DEFAULT 'MASTER',
        "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE "XAccount" (
        "id" TEXT PRIMARY KEY,
        "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
        "handle" TEXT NOT NULL,
        "apiKey" TEXT,
        "apiSecret" TEXT,
        "accessToken" TEXT,
        "accessSecret" TEXT,
        "isActive" BOOLEAN DEFAULT true,
        "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE "TargetAccount" (
        "id" TEXT PRIMARY KEY,
        "xAccountId" TEXT NOT NULL REFERENCES "XAccount"("id") ON DELETE CASCADE,
        "handle" TEXT NOT NULL,
        "minLikesFilter" INT DEFAULT 1000,
        "isActive" BOOLEAN DEFAULT true
      );
    `);

    // シードデータ作成: マスターユーザーと初期アカウント @iroiro0029
    const masterUserId = "master_user_001";
    const initialApiKey = "master_initial_consumer_key";
    const initialApiSecret = "master_initial_consumer_secret";
    const initialAccessTok = "master_initial_access_token";
    const initialAccessSec = "master_initial_access_secret";

    await client.query(`
      INSERT INTO "User" ("id", "email", "subscriptionTier")
      VALUES ('${masterUserId}', 'cjp490114@gmail.com', 'MASTER');

      INSERT INTO "XAccount" ("id", "userId", "handle", "apiKey", "apiSecret", "accessToken", "accessSecret", "isActive")
      VALUES (
        'acc_master_iroiro0029',
        '${masterUserId}',
        '@iroiro0029',
        '${encryptSecret(initialApiKey)}',
        '${encryptSecret(initialApiSecret)}',
        '${encryptSecret(initialAccessTok)}',
        '${encryptSecret(initialAccessSec)}',
        true
      );
    `);

    // 擬似Prismaクライアント
    const realDbPrismaMock = {
      user: {
        findUnique: async ({ where }: any) => {
          const res = await client.query(`SELECT "id", "email", "subscriptionTier" FROM "User" WHERE "id" = $1`, [where.id]);
          return res.rows[0] || null;
        },
      },
      xAccount: {
        findFirst: async ({ where }: any) => {
          let sql = `SELECT * FROM "XAccount" WHERE 1=1`;
          const params: any[] = [];
          if (where.handle) {
            params.push(where.handle.equals);
            sql += ` AND LOWER("handle") = LOWER($${params.length})`;
          }
          if (where.userId) {
            if (typeof where.userId === "string") {
              params.push(where.userId);
              sql += ` AND "userId" = $${params.length}`;
            } else if (where.userId.not) {
              params.push(where.userId.not);
              sql += ` AND "userId" != $${params.length}`;
            }
          }
          const res = await client.query(sql, params);
          return res.rows[0] || null;
        },
        count: async ({ where }: any) => {
          const res = await client.query(`SELECT COUNT(*)::int as count FROM "XAccount" WHERE "userId" = $1`, [where.userId]);
          return res.rows[0]?.count || 0;
        },
        create: async ({ data }: any) => {
          const id = `acc_new_${Date.now()}`;
          const res = await client.query(
            `INSERT INTO "XAccount" ("id", "userId", "handle", "apiKey", "apiSecret", "accessToken", "accessSecret", "isActive")
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
            [id, data.userId, data.handle, data.apiKey, data.apiSecret, data.accessToken, data.accessSecret, data.isActive]
          );
          return res.rows[0];
        },
        update: async ({ where, data }: any) => {
          const res = await client.query(
            `UPDATE "XAccount" SET "apiKey" = $1, "apiSecret" = $2, "accessToken" = $3, "accessSecret" = $4, "isActive" = $5, "updatedAt" = NOW()
             WHERE "id" = $6 RETURNING *`,
            [data.apiKey, data.apiSecret, data.accessToken, data.accessSecret, data.isActive, where.id]
          );
          return res.rows[0];
        },
      },
    };

    // 10-A. 2つ目のアカウント (@sub_account_02) をOAuth連携で追加
    const stateData2: OAuthStateData = {
      userId: masterUserId,
      oauthToken: "tok_sub02",
      oauthTokenSecret: "sec_sub02",
      apiKey: initialApiKey, // 共有API Key
      apiSecret: initialApiSecret, // 共有API Secret
      csrfState: "csrf_sub02",
      expiresAt: Date.now() + 600 * 1000,
    };

    const mockSub02ClientFactory = () => ({
      login: async (verifier: string) => {
        assert.equal(verifier, "pin_sub02_verifier");
        return {
          accessToken: "sub02_access_token_perm",
          accessSecret: "sub02_access_secret_perm",
          screenName: "sub_account_02",
          userId: "x_user_22222",
        };
      },
    });

    const result = await completeOAuthCallback({
      sessionUserId: masterUserId,
      oauthToken: "tok_sub02",
      oauthVerifier: "pin_sub02_verifier",
      stateData: stateData2,
      clientFactory: mockSub02ClientFactory,
      prismaClient: realDbPrismaMock,
    });

    assert.equal(result.success, true);
    assert.equal(result.handle, "@sub_account_02");
    assert.equal(result.isUpdate, false);

    // 10-B. 実DBの保存状態の検証
    const dbRows = await client.query(`SELECT * FROM "XAccount" ORDER BY "handle" ASC`);
    assert.equal(dbRows.rows.length, 2, "DB must now contain exactly 2 X accounts");

    const accIroiro = dbRows.rows.find((r) => r.handle === "@iroiro0029");
    const accSub02 = dbRows.rows.find((r) => r.handle === "@sub_account_02");

    assert.ok(accIroiro, "@iroiro0029 must exist and be unchanged");
    assert.ok(accSub02, "@sub_account_02 must exist");

    // 既存アカウント @iroiro0029 の完全保護確認
    assert.equal(decryptSecret(accIroiro.apiKey), initialApiKey);
    assert.equal(decryptSecret(accIroiro.accessToken), initialAccessTok);

    // 新規アカウント @sub_account_02 の暗号化検証
    assert.ok(accSub02.apiKey.startsWith("enc:v1:"), "apiKey must be AES-256-GCM encrypted");
    assert.ok(accSub02.apiSecret.startsWith("enc:v1:"), "apiSecret must be AES-256-GCM encrypted");
    assert.ok(accSub02.accessToken.startsWith("enc:v1:"), "accessToken must be AES-256-GCM encrypted");
    assert.ok(accSub02.accessSecret.startsWith("enc:v1:"), "accessSecret must be AES-256-GCM encrypted");

    // 復号値の検証: 共有API Keyと独自Access Token
    assert.equal(decryptSecret(accSub02.apiKey), initialApiKey, "Shared Developer App API Key matches");
    assert.equal(decryptSecret(accSub02.apiSecret), initialApiSecret, "Shared Developer App API Secret matches");
    assert.equal(decryptSecret(accSub02.accessToken), "sub02_access_token_perm", "Independent Access Token matches");
    assert.equal(decryptSecret(accSub02.accessSecret), "sub02_access_secret_perm", "Independent Access Secret matches");

    // 10-C. 再認可（Key Refresh）時の既存アカウント更新検証
    const stateDataRefresh: OAuthStateData = {
      userId: masterUserId,
      oauthToken: "tok_refresh",
      oauthTokenSecret: "sec_refresh",
      apiKey: initialApiKey,
      apiSecret: initialApiSecret,
      csrfState: "csrf_refresh",
      expiresAt: Date.now() + 600 * 1000,
    };

    const mockRefreshClientFactory = () => ({
      login: async () => ({
        accessToken: "sub02_refreshed_access_token",
        accessSecret: "sub02_refreshed_access_secret",
        screenName: "sub_account_02",
        userId: "x_user_22222",
      }),
    });

    const refreshResult = await completeOAuthCallback({
      sessionUserId: masterUserId,
      oauthToken: "tok_refresh",
      oauthVerifier: "verifier_refreshed",
      stateData: stateDataRefresh,
      clientFactory: mockRefreshClientFactory,
      prismaClient: realDbPrismaMock,
    });

    assert.equal(refreshResult.isUpdate, true, "Must be an update operation");
    const countCheck = await client.query(`SELECT COUNT(*)::int as count FROM "XAccount"`);
    assert.equal(countCheck.rows[0].count, 2, "Account count must remain 2 after re-authentication (no duplicates)");

    const updatedSub02 = await client.query(`SELECT * FROM "XAccount" WHERE "handle" = '@sub_account_02'`);
    assert.equal(decryptSecret(updatedSub02.rows[0].accessToken), "sub02_refreshed_access_token");

    // クリーンアップ
    await client.end();
    const cleanupAdmin = new Client({
      user: "postgres",
      password: "password",
      port: PG_PORT,
      host: "localhost",
      database: "postgres",
    });
    await cleanupAdmin.connect();
    await cleanupAdmin.query(`DROP DATABASE IF EXISTS ${OAUTH_TEST_DB};`);
    await cleanupAdmin.end();
  });
});
