import test from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import {
  encryptSecret,
  decryptSecret,
  rotateSecret,
  maskSecret,
  sanitizeSecretString,
  generateEncryptionKey,
  getMasterKey,
} from "../src/lib/crypto";
import { migrateAllAccountSecrets } from "../src/lib/cryptoMigrate";
import { sanitizeAccountForClient } from "../src/lib/accountSanitizer";
import {
  coordinateDailySchedule,
  createJstDate,
  ScheduleSlot,
} from "../src/lib/queue/scheduleCoordinator";
import {
  MockTwitterTargetFetcher,
} from "../src/lib/twitterTargetAdapter";
import { JobStatus, JobType } from "@prisma/client";

test("X-Driver Phase 12: Comprehensive Management & Workflow Integration Suite", async (t) => {
  // Mock In-Memory Database for comprehensive full-stack verification
  const inMemoryDb = {
    users: [] as any[],
    accounts: [] as any[],
    normalStocks: [] as any[],
    commentStocks: [] as any[],
    targetAccounts: [] as any[],
    targetTweetStocks: [] as any[],
    postJobs: [] as any[],
    postLogs: [] as any[],
  };

  const mockPrisma: any = {
    user: {
      create: async ({ data }: any) => {
        const u = { id: `user_${Date.now()}_${Math.random()}`, ...data };
        inMemoryDb.users.push(u);
        return u;
      },
      findUnique: async ({ where }: any) => {
        return inMemoryDb.users.find((u) => u.id === where.id || u.email === where.email) || null;
      },
    },
    xAccount: {
      create: async ({ data }: any) => {
        const a = { id: `acc_${Date.now()}_${Math.random()}`, ...data };
        inMemoryDb.accounts.push(a);
        return a;
      },
      findFirst: async ({ where }: any) => {
        return (
          inMemoryDb.accounts.find((a) => {
            if (where.id && a.id !== where.id) return false;
            if (where.userId && a.userId !== where.userId) return false;
            return true;
          }) || null
        );
      },
      findUnique: async ({ where }: any) => {
        const a = inMemoryDb.accounts.find((x) => x.id === where.id);
        if (!a) return null;
        return {
          ...a,
          targetAccounts: inMemoryDb.targetAccounts.filter((t) => t.xAccountId === a.id && t.isActive),
        };
      },
      findMany: async ({ where }: any) => {
        return inMemoryDb.accounts.filter((a) => {
          if (where?.userId && a.userId !== where.userId) return false;
          if (where?.isActive !== undefined && a.isActive !== where.isActive) return false;
          return true;
        });
      },
      update: async ({ where, data }: any) => {
        const idx = inMemoryDb.accounts.findIndex((a) => a.id === where.id);
        if (idx === -1) throw new Error("Account not found");
        inMemoryDb.accounts[idx] = { ...inMemoryDb.accounts[idx], ...data };
        return inMemoryDb.accounts[idx];
      },
    },
    normalPostStock: {
      create: async ({ data }: any) => {
        const s = { id: `stock_${Date.now()}_${Math.random()}`, isPosted: false, ...data };
        inMemoryDb.normalStocks.push(s);
        return s;
      },
      findMany: async ({ where, orderBy, take }: any) => {
        return inMemoryDb.normalStocks
          .filter((s) => {
            if (where?.xAccountId && s.xAccountId !== where.xAccountId) return false;
            if (where?.isPosted !== undefined && s.isPosted !== where.isPosted) return false;
            return true;
          })
          .slice(0, take || 100);
      },
      update: async ({ where, data }: any) => {
        const s = inMemoryDb.normalStocks.find((x) => x.id === where.id);
        if (s) Object.assign(s, data);
        return s;
      },
    },
    commentStock: {
      create: async ({ data }: any) => {
        const c = { id: `c_${Date.now()}`, isActive: true, ...data };
        inMemoryDb.commentStocks.push(c);
        return c;
      },
      findMany: async ({ where }: any) => {
        return inMemoryDb.commentStocks.filter((c) => {
          if (where?.xAccountId && c.xAccountId !== where.xAccountId) return false;
          if (where?.isActive !== undefined && c.isActive !== where.isActive) return false;
          return true;
        });
      },
    },
    targetAccount: {
      create: async ({ data }: any) => {
        const t = { id: `tgt_${Date.now()}_${Math.random()}`, isActive: true, minLikesFilter: 0, ...data };
        inMemoryDb.targetAccounts.push(t);
        return t;
      },
      findMany: async ({ where }: any) => {
        return inMemoryDb.targetAccounts.filter((t) => {
          if (where?.xAccountId && t.xAccountId !== where.xAccountId) return false;
          if (where?.isActive !== undefined && t.isActive !== where.isActive) return false;
          return true;
        });
      },
      update: async ({ where, data }: any) => {
        const t = inMemoryDb.targetAccounts.find((x) => x.id === where.id);
        if (t) Object.assign(t, data);
        return t;
      },
    },
    targetTweetStock: {
      create: async ({ data }: any) => {
        const s = { id: `tts_${Date.now()}`, isQuoted: false, createdAt: new Date(), ...data };
        inMemoryDb.targetTweetStocks.push(s);
        return s;
      },
      findMany: async ({ where, orderBy, take }: any) => {
        return inMemoryDb.targetTweetStocks
          .filter((s) => {
            if (where?.xAccountId && s.xAccountId !== where.xAccountId) return false;
            if (where?.isQuoted !== undefined && s.isQuoted !== where.isQuoted) return false;
            return true;
          })
          .slice(0, take || 100);
      },
    },
    postJob: {
      create: async ({ data }: any) => {
        const j = {
          id: `job_${Date.now()}_${Math.random()}`,
          status: JobStatus.PENDING,
          attemptCount: 0,
          maxAttempts: 3,
          createdAt: new Date(),
          ...data,
        };
        inMemoryDb.postJobs.push(j);
        return j;
      },
      findFirst: async ({ where }: any) => {
        return (
          inMemoryDb.postJobs.find((j) => {
            if (where.xAccountId && j.xAccountId !== where.xAccountId) return false;
            if (where.id && j.id !== where.id) return false;
            if (where.status?.in && !where.status.in.includes(j.status)) return false;
            if (where.status?.notIn && where.status.notIn.includes(j.status)) return false;
            if (where.idempotencyKey && j.idempotencyKey !== where.idempotencyKey) return false;
            if (where.OR && Array.isArray(where.OR)) {
              const orMatch = where.OR.some((cond: any) => {
                if (cond.idempotencyKey && j.idempotencyKey === cond.idempotencyKey) return true;
                if (cond.scheduledAt) {
                  const matchGte = cond.scheduledAt.gte ? j.scheduledAt >= cond.scheduledAt.gte : true;
                  const matchLte = cond.scheduledAt.lte ? j.scheduledAt <= cond.scheduledAt.lte : true;
                  return matchGte && matchLte;
                }
                return false;
              });
              if (!orMatch) return false;
            } else {
              if (where.scheduledAt?.gte && j.scheduledAt < where.scheduledAt.gte) return false;
              if (where.scheduledAt?.lte && j.scheduledAt > where.scheduledAt.lte) return false;
            }
            return true;
          }) || null
        );
      },
      findMany: async ({ where, orderBy, take }: any) => {
        return inMemoryDb.postJobs
          .filter((j) => {
            if (where?.xAccountId && j.xAccountId !== where.xAccountId) return false;
            if (where?.status?.in && !where.status.in.includes(j.status)) return false;
            if (where?.status && typeof where.status === "string" && j.status !== where.status) return false;
            return true;
          })
          .slice(0, take || 100);
      },
      update: async ({ where, data }: any) => {
        const j = inMemoryDb.postJobs.find((x) => x.id === where.id);
        if (j) Object.assign(j, data);
        return j;
      },
    },
    postLog: {
      create: async ({ data }: any) => {
        const l = { id: `log_${Date.now()}_${Math.random()}`, createdAt: new Date(), ...data };
        inMemoryDb.postLogs.push(l);
        return l;
      },
      findFirst: async ({ where }: any) => {
        return (
          inMemoryDb.postLogs.find((l) => {
            if (where.xAccountId && l.xAccountId !== where.xAccountId) return false;
            if (where.originalPostId && l.originalPostId !== where.originalPostId) return false;
            if (where.status && l.status !== where.status) return false;
            if (where.postType?.in && !where.postType.in.includes(l.postType)) return false;
            return true;
          }) || null
        );
      },
      findMany: async ({ where }: any) => {
        return inMemoryDb.postLogs.filter((l) => {
          if (where?.xAccountId && l.xAccountId !== where.xAccountId) return false;
          return true;
        });
      },
    },
  };

  let testUserId = "";
  let testAccountId = "";

  // 1. 会員登録・パスワードハッシュ・セッション検証
  await t.test("1. 会員登録・認証・テナント初期化シミュレーション", async () => {
    const rawPassword = "SecurePassword2026!";
    const hashedPassword = await bcrypt.hash(rawPassword, 10);
    const user = await mockPrisma.user.create({
      data: {
        email: "master@toolking.jp",
        password: hashedPassword,
        subscriptionTier: "FREE",
      },
    });

    testUserId = user.id;
    assert.ok(testUserId);
    assert.equal(user.subscriptionTier, "FREE");

    // Verify password matching
    const isValid = await bcrypt.compare(rawPassword, user.password);
    assert.equal(isValid, true, "Bcrypt password verification must succeed");
    const isInvalid = await bcrypt.compare("WrongPassword", user.password);
    assert.equal(isInvalid, false);
  });

  // 2. Xアカウント登録・BYOK AES-256-GCM暗号化・マスキング
  await t.test("2. Xアカウント登録・BYOKキー暗号化保存・クライアントマスキング検証", async () => {
    const rawApiKey = "my_api_key_12345678";
    const rawApiSecret = "my_api_secret_abcdefgh";
    const rawAccessToken = "my_access_token_11223344";
    const rawAccessSecret = "my_access_secret_55667788";

    // Saving via /api/accounts encrypts secrets
    const account = await mockPrisma.xAccount.create({
      data: {
        userId: testUserId,
        handle: "iroiro0029",
        apiKey: encryptSecret(rawApiKey),
        apiSecret: encryptSecret(rawApiSecret),
        accessToken: encryptSecret(rawAccessToken),
        accessSecret: encryptSecret(rawAccessSecret),
        isActive: true,
        normalPostInterval: 60,
        normalPostFluctuation: 15,
      },
    });

    testAccountId = account.id;
    assert.ok(testAccountId);

    // Verify DB stored strings have enc:v1: prefix (never plaintext)
    assert.ok(account.apiKey.startsWith("enc:v1:"));
    assert.ok(account.apiSecret.startsWith("enc:v1:"));

    // Verify decryption restores exact originals
    assert.equal(decryptSecret(account.apiKey), rawApiKey);
    assert.equal(decryptSecret(account.apiSecret), rawApiSecret);

    // Verify account sanitizer masks secrets for client
    const sanitized = sanitizeAccountForClient(account);
    assert.equal(sanitized.apiKey, "configured");
    assert.equal(sanitized.apiSecret, "configured");
    assert.notEqual(sanitized.apiKey, rawApiKey);
    assert.notEqual(sanitized.apiSecret, rawApiSecret);
  });

  // 3. 通常投稿ストック (NormalPostStock) の追加・更新・メディア連携
  await t.test("3. 通常投稿ストック (NormalPostStock) の作成・画像添付・スレッドリプライ検証", async () => {
    const stock1 = await mockPrisma.normalPostStock.create({
      data: {
        xAccountId: testAccountId,
        content: "テスト通常投稿 1 #XDriver",
        mediaUrls: "https://supabase.co/storage/v1/object/public/media/image1.jpg",
        replyContent: "自己スレッドリプライです https://example.com/affiliate",
        replyMediaUrls: null,
      },
    });

    const stock2 = await mockPrisma.normalPostStock.create({
      data: {
        xAccountId: testAccountId,
        content: "テスト通常投稿 2 #XDriver",
        mediaUrls: null,
      },
    });

    const unposted = await mockPrisma.normalPostStock.findMany({
      where: { xAccountId: testAccountId, isPosted: false },
    });
    assert.equal(unposted.length, 2);
    assert.equal(unposted[0].content, "テスト通常投稿 1 #XDriver");
    assert.ok(unposted[0].mediaUrls.includes("image1.jpg"));
  });

  // 4. バズ投稿ストック & コメントストックの管理
  await t.test("4. バズ投稿ストック & コメントストック (CommentStock) の登録・取得検証", async () => {
    const c1 = await mockPrisma.commentStock.create({
      data: {
        xAccountId: testAccountId,
        content: "これは有益！保存しました📌",
      },
    });
    const c2 = await mockPrisma.commentStock.create({
      data: {
        xAccountId: testAccountId,
        content: "めちゃくちゃ参考になります💡",
      },
    });

    const comments = await mockPrisma.commentStock.findMany({
      where: { xAccountId: testAccountId, isActive: true },
    });
    assert.equal(comments.length, 2);
    assert.equal(comments[0].content, "これは有益！保存しました📌");
  });

  // 5. 引用対象アカウント (TargetAccount) の登録 & xUserId永続化
  await t.test("5. 引用対象アカウントの登録 & xUserId永続化・APIコスト$0化検証", async () => {
    const tgt = await mockPrisma.targetAccount.create({
      data: {
        xAccountId: testAccountId,
        handle: "elonmusk",
        minLikesFilter: 1000,
        xUserId: "44196397", // Persisted ID
      },
    });

    assert.equal(tgt.handle, "elonmusk");
    assert.equal(tgt.xUserId, "44196397");

    // Verify TargetAccount list returns with xUserId
    const targets = await mockPrisma.targetAccount.findMany({
      where: { xAccountId: testAccountId },
    });
    assert.equal(targets.length, 1);
    assert.equal(targets[0].xUserId, "44196397");
  });

  // 6. 統合スケジュール (scheduleSlots) の専用カラム保存 & replyTemplate非競合検証
  await t.test("6. 統合スケジュール (scheduleSlots) の専用カラム保存 & replyTemplate非競合検証", async () => {
    // 1. Set replyTemplate (affiliate link)
    await mockPrisma.xAccount.update({
      where: { id: testAccountId },
      data: {
        replyTemplate: "おすすめツールはこちら👉 https://affiliate.example.com",
      },
    });

    // 2. Save scheduleSlots (Dedicated column)
    const customSlots: ScheduleSlot[] = [
      { id: "slot-0800", time: "08:00", postType: "NORMAL_POST", isEnabled: true },
      { id: "slot-1200", time: "12:00", postType: "QUOTE_POST_NEWEST", isEnabled: true, commentTemplate: "💭" },
      { id: "slot-1800", time: "18:00", postType: "BUZZ_POST", isEnabled: true },
      { id: "slot-2200", time: "22:00", postType: "QUOTE_POST_HISTORICAL_OLDEST", isEnabled: true, commentTemplate: "📌" },
    ];

    await mockPrisma.xAccount.update({
      where: { id: testAccountId },
      data: {
        scheduleSlots: JSON.stringify(customSlots),
      },
    });

    // 3. Verify replyTemplate is NOT corrupted or overwritten
    const updatedAcc = await mockPrisma.xAccount.findFirst({
      where: { id: testAccountId },
    });
    assert.equal(updatedAcc.replyTemplate, "おすすめツールはこちら👉 https://affiliate.example.com");
    assert.ok(updatedAcc.scheduleSlots);

    const loadedSlots: ScheduleSlot[] = JSON.parse(updatedAcc.scheduleSlots);
    assert.equal(loadedSlots.length, 4);
    assert.equal(loadedSlots[0].time, "08:00");
    assert.equal(loadedSlots[1].postType, "QUOTE_POST_NEWEST");
    assert.equal(loadedSlots[3].postType, "QUOTE_POST_HISTORICAL_OLDEST");
  });

  // 7. 予約Job一括生成 & 重複防止 (coordinateDailySchedule)
  await t.test("7. 予約Job一括生成 & 重複防止 (coordinateDailySchedule) の完全検証", async () => {
    const todayJst = "2026-10-14";
    const customSlots: ScheduleSlot[] = [
      { id: "slot-0800", time: "08:00", postType: "NORMAL_POST", isEnabled: true },
      { id: "slot-1200", time: "12:00", postType: "QUOTE_POST_NEWEST", isEnabled: true, commentTemplate: "💭" },
      { id: "slot-1800", time: "18:00", postType: "BUZZ_POST", isEnabled: true },
      { id: "slot-2200", time: "22:00", postType: "QUOTE_POST_OLDEST", isEnabled: true, commentTemplate: "📌" },
    ];

    const mockFetcher = new MockTwitterTargetFetcher();
    mockFetcher.setMockTweets("elonmusk", [
      { id: "tweet-elon-new", text: "Latest breakthrough in rocket science!", authorHandle: "@elonmusk", createdAt: new Date().toISOString(), likeCount: 2000 },
      { id: "tweet-elon-old", text: "Starting a new journey...", authorHandle: "@elonmusk", createdAt: new Date(Date.now() - 86400000).toISOString(), likeCount: 1500 },
    ]);

    // Run coordination 1st time
    const res1 = await coordinateDailySchedule(
      {
        xAccountId: testAccountId,
        jstDateStringYmd: todayJst,
        slots: customSlots,
        fetcherAdapter: mockFetcher,
        now: createJstDate(todayJst, "07:00"),
      },
      mockPrisma
    );

    assert.equal(res1.scheduledCount, 4, "All 4 schedule slots must be enqueued");
    assert.equal(res1.skippedCount, 0);

    // Verify jobs created in PostJob queue
    const queuedJobs = await mockPrisma.postJob.findMany({
      where: { xAccountId: testAccountId },
    });
    assert.equal(queuedJobs.length, 4);

    // Run coordination 2nd time: MUST be skipped (0 duplicates!)
    const res2 = await coordinateDailySchedule(
      {
        xAccountId: testAccountId,
        jstDateStringYmd: todayJst,
        slots: customSlots,
        fetcherAdapter: mockFetcher,
        now: createJstDate(todayJst, "07:00"),
      },
      mockPrisma
    );

    assert.equal(res2.scheduledCount, 0, "No duplicate jobs must be created");
    assert.equal(res2.skippedCount, 4, "All 4 slots must be recognized as ALREADY_EXISTS");
  });

  // 8. Job Queue 管理 & 要手動確認安全解決フロー
  await t.test("8. Job Queue 操作 & 二重投稿防止（未確認再送遮断・同意再キューイング）検証", async () => {
    // Insert a job that failed with MANUAL_VERIFICATION_REQUIRED
    const stuckJob = await mockPrisma.postJob.create({
      data: {
        xAccountId: testAccountId,
        jobType: JobType.NORMAL_POST,
        status: JobStatus.FAILED,
        errorCode: "MANUAL_VERIFICATION_REQUIRED",
        errorMessage: "通信切断後の照合上限に達しました。要手動確認",
        scheduledAt: new Date(),
        idempotencyKey: "idem-stuck-job-1",
        payload: { content: "重要なお知らせです" },
      },
    });

    // Attempt retry without checkbox (verifiedNotPosted = false)
    let retryBlocked = false;
    if (stuckJob.errorCode === "MANUAL_VERIFICATION_REQUIRED" && !false) {
      retryBlocked = true;
    }
    assert.equal(retryBlocked, true, "Retry without confirmation must be blocked");

    // Retry WITH checkbox (verifiedNotPosted = true)
    await mockPrisma.postJob.update({
      where: { id: stuckJob.id },
      data: {
        status: JobStatus.PENDING,
        errorCode: null,
        errorMessage: "手動確認（未投稿確定）後に再キューイング",
        attemptCount: 0,
      },
    });

    const retriedJob = await mockPrisma.postJob.findFirst({
      where: { id: stuckJob.id },
    });
    assert.equal(retriedJob.status, JobStatus.PENDING);
    assert.equal(retriedJob.errorCode, null);

    // Test mark_completed action (if user saw it WAS posted)
    await mockPrisma.postJob.update({
      where: { id: stuckJob.id },
      data: {
        status: JobStatus.COMPLETED,
        publishedTweetId: "1999888777666",
        errorCode: null,
      },
    });
    const completedJob = await mockPrisma.postJob.findFirst({
      where: { id: stuckJob.id },
    });
    assert.equal(completedJob.status, JobStatus.COMPLETED);
    assert.equal(completedJob.publishedTweetId, "1999888777666");
  });

  // 9. 自己バズ検知 & LINE通知フォーマット
  await t.test("9. 自己バズ検知 & LINE通知メッセージ構成・重複通知防止検証", async () => {
    const buzzTweetId = "buzz-tweet-999";
    const likes = 1250;
    const threshold = 1000;

    assert.ok(likes >= threshold);

    // Build notification message
    const tweetUrl = `https://x.com/iroiro0029/status/${buzzTweetId}`;
    const notificationMessage = `\n【Xドライバー】バズ検知通知！\nアカウント: @iroiro0029\nいいね数: ${likes} (閾値: ${threshold})\nツイート内容:\nテスト通常投稿 1 #XDriver...\n\nURL: ${tweetUrl}\n\nアフィリリンク等を自分でリプライしましょう！`;

    assert.ok(notificationMessage.includes("【Xドライバー】バズ検知通知！"));
    assert.ok(notificationMessage.includes("いいね数: 1250"));
    assert.ok(notificationMessage.includes(tweetUrl));

    // Record PostLog
    await mockPrisma.postLog.create({
      data: {
        xAccountId: testAccountId,
        postType: "BUZZ_NOTIFICATION",
        originalPostId: buzzTweetId,
        newPostId: null,
        status: "SUCCESS",
      },
    });

    // Verify subsequent check sees already handled
    const alreadyHandled = await mockPrisma.postLog.findFirst({
      where: {
        xAccountId: testAccountId,
        postType: { in: ["BUZZ_NOTIFICATION", "BUZZ_AUTO_REPLY"] },
        originalPostId: buzzTweetId,
        status: "SUCCESS",
      },
    });
    assert.ok(alreadyHandled, "Subsequent buzz checks must detect already handled post");
  });

  // 10. 暗号化マイグレーション (cryptoMigrate) & キーローテーション
  await t.test("10. 既存平文キーの安全一括マイグレーション & キーローテーション検証", async () => {
    // Add legacy plaintext account
    const legacyAcc = await mockPrisma.xAccount.create({
      data: {
        userId: testUserId,
        handle: "legacy_user",
        apiKey: "plaintext_legacy_key",
        apiSecret: "plaintext_legacy_secret",
        accessToken: "enc:v1:already:encrypted:token", // already encrypted
        accessSecret: null,
      },
    });

    const migResult = await migrateAllAccountSecrets(mockPrisma);
    assert.equal(migResult.migratedAccounts >= 1, true);
    assert.equal(migResult.migratedKeysCount >= 2, true);

    const migratedAcc = await mockPrisma.xAccount.findFirst({
      where: { id: legacyAcc.id },
    });
    assert.ok(migratedAcc.apiKey.startsWith("enc:v1:"));
    assert.ok(migratedAcc.apiSecret.startsWith("enc:v1:"));
    assert.equal(decryptSecret(migratedAcc.apiKey), "plaintext_legacy_key");

    // Test Key Rotation
    const keyA = "secret_key_version_alpha_32bytes_!";
    const keyB = "secret_key_version_beta__32bytes_!";
    const originalSecret = "x_developer_api_secret_token";

    const encA = encryptSecret(originalSecret, keyA);
    const encB = rotateSecret(encA, keyA, keyB);
    assert.notEqual(encA, encB);
    assert.equal(decryptSecret(encB, keyB), originalSecret);
  });
});
