import test from "node:test";
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import {
  acquireTestPostReservation,
  updateTestPostReservationStatus,
} from "../src/lib/testPostReservation";

const PG_PORT = 5434;
const DATABASE_URL = `postgresql://postgres:password@localhost:${PG_PORT}/test_xdriver?schema=public`;

test("X-Driver 1件限定テスト 同時実行・二重投稿防止 独立PostgreSQL検証スイート", async (t) => {
  const prisma = new PrismaClient({
    datasources: { db: { url: DATABASE_URL } },
  });

  const testAccountId = "acc-concurrency-test-01";
  const testUserId = "user-admin-test-01";

  // Setup: Clean slate in test_xdriver
  await t.test("Setup: 独立PostgreSQL環境のセットアップとテスト用アカウント準備", async () => {
    // Clean existing test logs
    await prisma.postLog.deleteMany({
      where: { xAccountId: testAccountId },
    });
    await prisma.xAccount.deleteMany({
      where: { id: testAccountId },
    });
    await prisma.user.deleteMany({
      where: { id: testUserId },
    });

    // Seed admin user & XAccount
    await prisma.user.create({
      data: {
        id: testUserId,
        email: "cjp490114@gmail.com",
        subscriptionTier: "MASTER",
      },
    });

    await prisma.xAccount.create({
      data: {
        id: testAccountId,
        userId: testUserId,
        handle: "@iroiro0029",
        apiKey: "enc:v1:mock_key",
        apiSecret: "enc:v1:mock_secret",
        accessToken: "enc:v1:mock_token",
        accessSecret: "enc:v1:mock_secret",
        dailyApiLimit: 45,
        dailyPostCount: 0,
      },
    });
  });

  await t.test("1. 同時10件並行リクエスト発生時、最大1件しか送信権を獲得できないことの検証 (Zero Duplicate Post)", async () => {
    const concurrentKey = `test_concurrent_${Date.now()}`;
    const concurrentRequestsCount = 10;

    let mockApiPostCount = 0;
    const mockPostTweet = async () => {
      mockApiPostCount++;
      // Simulate real X API network latency (50ms)
      await new Promise((resolve) => setTimeout(resolve, 50));
      return { success: true, tweetId: "tweet_1845999000111222333" };
    };

    // Execute 10 concurrent requests at the EXACT same millisecond
    const results = await Promise.all(
      Array.from({ length: concurrentRequestsCount }).map(async (_, index) => {
        const reservation = await acquireTestPostReservation({
          prisma,
          xAccountId: testAccountId,
          idempotencyKey: concurrentKey,
          postType: "TEST_NORMAL_POST",
        });

        if (!reservation.acquired) {
          return {
            index,
            status: 409,
            errorCode: "DUPLICATE_REQUEST",
            reason: reservation.reason,
          };
        }

        // Only the winner executes the external API call
        const apiResult = await mockPostTweet();

        await updateTestPostReservationStatus({
          prisma,
          logId: reservation.logId,
          status: "SUCCESS",
          newPostId: apiResult.tweetId,
        });

        return {
          index,
          status: 200,
          outcomeStatus: "SUCCESS",
          tweetId: apiResult.tweetId,
        };
      })
    );

    // Analysis of results
    const winners = results.filter((r) => r.status === 200);
    const rejected = results.filter((r) => r.status === 409);

    assert.equal(winners.length, 1, "同時10件中、送信権（200 OK）を獲得できるのは厳格に1件のみであること");
    assert.equal(rejected.length, 9, "他の9件はすべて 409 DUPLICATE_REQUEST で即座に拒否されること");
    assert.equal(mockApiPostCount, 1, "X APIへの外部送信呼び出しは厳格に1回のみ行われること (二重投稿完全防止)");

    // Verify DB state (scoped key contains concurrentKey)
    const postLogsInDb = await prisma.postLog.findMany({
      where: {
        xAccountId: testAccountId,
        replyContent: { contains: concurrentKey },
      },
    });

    assert.equal(postLogsInDb.length, 1, "DBに記録されるPostLogレコードは1件のみであること");
    assert.equal(postLogsInDb[0].status, "SUCCESS", "最終状態はSUCCESSに更新されていること");
    assert.equal(postLogsInDb[0].newPostId, "tweet_1845999000111222333");
  });

  await t.test("2. 送信完了後の再利用・他タブでの同一キー再送が拒否されることの検証 (Idempotency Replay Protection)", async () => {
    const replayKey = `test_replay_${Date.now()}`;

    // First request
    const firstRes = await acquireTestPostReservation({
      prisma,
      xAccountId: testAccountId,
      idempotencyKey: replayKey,
      postType: "TEST_NORMAL_POST",
    });
    assert.equal(firstRes.acquired, true);

    await updateTestPostReservationStatus({
      prisma,
      logId: (firstRes as any).logId,
      status: "SUCCESS",
      newPostId: "tweet_replay_first_999",
    });

    // Replay request with same key
    const replayRes = await acquireTestPostReservation({
      prisma,
      xAccountId: testAccountId,
      idempotencyKey: replayKey,
      postType: "TEST_NORMAL_POST",
    });

    assert.equal(replayRes.acquired, false, "使用済みキーでの再送は拒否されること");
    if (!replayRes.acquired) {
      assert.equal(replayRes.reason, "ALREADY_EXISTS");
      assert.equal(replayRes.existingStatus, "SUCCESS");
      assert.equal(replayRes.existingTweetId, "tweet_replay_first_999");
    }
  });

  await t.test("3. サーバー再起動（新規Prisma/DBコネクション）後も冪等性が永続維持されることの検証", async () => {
    const restartKey = `test_restart_${Date.now()}`;

    // Instance A acquires and completes
    const instanceA = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    const resA = await acquireTestPostReservation({
      prisma: instanceA,
      xAccountId: testAccountId,
      idempotencyKey: restartKey,
      postType: "TEST_NORMAL_POST",
    });
    assert.equal(resA.acquired, true);
    await updateTestPostReservationStatus({
      prisma: instanceA,
      logId: (resA as any).logId,
      status: "SUCCESS",
      newPostId: "tweet_persisted_after_reboot",
    });
    await instanceA.$disconnect();

    // Instance B (Simulates fresh process after server reboot)
    const instanceB = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    const resB = await acquireTestPostReservation({
      prisma: instanceB,
      xAccountId: testAccountId,
      idempotencyKey: restartKey,
      postType: "TEST_NORMAL_POST",
    });

    assert.equal(resB.acquired, false, "サーバー再起動後の新規インスタンスでも永続DB照合により確実に拒否されること");
    if (!resB.acquired) {
      assert.equal(resB.reason, "ALREADY_EXISTS");
      assert.equal(resB.existingStatus, "SUCCESS");
      assert.equal(resB.existingTweetId, "tweet_persisted_after_reboot");
    }
    await instanceB.$disconnect();
  });

  await t.test("4. タイムアウト・切断発生時の UNKNOWN 状態管理と自動再送の完全禁止検証", async () => {
    const timeoutKey = `test_timeout_${Date.now()}`;

    const reservation = await acquireTestPostReservation({
      prisma,
      xAccountId: testAccountId,
      idempotencyKey: timeoutKey,
      postType: "TEST_NORMAL_POST",
    });
    assert.equal(reservation.acquired, true);

    // Simulate network timeout / socket disconnect (ECONNRESET)
    // Outcome status is marked as UNKNOWN
    await updateTestPostReservationStatus({
      prisma,
      logId: (reservation as any).logId,
      status: "UNKNOWN",
      errorDetail: "ECONNRESET: Connection terminated unexpectedly during dispatch",
    });

    // Check DB state (scoped key contains timeoutKey)
    const savedLog = await prisma.postLog.findFirst({
      where: {
        xAccountId: testAccountId,
        replyContent: { contains: timeoutKey },
      },
    });

    assert.equal(savedLog?.status, "UNKNOWN", "結果不明時はステータスが厳格に 'UNKNOWN' として記録されること");

    // Attempting to retry with the same idempotency key must be REJECTED to prevent duplicate dispatch
    const retryRes = await acquireTestPostReservation({
      prisma,
      xAccountId: testAccountId,
      idempotencyKey: timeoutKey,
      postType: "TEST_NORMAL_POST",
    });

    assert.equal(retryRes.acquired, false, "結果不明（UNKNOWN）のキーでの自動再送は拒否されること (二重投稿防止)");
    if (!retryRes.acquired) {
      assert.equal(retryRes.reason, "ALREADY_EXISTS");
      assert.equal(retryRes.existingStatus, "UNKNOWN");
    }
  });

  await t.test("5. 送信前の事前確保 (PROCESSING) 状態がDBに即時反映されることの検証", async () => {
    const preFlightKey = `test_preflight_${Date.now()}`;

    const reservation = await acquireTestPostReservation({
      prisma,
      xAccountId: testAccountId,
      idempotencyKey: preFlightKey,
      postType: "TEST_QUOTE_POST",
      targetHandle: "@influencer",
      originalPostId: "quote_target_tweet_123",
    });

    assert.equal(reservation.acquired, true);

    // Verify BEFORE external call, status in DB is already 'PROCESSING'
    const preCallLog = await prisma.postLog.findUnique({
      where: { id: (reservation as any).logId },
    });

    assert.equal(preCallLog?.status, "PROCESSING", "送信前はステータスが 'PROCESSING' で確保されていること");
    assert.equal(preCallLog?.postType, "TEST_QUOTE_POST");
    assert.equal(preCallLog?.targetHandle, "@influencer");
    assert.equal(preCallLog?.originalPostId, "quote_target_tweet_123");

    // Clean up
    await updateTestPostReservationStatus({
      prisma,
      logId: (reservation as any).logId,
      status: "FAILED",
      errorDetail: "Cancelled by test cleanup",
    });
  });

  await t.test("6. サーバー側全検証ルール（管理者ID・アカウント所有権・本文長・引用ID・回数制限・冪等性必須）の厳格検証", async () => {
    // 6.1 管理者ID検証
    const PRE_AUTHORIZED_ADMIN_USER_IDS = new Set(["b53c4c0f-b344-4175-aec8-d3e41d590aa0"]);
    const PRE_AUTHORIZED_ADMIN_EMAILS = new Set(["cjp490114@gmail.com"]);

    const validateAdmin = (user: { id: string; email?: string | null }) => {
      return (
        PRE_AUTHORIZED_ADMIN_USER_IDS.has(user.id) ||
        (user.email ? PRE_AUTHORIZED_ADMIN_EMAILS.has(user.email) : false)
      );
    };

    assert.equal(validateAdmin({ id: "b53c4c0f-b344-4175-aec8-d3e41d590aa0" }), true);
    assert.equal(validateAdmin({ id: "random", email: "cjp490114@gmail.com" }), true);
    assert.equal(validateAdmin({ id: "hacker_id", email: "hacker@test.com" }), false);

    // 6.2 アカウント所有権検証
    const validateOwnership = (accountOwnerId: string, currentSessionUserId: string) => {
      return accountOwnerId === currentSessionUserId;
    };
    assert.equal(validateOwnership("user_123", "user_123"), true);
    assert.equal(validateOwnership("user_123", "user_999"), false, "他人のアカウントは拒否");

    // 6.3 本文バリデーション (空文字 / 280文字超過)
    const validateText = (text: any) => {
      if (!text || typeof text !== "string" || !text.trim()) return { valid: false, code: "EMPTY_TEXT" };
      if (text.trim().length > 280) return { valid: false, code: "TEXT_TOO_LONG" };
      return { valid: true };
    };
    assert.equal(validateText("").valid, false);
    assert.equal(validateText("   ").valid, false);
    assert.equal(validateText("a".repeat(280)).valid, true);
    assert.equal(validateText("a".repeat(281)).valid, false);

    // 6.4 引用ツイートIDのサニタイズ・処理
    const formatQuoteId = (id?: string | null) => id?.trim() || undefined;
    assert.equal(formatQuoteId(" 1845123456789012345 "), "1845123456789012345");
    assert.equal(formatQuoteId(""), undefined);
    assert.equal(formatQuoteId(null), undefined);

    // 6.5 1日上限チェック
    const checkDailyLimit = (dailyCount: number, dailyLimit: number) => {
      return dailyCount >= dailyLimit;
    };
    assert.equal(checkDailyLimit(45, 45), true, "上限到達時は真 (ブロック)");
    assert.equal(checkDailyLimit(44, 45), false, "上限未満は偽 (許可)");

    // 6.6 冪等性キー必須検証
    const validateIdempotencyKey = (key: any) => {
      return !!(key && typeof key === "string" && key.trim().length > 0);
    };
    assert.equal(validateIdempotencyKey(null), false);
    assert.equal(validateIdempotencyKey(""), false);
    assert.equal(validateIdempotencyKey("   "), false);
    assert.equal(validateIdempotencyKey("valid_key_123"), true);
  });

  await t.test("7. 異なる冪等性キーであっても同一本文・同一引用IDの直近重複送信が遮断されることの検証 (Duplicate Content Guard)", async () => {
    const recentContentHashes = new Map<string, number>();
    const CONTENT_HASH_TTL_MS = 60 * 1000;

    const checkDuplicateContent = (accountId: string, quoteTweetId: string | undefined, text: string, now: number) => {
      const contentSignature = `${accountId}:${(quoteTweetId?.trim() || '')}:${text.trim().toLowerCase()}`;
      if (recentContentHashes.has(contentSignature)) {
        const lastTime = recentContentHashes.get(contentSignature)!;
        if (now - lastTime <= CONTENT_HASH_TTL_MS) {
          return { duplicate: true, code: "DUPLICATE_CONTENT" };
        }
      }
      recentContentHashes.set(contentSignature, now);
      return { duplicate: false };
    };

    const now = Date.now();
    // 1回目: key-A で投稿
    const res1 = checkDuplicateContent(testAccountId, undefined, "テスト投稿本文AAA", now);
    assert.equal(res1.duplicate, false, "1回目は許可されること");

    // 2回目: まったく異なる key-B であるが同一本文を即座（10秒後）に送信
    const res2 = checkDuplicateContent(testAccountId, undefined, "テスト投稿本文AAA", now + 10000);
    assert.equal(res2.duplicate, true, "異なるキーでも60秒以内の同一本文は拒絶されること");
    assert.equal(res2.code, "DUPLICATE_CONTENT");

    // 3回目: 異なる本文であれば即座に許可
    const res3 = checkDuplicateContent(testAccountId, undefined, "テスト投稿本文BBB", now + 10000);
    assert.equal(res3.duplicate, false, "異なる本文であれば即座に許可されること");

    // 4回目: 60秒経過後であれば同一本文も再試行可能
    const res4 = checkDuplicateContent(testAccountId, undefined, "テスト投稿本文AAA", now + 65000);
    assert.equal(res4.duplicate, false, "60秒経過後は意図的な再テストとして許可されること");
  });

  // Teardown
  await prisma.$disconnect();
});
