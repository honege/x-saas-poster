import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert";
import { runJobWorkerCycle, TwitterPosterAdapter } from "../src/lib/queue/workerService";
import { coordinateDailySchedule } from "../src/lib/queue/scheduleCoordinator";
import { encryptSecret } from "../src/lib/crypto";
import { JobStatus, JobType } from "../src/lib/queue/types";

function createMockPrisma() {
  const users: any[] = [];
  const accounts: any[] = [];
  const stocks: any[] = [];
  const jobs: any[] = [];
  const logs: any[] = [];

  const mockPrisma: any = {
    user: {
      create: async ({ data }: any) => {
        const u = { ...data, id: data.id || `usr_${Date.now()}` };
        users.push(u);
        return u;
      },
      findUnique: async ({ where }: any) => users.find((u) => u.id === where.id) || null,
    },
    xAccount: {
      create: async ({ data }: any) => {
        const a = {
          ...data,
          id: data.id || `acc_${Date.now()}_${Math.random()}`,
          apiKey: data.apiKey || data.apiKeyEncrypted,
          apiSecret: data.apiSecret || data.apiSecretEncrypted,
          accessToken: data.accessToken || data.accessTokenEncrypted,
          accessSecret: data.accessSecret || data.accessSecretEncrypted,
          isActive: data.isActive ?? true,
          normalPostEnabled: data.normalPostEnabled ?? true,
          dailyApiLimit: data.dailyApiLimit ?? 45,
          dailyPostCount: data.dailyPostCount ?? 0,
          normalPostOrder: data.normalPostOrder ?? "SEQUENTIAL",
          normalPostFluctuation: data.normalPostFluctuation ?? 15,
          createdAt: new Date(),
        };
        accounts.push(a);
        return a;
      },
      findUnique: async ({ where }: any) => accounts.find((a) => a.id === where.id) || null,
      findFirst: async ({ where }: any) =>
        accounts.find((a) => {
          if (where.id && a.id !== where.id) return false;
          if (where.userId && a.userId !== where.userId) return false;
          if (where.isActive !== undefined && a.isActive !== where.isActive) return false;
          if (where.normalPostEnabled !== undefined && a.normalPostEnabled !== where.normalPostEnabled) return false;
          return true;
        }) || null,
      findMany: async ({ where }: any = {}) =>
        accounts.filter((a) => {
          if (where.isActive !== undefined && a.isActive !== where.isActive) return false;
          if (where.normalPostEnabled !== undefined && a.normalPostEnabled !== where.normalPostEnabled) return false;
          return true;
        }),
      update: async ({ where, data }: any) => {
        const a = accounts.find((acc) => acc.id === where.id);
        if (a) Object.assign(a, data);
        return a;
      },
    },
    normalPostStock: {
      create: async ({ data }: any) => {
        const s = {
          ...data,
          id: data.id || `stk_${Date.now()}_${Math.random()}`,
          isPosted: data.isPosted ?? false,
          createdAt: new Date(),
        };
        stocks.push(s);
        return s;
      },
      findUnique: async ({ where }: any) => stocks.find((s) => s.id === where.id) || null,
      findFirst: async ({ where }: any) => stocks.find((s) => s.id === where.id) || null,
      findMany: async ({ where, orderBy }: any = {}) => {
        let res = stocks.filter((s) => {
          if (where.xAccountId && s.xAccountId !== where.xAccountId) return false;
          if (where.isPosted !== undefined && s.isPosted !== where.isPosted) return false;
          return true;
        });
        if (orderBy?.createdAt === "asc") {
          res.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
        }
        return res;
      },
      update: async ({ where, data }: any) => {
        const s = stocks.find((stk) => stk.id === where.id);
        if (s) Object.assign(s, data);
        return s;
      },
      count: async ({ where }: any = {}) => {
        return stocks.filter((s) => {
          if (where.xAccountId && s.xAccountId !== where.xAccountId) return false;
          if (where.isPosted !== undefined && s.isPosted !== where.isPosted) return false;
          return true;
        }).length;
      },
    },
    postJob: {
      create: async ({ data }: any) => {
        const j = {
          ...data,
          id: data.id || `job_${Date.now()}_${Math.random()}`,
          status: data.status || JobStatus.PENDING,
          attemptCount: data.attemptCount || 0,
          maxAttempts: data.maxAttempts || 3,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        jobs.push(j);
        return j;
      },
      findUnique: async ({ where }: any) => jobs.find((j) => j.id === where.id) || null,
      findFirst: async ({ where }: any) => {
        return (
          jobs.find((j) => {
            if (where.xAccountId && j.xAccountId !== where.xAccountId) return false;
            if (where.idempotencyKey && j.idempotencyKey !== where.idempotencyKey) return false;
            if (where.status?.in && !where.status.in.includes(j.status)) return false;
            return true;
          }) || null
        );
      },
      findMany: async ({ where, orderBy, take }: any = {}) => {
        let res = jobs.filter((j) => {
          if (where?.xAccountId && j.xAccountId !== where.xAccountId) return false;
          if (where?.status?.in && !where.status.in.includes(j.status)) return false;
          if (where?.status && typeof where.status === "string" && j.status !== where.status) return false;
          return true;
        });
        if (orderBy?.scheduledAt === "asc") {
          res.sort((a, b) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime());
        }
        if (take && typeof take === "number") {
          res = res.slice(0, take);
        }
        return res;
      },
      update: async ({ where, data }: any) => {
        const j = jobs.find((job) => job.id === where.id);
        if (j) Object.assign(j, data, { updatedAt: new Date() });
        return j;
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const j of jobs) {
          if (where.id && j.id !== where.id) continue;
          if (where.status && j.status !== where.status) continue;
          const toAssign = { ...data };
          if (toAssign.attemptCount && typeof toAssign.attemptCount === "object" && toAssign.attemptCount.increment) {
            toAssign.attemptCount = (j.attemptCount || 0) + toAssign.attemptCount.increment;
          }
          Object.assign(j, toAssign, { updatedAt: new Date() });
          count++;
        }
        return { count };
      },
    },
    postLog: {
      create: async ({ data }: any) => {
        const l = { ...data, id: `log_${Date.now()}_${Math.random()}`, createdAt: new Date() };
        logs.push(l);
        return l;
      },
      findMany: async ({ where }: any = {}) =>
        logs.filter((l) => !where.xAccountId || l.xAccountId === where.xAccountId),
      count: async ({ where }: any = {}) => {
        return logs.filter((l) => {
          if (where?.xAccountId && l.xAccountId !== where.xAccountId) return false;
          if (where?.createdAt?.gte) {
            const gte = new Date(where.createdAt.gte).getTime();
            if (new Date(l.createdAt).getTime() < gte) return false;
          }
          return true;
        }).length;
      },
    },
    $queryRaw: async () => {
      throw new Error("MOCK_FALLBACK_TO_TRANSACTION");
    },
    $transaction: async (cb: any) => (typeof cb === "function" ? cb(mockPrisma) : Promise.all(cb)),
    _dump: () => ({ users, accounts, stocks, jobs, logs }),
  };

  return mockPrisma;
}

describe("Phase 8-9: Mobile Auto-Post Flow & Two-Tier Control Safety", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    delete process.env.X_API_DISPATCH_ENABLED;
    delete process.env.X_API_TEST_POST_ENABLED;
    delete process.env.X_SCOPED_STOCK_DISPATCH_ENABLED;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  test("1. スマホでアカウント別ON設定保存と予約Job自動生成", async () => {
    const prisma = createMockPrisma();
    const user = await prisma.user.create({ data: { email: "master@toolking.jp" } });

    // アカウント作成（初期状態: OFF）
    const account = await prisma.xAccount.create({
      data: {
        userId: user.id,
        handle: "@mobile_user",
        isActive: true,
        normalPostEnabled: false,
      },
    });

    // ストック登録
    const stock = await prisma.normalPostStock.create({
      data: {
        xAccountId: account.id,
        content: "スマホから登録したストック #1",
        isPosted: false,
      },
    });

    // スマホから「自動投稿ON」にして設定保存（PUT /api/accounts/[id] 相当）
    await prisma.xAccount.update({
      where: { id: account.id },
      data: { normalPostEnabled: true },
    });

    const updatedAccount = await prisma.xAccount.findUnique({ where: { id: account.id } });
    assert.equal(updatedAccount?.normalPostEnabled, true, "Account auto-post should be ON");

    // スケジュール同期を実行（POST /api/accounts/[id]/schedule 相当）
    const testDate = "2026-11-20";
    const testNow = new Date("2026-11-20T00:00:00Z");
    const coordResult = await coordinateDailySchedule(
      {
        xAccountId: account.id,
        jstDateStringYmd: testDate,
        slots: [{ id: "slot_12_00", time: "12:00", isEnabled: true, postType: "NORMAL_POST" }],
        now: testNow,
      },
      prisma
    );

    assert.equal(coordResult.scheduledCount, 1, "Should create 1 scheduled job");
    const dump = prisma._dump();
    const createdJob = dump.jobs.find((j: any) => j.xAccountId === account.id);
    assert.ok(createdJob, "Job must exist");
    assert.equal(createdJob.status, JobStatus.PENDING);
    assert.equal(createdJob.sourceStockId, stock.id);
  });

  test("2. スマホでアカウント別OFF時の送信完全遮断（予約済みJobも安全スキップ）", async () => {
    process.env.X_API_DISPATCH_ENABLED = "true"; // 全体ゲートはON
    const prisma = createMockPrisma();

    const user = await prisma.user.create({ data: { email: "master@toolking.jp" } });
    const account = await prisma.xAccount.create({
      data: {
        userId: user.id,
        handle: "@turned_off_account",
        apiKeyEncrypted: encryptSecret("dummy_key"),
        apiSecretEncrypted: encryptSecret("dummy_secret"),
        accessTokenEncrypted: encryptSecret("dummy_token"),
        accessSecretEncrypted: encryptSecret("dummy_access_secret"),
        isActive: true,
        normalPostEnabled: true, // 当初はONでJob生成
      },
    });

    const stock = await prisma.normalPostStock.create({
      data: {
        xAccountId: account.id,
        content: "送信保留テスト本文",
        isPosted: false,
      },
    });

    const now = new Date();
    await prisma.postJob.create({
      data: {
        xAccountId: account.id,
        jobType: JobType.NORMAL_POST,
        scheduledAt: new Date(now.getTime() - 1000), // 到達済み
        idempotencyKey: `idemp_${stock.id}`,
        payload: { stockId: stock.id, content: stock.content },
        sourceStockId: stock.id,
        status: JobStatus.PENDING,
      },
    });

    // ユーザーがスマホ管理画面から「○ 停止中 (OFF)」に切り替えて保存！
    await prisma.xAccount.update({
      where: { id: account.id },
      data: { normalPostEnabled: false },
    });

    let dispatchCount = 0;
    const mockPoster: TwitterPosterAdapter = {
      postTweet: async () => {
        dispatchCount++;
        return { success: true };
      },
    };

    // Worker実行サイクル
    const res = await runJobWorkerCycle(
      {
        now,
        posterAdapter: mockPoster,
        maxJobsToProcess: 5,
      },
      prisma
    );

    assert.equal(dispatchCount, 0, "No external X API dispatch should occur when account is OFF");
    assert.equal(res.jobs[0].errorCode, "ACCOUNT_AUTO_POST_DISABLED");

    const preservedStock = await prisma.normalPostStock.findUnique({ where: { id: stock.id } });
    assert.equal(preservedStock?.isPosted, false, "Stock must remain unposted");
  });

  test("3. システム全体停止（全体ゲートOFF）時の送信完全遮断（Safety Halt）", async () => {
    // 全体ゲートOFF（未設定 / false）
    delete process.env.X_API_DISPATCH_ENABLED;
    const prisma = createMockPrisma();

    const user = await prisma.user.create({ data: { email: "master@toolking.jp" } });
    const account = await prisma.xAccount.create({
      data: {
        userId: user.id,
        handle: "@active_account",
        isActive: true,
        normalPostEnabled: true, // 個別アカウントはON
      },
    });

    const now = new Date();
    await prisma.postJob.create({
      data: {
        xAccountId: account.id,
        jobType: JobType.NORMAL_POST,
        scheduledAt: new Date(now.getTime() - 1000),
        status: JobStatus.PENDING,
      },
    });

    // Worker実行（本番経路）
    const res = await runJobWorkerCycle({ now }, prisma);

    assert.equal(res.processedCount, 0, "Safety Halt must immediately abort without claiming any jobs");
    const dump = prisma._dump();
    assert.equal(dump.jobs[0].status, JobStatus.PENDING, "Job remains pending without modification");
  });

  test("4. 複数アカウント同時運用の完全分離（アカウント切替運用）", async () => {
    process.env.X_API_DISPATCH_ENABLED = "true";
    const prisma = createMockPrisma();

    const user = await prisma.user.create({ data: { email: "master@toolking.jp" } });
    const accA = await prisma.xAccount.create({
      data: {
        id: "acc_user_a",
        userId: user.id,
        handle: "@user_a",
        apiKeyEncrypted: encryptSecret("key_a"),
        apiSecretEncrypted: encryptSecret("sec_a"),
        accessTokenEncrypted: encryptSecret("tok_a"),
        accessSecretEncrypted: encryptSecret("acs_a"),
        isActive: true,
        normalPostEnabled: true,
      },
    });
    const accB = await prisma.xAccount.create({
      data: {
        id: "acc_user_b",
        userId: user.id,
        handle: "@user_b",
        apiKeyEncrypted: encryptSecret("key_b"),
        apiSecretEncrypted: encryptSecret("sec_b"),
        accessTokenEncrypted: encryptSecret("tok_b"),
        accessSecretEncrypted: encryptSecret("acs_b"),
        isActive: true,
        normalPostEnabled: false, // Bは停止中
      },
    });

    const stockA = await prisma.normalPostStock.create({
      data: { id: "stk_a", xAccountId: accA.id, content: "Account A Content", isPosted: false },
    });
    const stockB = await prisma.normalPostStock.create({
      data: { id: "stk_b", xAccountId: accB.id, content: "Account B Content", isPosted: false },
    });

    const now = new Date();
    await prisma.postJob.create({
      data: {
        xAccountId: accA.id,
        jobType: JobType.NORMAL_POST,
        scheduledAt: new Date(now.getTime() - 2000),
        idempotencyKey: "idemp_a",
        payload: { stockId: stockA.id, content: stockA.content },
        sourceStockId: stockA.id,
        status: JobStatus.PENDING,
      },
    });
    await prisma.postJob.create({
      data: {
        xAccountId: accB.id,
        jobType: JobType.NORMAL_POST,
        scheduledAt: new Date(now.getTime() - 1000),
        idempotencyKey: "idemp_b",
        payload: { stockId: stockB.id, content: stockB.content },
        sourceStockId: stockB.id,
        status: JobStatus.PENDING,
      },
    });

    const dispatchedAccountPayloads: string[] = [];
    const mockPoster: TwitterPosterAdapter = {
      postTweet: async ({ text }) => {
        dispatchedAccountPayloads.push(text);
        return { success: true, tweetId: `tw_${Date.now()}` };
      },
    };

    const res = await runJobWorkerCycle(
      {
        now,
        posterAdapter: mockPoster,
        maxJobsToProcess: 5,
      },
      prisma
    );

    // Account A のみ投稿成功、Account B はスキップ
    assert.equal(dispatchedAccountPayloads.length, 1);
    assert.equal(dispatchedAccountPayloads[0], "Account A Content");

    const updatedA = await prisma.normalPostStock.findUnique({ where: { id: stockA.id } });
    const updatedB = await prisma.normalPostStock.findUnique({ where: { id: stockB.id } });
    assert.equal(updatedA?.isPosted, true, "Account A stock should be consumed");
    assert.equal(updatedB?.isPosted, false, "Account B stock must NOT be consumed");
  });

  test("5. 既存Jobの誤送信防止（60分超過Jobの自動スキップ）", async () => {
    process.env.X_API_DISPATCH_ENABLED = "true";
    const prisma = createMockPrisma();

    const user = await prisma.user.create({ data: { email: "master@toolking.jp" } });
    const account = await prisma.xAccount.create({
      data: {
        userId: user.id,
        handle: "@old_jobs_account",
        apiKeyEncrypted: encryptSecret("dummy_key"),
        apiSecretEncrypted: encryptSecret("dummy_secret"),
        accessTokenEncrypted: encryptSecret("dummy_token"),
        accessSecretEncrypted: encryptSecret("dummy_access_secret"),
        isActive: true,
        normalPostEnabled: true,
      },
    });

    const stock = await prisma.normalPostStock.create({
      data: { xAccountId: account.id, content: "古いストック本文", isPosted: false },
    });

    const now = new Date();
    // 2時間前の古いJob（滞留Job）
    const twoHoursAgo = new Date(now.getTime() - 120 * 60 * 1000);

    await prisma.postJob.create({
      data: {
        xAccountId: account.id,
        jobType: JobType.NORMAL_POST,
        scheduledAt: twoHoursAgo,
        idempotencyKey: "idemp_two_hours_old",
        payload: { stockId: stock.id, content: stock.content },
        sourceStockId: stock.id,
        status: JobStatus.PENDING,
      },
    });

    let dispatchCount = 0;
    const mockPoster: TwitterPosterAdapter = {
      postTweet: async () => {
        dispatchCount++;
        return { success: true };
      },
    };

    const res = await runJobWorkerCycle(
      {
        now,
        posterAdapter: mockPoster,
        maxJobsToProcess: 5,
        maxStaleJobWindowMs: 60 * 60 * 1000,
      },
      prisma
    );

    assert.equal(dispatchCount, 0, "Stale job must NOT trigger external dispatch");
    assert.equal(res.jobs[0].errorCode, "EXPIRED_STALE_JOB");
    const preservedStock = await prisma.normalPostStock.findUnique({ where: { id: stock.id } });
    assert.equal(preservedStock?.isPosted, false, "Stock must remain unposted");
  });

  test("6. 自動引用の送信完全禁止（Enterprise専用仕様保留）", async () => {
    process.env.X_API_DISPATCH_ENABLED = "true";
    const prisma = createMockPrisma();

    const user = await prisma.user.create({ data: { email: "master@toolking.jp" } });
    const account = await prisma.xAccount.create({
      data: {
        userId: user.id,
        handle: "@quote_account",
        apiKeyEncrypted: encryptSecret("dummy_key"),
        apiSecretEncrypted: encryptSecret("dummy_secret"),
        accessTokenEncrypted: encryptSecret("dummy_token"),
        accessSecretEncrypted: encryptSecret("dummy_access_secret"),
        isActive: true,
        normalPostEnabled: true,
      },
    });

    const now = new Date();
    await prisma.postJob.create({
      data: {
        xAccountId: account.id,
        jobType: JobType.QUOTE_POST,
        scheduledAt: new Date(now.getTime() - 1000),
        idempotencyKey: "idemp_quote_suspended",
        payload: { targetTweetId: "99999", quoteContent: "引用コメント" },
        status: JobStatus.PENDING,
      },
    });

    let dispatchCount = 0;
    const mockPoster: TwitterPosterAdapter = {
      postTweet: async () => {
        dispatchCount++;
        return { success: true };
      },
    };

    const res = await runJobWorkerCycle(
      {
        now,
        posterAdapter: mockPoster,
        maxJobsToProcess: 5,
      },
      prisma
    );

    assert.equal(dispatchCount, 0, "QUOTE_POST must NOT dispatch");
    assert.equal(res.jobs[0].errorCode, "QUOTE_POST_SUSPENDED");
  });

  test("7. API上限到達時の自動停止（dailyApiLimit Guard）", async () => {
    process.env.X_API_DISPATCH_ENABLED = "true";
    const prisma = createMockPrisma();

    const user = await prisma.user.create({ data: { email: "master@toolking.jp" } });
    const account = await prisma.xAccount.create({
      data: {
        userId: user.id,
        handle: "@limit_account",
        apiKeyEncrypted: encryptSecret("dummy_key"),
        apiSecretEncrypted: encryptSecret("dummy_secret"),
        accessTokenEncrypted: encryptSecret("dummy_token"),
        accessSecretEncrypted: encryptSecret("dummy_access_secret"),
        isActive: true,
        normalPostEnabled: true,
        dailyApiLimit: 2,
        dailyPostCount: 2, // 既に2回投稿済み
      },
    });

    const stock = await prisma.normalPostStock.create({
      data: { xAccountId: account.id, content: "上限テストストック", isPosted: false },
    });

    const now = new Date();
    await prisma.postJob.create({
      data: {
        xAccountId: account.id,
        jobType: JobType.NORMAL_POST,
        scheduledAt: new Date(now.getTime() - 1000),
        idempotencyKey: "idemp_limit_test",
        payload: { stockId: stock.id, content: stock.content },
        sourceStockId: stock.id,
        status: JobStatus.PENDING,
      },
    });

    let dispatchCount = 0;
    const mockPoster: TwitterPosterAdapter = {
      postTweet: async () => {
        dispatchCount++;
        return { success: true };
      },
    };

    const res = await runJobWorkerCycle(
      {
        now,
        posterAdapter: mockPoster,
        maxJobsToProcess: 5,
      },
      prisma
    );

    assert.equal(dispatchCount, 0, "No dispatch allowed after dailyLimit reached");
    assert.equal(res.jobs[0].errorCode, "DAILY_LIMIT_EXCEEDED");
  });

  test("8. 二重投稿・多重実行防止（Idempotency Guard）", async () => {
    const prisma = createMockPrisma();
    const user = await prisma.user.create({ data: { email: "master@toolking.jp" } });
    const account = await prisma.xAccount.create({
      data: {
        userId: user.id,
        handle: "@idemp_account",
        isActive: true,
        normalPostEnabled: true,
      },
    });

    await prisma.normalPostStock.create({
      data: {
        xAccountId: account.id,
        content: "重複防止テストストック",
        isPosted: false,
      },
    });

    const testDate = "2026-11-20";
    const testNow = new Date("2026-11-20T00:00:00Z");

    // 1回目のスケジュール生成
    const res1 = await coordinateDailySchedule(
      {
        xAccountId: account.id,
        jstDateStringYmd: testDate,
        slots: [{ id: "slot_15_00", time: "15:00", isEnabled: true, postType: "NORMAL_POST" }],
        now: testNow,
      },
      prisma
    );
    assert.equal(res1.scheduledCount, 1);

    // 2回目のスケジュール生成（同日・同時刻スロット）
    const res2 = await coordinateDailySchedule(
      {
        xAccountId: account.id,
        jstDateStringYmd: testDate,
        slots: [{ id: "slot_15_00", time: "15:00", isEnabled: true, postType: "NORMAL_POST" }],
        now: testNow,
      },
      prisma
    );
    // 重複Jobは生成されない（スキップされる）
    assert.equal(res2.scheduledCount, 0, "Duplicate slot must be skipped by idempotency key check");
    assert.equal(res2.skippedCount, 1);
  });
});
