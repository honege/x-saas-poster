import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import {
  createSignedApprovalToken,
  verifySignedApprovalToken,
  validateOneTimeApproval,
  validateStructuralRestrictions,
  validateTextRestrictions,
  computeTextHash,
  computeTokenHash,
  ApprovalValidationError,
  MAX_APPROVAL_TTL_MS,
  TestPostApproval,
  getEnvApprovalConfig,
} from '../src/lib/testPostApproval';
import {
  acquireTestPostReservation,
  updateTestPostReservationStatus,
} from '../src/lib/testPostReservation';
import { postTestTweet } from '../src/lib/twitter';

test('=== PHASE 5-2 & 5-3: Test Post One-Time Approval & Safety Verification ===', async (t) => {
  const testSecret = 'test-secret-key-phase5-2-32bytes-ok!';
  const testAccountId = '5d53402c-8636-4515-987d-e93d19a38824'; // @yamadam0001
  const approvedText = 'X-Driver 接続テスト';

  // 1. Text & Structural Restrictions
  await t.test('1. 構造制約: 引用ID・メディア添付・URLの厳格拒否', () => {
    // 引用投稿の拒否
    assert.throws(
      () => validateStructuralRestrictions({ quoteTweetId: '1845123456789' }),
      (err: any) => err instanceof ApprovalValidationError && err.code === 'QUOTE_PROHIBITED'
    );

    // メディア添付の拒否
    assert.throws(
      () => validateStructuralRestrictions({ mediaUrls: 'https://example.com/image.png' }),
      (err: any) => err instanceof ApprovalValidationError && err.code === 'MEDIA_PROHIBITED'
    );

    // URL付き投稿の拒否
    assert.throws(
      () => validateTextRestrictions('テスト投稿 https://example.com/test'),
      (err: any) => err instanceof ApprovalValidationError && err.code === 'URL_PROHIBITED'
    );

    // 空本文の拒否
    assert.throws(
      () => validateTextRestrictions('   '),
      (err: any) => err instanceof ApprovalValidationError && err.code === 'EMPTY_TEXT'
    );

    // 280文字超過の拒否
    assert.throws(
      () => validateTextRestrictions('a'.repeat(281)),
      (err: any) => err instanceof ApprovalValidationError && err.code === 'TEXT_TOO_LONG'
    );

    // 正常な通常テキスト
    assert.doesNotThrow(() => validateStructuralRestrictions({ quoteTweetId: '', mediaUrls: '' }));
    assert.doesNotThrow(() => validateTextRestrictions(approvedText));
  });

  // 2. Token Creation & Verification
  await t.test('2. 署名付きワンタイム承認トークンの作成・検証・改ざん検知', () => {
    const { token, approval } = createSignedApprovalToken({
      approvedAccountId: testAccountId,
      text: approvedText,
      ttlMs: 15 * 60 * 1000,
      secretOverride: testSecret,
    });

    assert.ok(token.startsWith('appr_v1.'));
    assert.equal(approval.approvedAccountId, testAccountId);
    assert.equal(approval.approvedTextHash, computeTextHash(approvedText));

    // 正しい署名での復元
    const verified = verifySignedApprovalToken(token, testSecret);
    assert.ok(verified);
    assert.equal(verified?.approvedAccountId, testAccountId);
    assert.equal(verified?.approvedTextHash, computeTextHash(approvedText));

    // 改ざんトークンの拒否（シグネチャ変更）
    const tamperedSig = token.slice(0, -5) + 'xxxxx';
    assert.equal(verifySignedApprovalToken(tamperedSig, testSecret), null);

    // 異なる秘密鍵での署名拒否
    assert.equal(verifySignedApprovalToken(token, 'wrong-secret-key-here'), null);
  });

  // 3. Approval Validation Logic
  await t.test('3. ワンタイム承認バリデーションの網羅的検証', () => {
    const { token } = createSignedApprovalToken({
      approvedAccountId: testAccountId,
      text: approvedText,
      ttlMs: 10 * 60 * 1000,
      secretOverride: testSecret,
    });

    // 3.1 正常検証
    const res = validateOneTimeApproval({
      providedToken: token,
      accountId: testAccountId,
      text: approvedText,
      secretOverride: testSecret,
    });
    assert.ok(res.approval);
    assert.equal(res.approval.approvedAccountId, testAccountId);

    // 3.2 アカウント不一致の拒否
    assert.throws(
      () =>
        validateOneTimeApproval({
          providedToken: token,
          accountId: 'different-account-uuid-999',
          text: approvedText,
          secretOverride: testSecret,
        }),
      (err: any) => err instanceof ApprovalValidationError && err.code === 'ACCOUNT_MISMATCH'
    );

    // 3.3 本文改ざん・不一致の拒否
    assert.throws(
      () =>
        validateOneTimeApproval({
          providedToken: token,
          accountId: testAccountId,
          text: approvedText + '（改ざん本文）',
          secretOverride: testSecret,
        }),
      (err: any) => err instanceof ApprovalValidationError && err.code === 'TEXT_HASH_MISMATCH'
    );

    // 3.4 有効期限切れの拒否 (15分経過後)
    const futureTime = Date.now() + 11 * 60 * 1000; // 11 minutes later (ttl was 10 mins)
    assert.throws(
      () =>
        validateOneTimeApproval({
          providedToken: token,
          accountId: testAccountId,
          text: approvedText,
          now: futureTime,
          secretOverride: testSecret,
        }),
      (err: any) => err instanceof ApprovalValidationError && err.code === 'APPROVAL_EXPIRED'
    );

    // 3.5 サーバー側承認未設定時の拒否
    assert.throws(
      () =>
        validateOneTimeApproval({
          providedToken: 'normal_token_123',
          accountId: testAccountId,
          text: approvedText,
          envConfigOverride: null, // 未設定
        }),
      (err: any) => err instanceof ApprovalValidationError && err.code === 'NO_ACTIVE_APPROVAL'
    );

    // 3.6 環境変数設定による承認成功
    const envApproval: TestPostApproval = {
      approvalToken: 'appr_env_token_2026',
      approvedAccountId: testAccountId,
      approvedTextHash: computeTextHash(approvedText),
      createdAt: Date.now(),
      expiresAt: Date.now() + 15 * 60 * 1000,
    };

    const envRes = validateOneTimeApproval({
      providedToken: 'appr_env_token_2026',
      accountId: testAccountId,
      text: approvedText,
      envConfigOverride: envApproval,
    });
    assert.equal(envRes.approvalTokenKey, 'appr_env_token_2026');
  });

  // 3-B. Environment-based Approval Configuration (Phase 5-5) Tests
  await t.test('3-B. 環境変数ベースの承認設定（getEnvApprovalConfig）と15分失効・不一致拒否', () => {
    const savedEnv = { ...process.env };
    try {
      const token = 'appr_256bit_hex_token_for_phase5_test';
      const now = Date.now();
      const expiresAt = now + 15 * 60 * 1000;
      const textHash = computeTextHash(approvedText);

      // 3-B.1 環境変数が不足している場合は null を返却
      delete process.env.X_TEST_POST_APPROVAL_TOKEN;
      assert.equal(getEnvApprovalConfig(), null);

      // 3-B.2 全環境変数が正しくセットされた場合の正常パース
      process.env.X_TEST_POST_APPROVAL_TOKEN = token;
      process.env.X_TEST_POST_APPROVED_ACCOUNT_ID = testAccountId;
      process.env.X_TEST_POST_APPROVED_TEXT_HASH = textHash;
      process.env.X_TEST_POST_APPROVED_CREATED_AT = String(now);
      process.env.X_TEST_POST_APPROVED_EXPIRES_AT = String(expiresAt);

      const parsed = getEnvApprovalConfig();
      assert.ok(parsed);
      assert.equal(parsed?.approvalToken, token);
      assert.equal(parsed?.approvedAccountId, testAccountId);
      assert.equal(parsed?.approvedTextHash, textHash);
      assert.equal(parsed?.createdAt, now);
      assert.equal(parsed?.expiresAt, expiresAt);

      // 3-B.3 validateOneTimeApproval で環境変数から正常承認
      const validRes = validateOneTimeApproval({
        accountId: testAccountId,
        text: approvedText,
        now: now + 5000,
      });
      assert.equal(validRes.approvalTokenKey, token);

      // 3-B.4 クライアントが一致するトークンを送信しても正常承認
      const matchedRes = validateOneTimeApproval({
        providedToken: token,
        accountId: testAccountId,
        text: approvedText,
        now: now + 5000,
      });
      assert.equal(matchedRes.approvalTokenKey, token);

      // 3-B.5 クライアントが不一致トークンを送信した場合は拒否
      assert.throws(
        () =>
          validateOneTimeApproval({
            providedToken: 'wrong_token_123',
            accountId: testAccountId,
            text: approvedText,
            now: now + 5000,
          }),
        (err: any) => err instanceof ApprovalValidationError && err.code === 'INVALID_APPROVAL_TOKEN'
      );

      // 3-B.6 15分経過後の期限切れ拒否（APPROVAL_EXPIRED）
      assert.throws(
        () =>
          validateOneTimeApproval({
            accountId: testAccountId,
            text: approvedText,
            now: expiresAt + 1000,
          }),
        (err: any) => err instanceof ApprovalValidationError && err.code === 'APPROVAL_EXPIRED'
      );

      // 3-B.7 TTLが15分過大設定時の拒否（APPROVAL_MAX_TTL_EXCEEDED）
      process.env.X_TEST_POST_APPROVED_EXPIRES_AT = String(now + 16 * 60 * 1000);
      assert.throws(
        () =>
          validateOneTimeApproval({
            accountId: testAccountId,
            text: approvedText,
            now,
          }),
        (err: any) => err instanceof ApprovalValidationError && err.code === 'APPROVAL_MAX_TTL_EXCEEDED'
      );
    } finally {
      process.env = savedEnv;
    }
  });

  // 4. DB Atomicity & One-Time Enforcement Tests (with Token Hashing)
  await t.test('4. DB原子性: 異なる冪等性キーでの同一承認再利用禁止 & トークンハッシュ保存', async () => {
    const postLogs: any[] = [];
    const postLogHandler = {
      findFirst: async ({ where }: any) => {
        if (Array.isArray(where.OR)) {
          for (const cond of where.OR) {
            if (cond.replyContent?.contains) {
              const found = postLogs.find((l) => l.replyContent.includes(cond.replyContent.contains));
              if (found) return found;
            }
          }
        }
        if (where.replyContent?.contains) {
          const searchStr = where.replyContent.contains;
          return postLogs.find((l) => l.replyContent.includes(searchStr)) || null;
        }
        if (where.replyContent?.in) {
          const list = where.replyContent.in;
          return postLogs.find((l) => list.includes(l.replyContent)) || null;
        }
        return null;
      },
      create: async ({ data }: any) => {
        const record = { id: `log_${Date.now()}_${Math.random()}`, ...data };
        postLogs.push(record);
        return record;
      },
      update: async ({ where, data }: any) => {
        const target = postLogs.find((l) => l.id === where.id);
        if (target) Object.assign(target, data);
        return target;
      },
    };

    const mockPrisma = {
      postLog: postLogHandler,
      $transaction: async (fn: any) => {
        const tx = {
          $queryRaw: async () => [{ acquired: true }],
          postLog: postLogHandler,
        };
        return await fn(tx);
      },
    };

    const rawApprovalToken = 'appr_unique_test_token_super_secret_12345';
    const expectedTokenHash = computeTokenHash(rawApprovalToken);

    // 1回目のリクエスト（key1）: 送信権取得に成功する
    const res1 = await acquireTestPostReservation({
      prisma: mockPrisma,
      xAccountId: testAccountId,
      idempotencyKey: 'idemp-key-001',
      approvalToken: rawApprovalToken,
      postType: 'TEST_NORMAL_POST',
    });
    assert.equal(res1.acquired, true);

    // DB検証: 平文トークンはDBに保存されず、トークンハッシュのみが保存されていること
    assert.equal(postLogs.length, 1);
    assert.ok(
      !postLogs[0].replyContent.includes(rawApprovalToken),
      '平文のapprovalTokenはDBに決して保存されないこと'
    );
    assert.ok(
      postLogs[0].replyContent.includes(`approval:${expectedTokenHash}`),
      'ハッシュ化されたtokenHashがDBに保存されていること'
    );

    // 1回目の状態をSUCCESSに更新
    if (res1.acquired) {
      await updateTestPostReservationStatus({
        prisma: mockPrisma,
        logId: res1.logId,
        status: 'SUCCESS',
        newPostId: 'tweet_1234567890',
      });
    }

    // 2回目のリクエスト（★全く別のidempotencyKey key2を使用）: 承認トークンが同じなのでAPPROVAL_ALREADY_USEDで拒否される
    const res2 = await acquireTestPostReservation({
      prisma: mockPrisma,
      xAccountId: testAccountId,
      idempotencyKey: 'idemp-key-brand-new-002',
      approvalToken: rawApprovalToken, // 同一承認
      postType: 'TEST_NORMAL_POST',
    });
    assert.equal(res2.acquired, false);
    if (!res2.acquired) {
      assert.equal(res2.reason, 'APPROVAL_ALREADY_USED');
      assert.equal(res2.existingStatus, 'SUCCESS');
      assert.equal(res2.existingTweetId, 'tweet_1234567890');
    }

    // 3回目のリクエスト（さらに別のkey3）: やはり拒否
    const res3 = await acquireTestPostReservation({
      prisma: mockPrisma,
      xAccountId: testAccountId,
      idempotencyKey: 'idemp-key-brand-new-003',
      approvalToken: rawApprovalToken,
      postType: 'TEST_NORMAL_POST',
    });
    assert.equal(res3.acquired, false);
    if (!res3.acquired) {
      assert.equal(res3.reason, 'APPROVAL_ALREADY_USED');
    }
  });

  // 4-B. Single Execution Slot (Phase 5-4) Enforcement Tests
  await t.test('4-B. スロット枠保証: 新規承認トークン・新規一意キーであっても同一スロットの2重実行を永久拒否', async () => {
    const postLogs: any[] = [];
    const postLogHandler = {
      findFirst: async ({ where }: any) => {
        if (Array.isArray(where.OR)) {
          for (const cond of where.OR) {
            if (cond.replyContent?.contains) {
              const found = postLogs.find((l) => l.replyContent.includes(cond.replyContent.contains));
              if (found) return found;
            }
          }
        }
        if (where.replyContent?.contains) {
          const searchStr = where.replyContent.contains;
          return postLogs.find((l) => l.replyContent.includes(searchStr)) || null;
        }
        return null;
      },
      create: async ({ data }: any) => {
        const record = { id: `log_${Date.now()}_${Math.random()}`, ...data };
        postLogs.push(record);
        return record;
      },
      update: async ({ where, data }: any) => {
        const target = postLogs.find((l) => l.id === where.id);
        if (target) Object.assign(target, data);
        return target;
      },
    };

    const mockPrisma = {
      postLog: postLogHandler,
      $transaction: async (fn: any) => {
        const tx = {
          $queryRaw: async () => [{ acquired: true }],
          postLog: postLogHandler,
        };
        return await fn(tx);
      },
    };

    const slotScope = 'phase5_single_test_20261022';
    const token1 = 'appr_token_1_valid';
    const token2 = 'appr_token_2_newly_issued_token';

    // 1回目の実行（token1, key1）: 成功
    const res1 = await acquireTestPostReservation({
      prisma: mockPrisma,
      xAccountId: testAccountId,
      idempotencyKey: 'slot-test-key-1',
      approvalToken: token1,
      slotScope,
      postType: 'TEST_NORMAL_POST',
    });
    assert.equal(res1.acquired, true);

    // 三重複合のPostLog保存を確認
    assert.equal(postLogs.length, 1);
    const content = postLogs[0].replyContent;
    assert.ok(content.startsWith(`slot:${slotScope}:`), 'slotScopeプレフィックスで開始');
    assert.ok(content.includes(`approval:${computeTokenHash(token1)}`), 'トークンハッシュを含む');
    assert.ok(content.includes('idempotency:'), 'idempotencyKeyを含む');

    // 2回目の実行（★新規トークン token2, 新規一意キー key2 を使用）
    // トークンや一意キーが新しくても、スロット（phase5_single_test_20261022）が同じなので拒否される
    const res2 = await acquireTestPostReservation({
      prisma: mockPrisma,
      xAccountId: testAccountId,
      idempotencyKey: 'slot-test-key-2-new',
      approvalToken: token2,
      slotScope,
      postType: 'TEST_NORMAL_POST',
    });
    assert.equal(res2.acquired, false);
    if (!res2.acquired) {
      assert.equal(res2.reason, 'TEST_SLOT_ALREADY_USED');
    }
  });

  // 5. Concurrency Test (10 simultaneous requests with the same approvalToken)
  await t.test('5. 並行性: 同時10件リクエストで最大1件のみが実行権を取得', async () => {
    const postLogs: any[] = [];
    const heldLocks = new Set<string>();

    const postLogHandler = {
      findFirst: async ({ where }: any) => {
        if (Array.isArray(where.OR)) {
          for (const cond of where.OR) {
            if (cond.replyContent?.contains) {
              const found = postLogs.find((l) => l.replyContent.includes(cond.replyContent.contains));
              if (found) return found;
            }
          }
        }
        if (where.replyContent?.contains) {
          const searchStr = where.replyContent.contains;
          return postLogs.find((l) => l.replyContent.includes(searchStr)) || null;
        }
        return null;
      },
      create: async ({ data }: any) => {
        const record = { id: `log_${Date.now()}_${Math.random()}`, ...data };
        postLogs.push(record);
        return record;
      },
      update: async ({ where, data }: any) => {
        const target = postLogs.find((l) => l.id === where.id);
        if (target) Object.assign(target, data);
        return target;
      },
    };

    const mockPrisma = {
      postLog: postLogHandler,
      $transaction: async (fn: any) => {
        const txOwnedLocks = new Set<string>();
        const tx = {
          $queryRaw: async (queryParts: TemplateStringsArray, ...values: any[]) => {
            // lock namespace and key
            const lockKey = values.join(':');
            if (heldLocks.has(lockKey) && !txOwnedLocks.has(lockKey)) {
              return [{ acquired: false }];
            }
            heldLocks.add(lockKey);
            txOwnedLocks.add(lockKey);
            return [{ acquired: true }];
          },
          postLog: postLogHandler,
        };

        try {
          return await fn(tx);
        } finally {
          for (const lk of txOwnedLocks) {
            heldLocks.delete(lk);
          }
        }
      },
    };

    const concurrentApprovalToken = 'appr_concurrent_token_999';

    // 10件同時に送信
    const promises = Array.from({ length: 10 }).map((_, i) =>
      acquireTestPostReservation({
        prisma: mockPrisma,
        xAccountId: testAccountId,
        idempotencyKey: `concurrent-key-${i}`,
        approvalToken: concurrentApprovalToken,
        postType: 'TEST_NORMAL_POST',
      })
    );

    const results = await Promise.all(promises);
    const successCount = results.filter((r) => r.acquired === true).length;
    const rejectedCount = results.filter((r) => r.acquired === false).length;

    assert.equal(successCount, 1, '同時10件中、実行権を獲得できるのは厳格に1件のみ');
    assert.equal(rejectedCount, 9, '残りの9件はすべて拒否されること');
  });

  // 6. Unknown Outcome & Network Error Safety
  await t.test('6. 状態管理: NETWORK_ERROR発生時のUNKNOWN状態と自動再送禁止', async () => {
    const mockClient = {
      readWrite: {
        v2: {
          tweet: async () => {
            const err: any = new Error('connect ETIMEDOUT 104.244.42.1:443');
            err.code = 'ETIMEDOUT';
            throw err;
          },
        },
      },
    };

    const result = await postTestTweet(
      {
        apiKey: 'mock-key',
        apiSecret: 'mock-secret',
        accessToken: 'mock-token',
        accessSecret: 'mock-secret',
        text: 'タイムアウト検証テスト',
      },
      mockClient
    );

    assert.equal(result.success, false);
    assert.equal(result.outcomeStatus, 'UNKNOWN');
    assert.equal(result.errorCode, 'NETWORK_ERROR');
  });

  // 7. Safety switch off: External API communication blocked
  await t.test('7. 停止スイッチ維持: X_TEST_POST_ENABLED=false時の実通信完全遮断', async () => {
    const originalSwitch = process.env.X_TEST_POST_ENABLED;
    const originalDispatch = process.env.X_API_DISPATCH_ENABLED;
    process.env.X_TEST_POST_ENABLED = 'false';
    process.env.X_API_DISPATCH_ENABLED = 'false';

    try {
      let networkCalled = false;
      const fakeNetworkClient = {
        readWrite: {
          v2: {
            tweet: async () => {
              networkCalled = true;
              return { data: { id: '999999' } };
            },
          },
        },
      };

      const result = await postTestTweet({
        apiKey: 'k',
        apiSecret: 's',
        accessToken: 't',
        accessSecret: 'as',
        text: '停止中テスト',
      });

      assert.equal(result.success, false);
      assert.equal(result.errorCode, 'DISPATCH_BLOCKED');
      assert.equal(networkCalled, false, 'X APIへの通信は一切発生しないこと');
    } finally {
      process.env.X_TEST_POST_ENABLED = originalSwitch;
      process.env.X_API_DISPATCH_ENABLED = originalDispatch;
    }
  });
});
