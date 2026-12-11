import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert";
import { runJobWorkerCycle, TwitterPosterAdapter } from "../src/lib/queue/workerService";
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

describe("Phase 8-8: Operational Gates & Multi-Account Safety Tests", () => {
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

  test("Case 1: Global ON && Account ON -> Post succeeds, stock consumed, PostJob completed", async () => {
    process.env.X_API_DISPATCH_ENABLED = "true";
    const prisma = createMockPrisma();

    const user = await prisma.user.create({ data: { email: "master@toolking.jp" } });
    const account = await prisma.xAccount.create({
      data: {
        userId: user.id,
        handle: "@user_active",
        apiKeyEncrypted: encryptSecret("dummy_key"),
        apiSecretEncrypted: encryptSecret("dummy_secret"),
        accessTokenEncrypted: encryptSecret("dummy_token"),
        accessSecretEncrypted: encryptSecret("dummy_access_secret"),
        isActive: true,
        normalPostEnabled: true,
      },
    });

    const stock = await prisma.normalPostStock.create({
      data: {
        xAccountId: account.id,
        content: "テスト投稿本文 #1",
        isPosted: false,
      },
    });

    const now = new Date();
    await prisma.postJob.create({
      data: {
        xAccountId: account.id,
        jobType: JobType.NORMAL_POST,
        scheduledAt: new Date(now.getTime() - 1000), // due
        idempotencyKey: `idemp_${stock.id}`,
        payload: {
          stockId: stock.id,
          content: stock.content,
        },
        sourceStockId: stock.id,
        status: JobStatus.PENDING,
      },
    });

    let dispatchCount = 0;
    const mockPoster: TwitterPosterAdapter = {
      postTweet: async () => {
        dispatchCount++;
        return { success: true, tweetId: "tw_case1_success" };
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

    assert.equal(res.processedCount, 1);
    assert.equal(res.successCount, 1);
    assert.equal(dispatchCount, 1, "API dispatch should occur exactly once");

    const updatedStock = await prisma.normalPostStock.findUnique({ where: { id: stock.id } });
    assert.equal(updatedStock?.isPosted, true, "Stock must be marked as posted");

    const dump = prisma._dump();
    const completedJob = dump.jobs.find((j: any) => j.sourceStockId === stock.id);
    assert.equal(completedJob?.status, JobStatus.COMPLETED, "Job must be COMPLETED");
  });

  test("Case 2: Global ON && Account OFF -> 0 dispatch, ACCOUNT_AUTO_POST_DISABLED skipped, stock preserved", async () => {
    process.env.X_API_DISPATCH_ENABLED = "true";
    const prisma = createMockPrisma();

    const user = await prisma.user.create({ data: { email: "master@toolking.jp" } });
    const account = await prisma.xAccount.create({
      data: {
        userId: user.id,
        handle: "@user_turned_off",
        apiKeyEncrypted: encryptSecret("dummy_key"),
        apiSecretEncrypted: encryptSecret("dummy_secret"),
        accessTokenEncrypted: encryptSecret("dummy_token"),
        accessSecretEncrypted: encryptSecret("dummy_access_secret"),
        isActive: true,
        normalPostEnabled: false, // OFF on mobile dashboard
      },
    });

    const stock = await prisma.normalPostStock.create({
      data: {
        xAccountId: account.id,
        content: "保留中のストック",
        isPosted: false,
      },
    });

    const now = new Date();
    await prisma.postJob.create({
      data: {
        xAccountId: account.id,
        jobType: JobType.NORMAL_POST,
        scheduledAt: new Date(now.getTime() - 1000),
        idempotencyKey: `idemp_${stock.id}`,
        payload: {
          stockId: stock.id,
          content: stock.content,
        },
        sourceStockId: stock.id,
        status: JobStatus.PENDING,
      },
    });

    let dispatchCount = 0;
    const mockPoster: TwitterPosterAdapter = {
      postTweet: async () => {
        dispatchCount++;
        return { success: true, tweetId: "tw_should_not_be_called" };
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

    assert.equal(dispatchCount, 0, "No API dispatch allowed when account auto-post is OFF");
    assert.equal(res.skippedCount + res.failedCount, 1);
    assert.equal(res.jobs[0].errorCode, "ACCOUNT_AUTO_POST_DISABLED");

    const preservedStock = await prisma.normalPostStock.findUnique({ where: { id: stock.id } });
    assert.equal(preservedStock?.isPosted, false, "Stock must remain unposted");
  });

  test("Case 3: Global OFF && Account ON -> Safety Halt, 0 dispatch, zero jobs claimed", async () => {
    // Master Kill Switch: X_API_DISPATCH_ENABLED is false/unset
    delete process.env.X_API_DISPATCH_ENABLED;
    const prisma = createMockPrisma();

    const user = await prisma.user.create({ data: { email: "master@toolking.jp" } });
    const account = await prisma.xAccount.create({
      data: {
        userId: user.id,
        handle: "@user_ready",
        isActive: true,
        normalPostEnabled: true,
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

    // Run worker without posterAdapter (production path)
    const res = await runJobWorkerCycle({ now }, prisma);

    assert.equal(res.processedCount, 0, "Safety Halt must immediately abort without processing any jobs");
    const dump = prisma._dump();
    assert.equal(dump.jobs[0].status, JobStatus.PENDING, "Job must remain intact as PENDING");
  });

  test("Case 4: Multi-Account Isolation -> Account A & B jobs consume only their respective stocks", async () => {
    process.env.X_API_DISPATCH_ENABLED = "true";
    const prisma = createMockPrisma();

    const user = await prisma.user.create({ data: { email: "master@toolking.jp" } });
    const accA = await prisma.xAccount.create({
      data: {
        id: "acc_alpha",
        userId: user.id,
        handle: "@account_a",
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
        id: "acc_beta",
        userId: user.id,
        handle: "@account_b",
        apiKeyEncrypted: encryptSecret("key_b"),
        apiSecretEncrypted: encryptSecret("sec_b"),
        accessTokenEncrypted: encryptSecret("tok_b"),
        accessSecretEncrypted: encryptSecret("acs_b"),
        isActive: true,
        normalPostEnabled: true,
      },
    });

    const stockA1 = await prisma.normalPostStock.create({
      data: { id: "stk_a1", xAccountId: accA.id, content: "Account A Content 1", isPosted: false },
    });
    const stockA2 = await prisma.normalPostStock.create({
      data: { id: "stk_a2", xAccountId: accA.id, content: "Account A Content 2", isPosted: false },
    });
    const stockB1 = await prisma.normalPostStock.create({
      data: { id: "stk_b1", xAccountId: accB.id, content: "Account B Content 1", isPosted: false },
    });

    const now = new Date();
    await prisma.postJob.create({
      data: {
        xAccountId: accA.id,
        jobType: JobType.NORMAL_POST,
        scheduledAt: new Date(now.getTime() - 2000),
        idempotencyKey: "idemp_a1",
        payload: { stockId: stockA1.id, content: stockA1.content },
        sourceStockId: stockA1.id,
        status: JobStatus.PENDING,
      },
    });
    await prisma.postJob.create({
      data: {
        xAccountId: accB.id,
        jobType: JobType.NORMAL_POST,
        scheduledAt: new Date(now.getTime() - 1000),
        idempotencyKey: "idemp_b1",
        payload: { stockId: stockB1.id, content: stockB1.content },
        sourceStockId: stockB1.id,
        status: JobStatus.PENDING,
      },
    });

    const dispatchedTexts: string[] = [];
    const mockPoster: TwitterPosterAdapter = {
      postTweet: async ({ text }) => {
        dispatchedTexts.push(text);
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

    assert.equal(res.processedCount, 2);
    assert.equal(res.successCount, 2);
    assert.deepEqual(dispatchedTexts, ["Account A Content 1", "Account B Content 1"]);

    // Verify stock consumption
    const updatedA1 = await prisma.normalPostStock.findUnique({ where: { id: stockA1.id } });
    const updatedA2 = await prisma.normalPostStock.findUnique({ where: { id: stockA2.id } });
    const updatedB1 = await prisma.normalPostStock.findUnique({ where: { id: stockB1.id } });

    assert.equal(updatedA1?.isPosted, true, "Stock A1 should be posted");
    assert.equal(updatedA2?.isPosted, false, "Stock A2 should NOT be posted");
    assert.equal(updatedB1?.isPosted, true, "Stock B1 should be posted");
  });

  test("Case 5: Stale Jobs (>60m) Prevention -> 0 burst dispatch, EXPIRED_STALE_JOB auto-skipped", async () => {
    process.env.X_API_DISPATCH_ENABLED = "true";
    const prisma = createMockPrisma();

    const user = await prisma.user.create({ data: { email: "master@toolking.jp" } });
    const account = await prisma.xAccount.create({
      data: {
        userId: user.id,
        handle: "@user_stale",
        apiKeyEncrypted: encryptSecret("dummy_key"),
        apiSecretEncrypted: encryptSecret("dummy_secret"),
        accessTokenEncrypted: encryptSecret("dummy_token"),
        accessSecretEncrypted: encryptSecret("dummy_access_secret"),
        isActive: true,
        normalPostEnabled: true,
      },
    });

    const stock = await prisma.normalPostStock.create({
      data: { xAccountId: account.id, content: "古いストック", isPosted: false },
    });

    const now = new Date();
    // Job scheduled 70 minutes ago (exceeds default 60 min stale window)
    const seventyMinutesAgo = new Date(now.getTime() - 70 * 60 * 1000);

    await prisma.postJob.create({
      data: {
        xAccountId: account.id,
        jobType: JobType.NORMAL_POST,
        scheduledAt: seventyMinutesAgo,
        idempotencyKey: "idemp_stale_1",
        payload: { stockId: stock.id, content: stock.content },
        sourceStockId: stock.id,
        status: JobStatus.PENDING,
      },
    });

    let dispatchCount = 0;
    const mockPoster: TwitterPosterAdapter = {
      postTweet: async () => {
        dispatchCount++;
        return { success: true, tweetId: "tw_should_not_happen" };
      },
    };

    const res = await runJobWorkerCycle(
      {
        now,
        posterAdapter: mockPoster,
        maxJobsToProcess: 5,
        maxStaleJobWindowMs: 60 * 60 * 1000, // 60 minutes
      },
      prisma
    );

    assert.equal(dispatchCount, 0, "Stale job must NOT trigger any external X API dispatch");
    assert.equal(res.skippedCount + res.failedCount, 1);
    assert.equal(res.jobs[0].errorCode, "EXPIRED_STALE_JOB");

    const dump = prisma._dump();
    const staleJob = dump.jobs.find((j: any) => j.idempotencyKey === "idemp_stale_1");
    assert.equal(staleJob?.status, JobStatus.FAILED);
  });

  test("Case 6: FAILED / UNKNOWN Jobs -> No automatic retry, double billing prevented", async () => {
    process.env.X_API_DISPATCH_ENABLED = "true";
    const prisma = createMockPrisma();

    const user = await prisma.user.create({ data: { email: "master@toolking.jp" } });
    const account = await prisma.xAccount.create({
      data: {
        userId: user.id,
        handle: "@user_failed_retry",
        isActive: true,
        normalPostEnabled: true,
      },
    });

    const now = new Date();
    // Failed job from previous cycle
    await prisma.postJob.create({
      data: {
        xAccountId: account.id,
        jobType: JobType.NORMAL_POST,
        scheduledAt: new Date(now.getTime() - 10000),
        status: JobStatus.FAILED,
        attemptCount: 3,
        maxAttempts: 3,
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

    assert.equal(dispatchCount, 0, "No dispatch allowed for already FAILED job");
    assert.equal(res.processedCount, 0, "Worker must not pick up FAILED jobs");
  });

  test("Case 7: QUOTE_POST Jobs -> Even if Global ON, immediately skipped with QUOTE_POST_SUSPENDED (0 dispatch)", async () => {
    process.env.X_API_DISPATCH_ENABLED = "true";
    const prisma = createMockPrisma();

    const user = await prisma.user.create({ data: { email: "master@toolking.jp" } });
    const account = await prisma.xAccount.create({
      data: {
        userId: user.id,
        handle: "@user_quote",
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
        idempotencyKey: "idemp_quote_1",
        payload: {
          targetTweetId: "1234567890",
          quoteContent: "引用ポスト本文",
        },
        status: JobStatus.PENDING,
      },
    });

    let dispatchCount = 0;
    const mockPoster: TwitterPosterAdapter = {
      postTweet: async () => {
        dispatchCount++;
        return { success: true, tweetId: "tw_quote_dispatched" };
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

    assert.equal(dispatchCount, 0, "QUOTE_POST must NOT execute any external X API dispatch");
    assert.equal(res.skippedCount + res.failedCount, 1);
    assert.equal(res.jobs[0].errorCode, "QUOTE_POST_SUSPENDED");
  });

  test("Case 8: Daily Limit Exceeded -> 0 dispatch, DAILY_LIMIT_EXCEEDED skipped when limit reached", async () => {
    process.env.X_API_DISPATCH_ENABLED = "true";
    const prisma = createMockPrisma();

    const user = await prisma.user.create({ data: { email: "master@toolking.jp" } });
    const account = await prisma.xAccount.create({
      data: {
        userId: user.id,
        handle: "@user_limit",
        apiKeyEncrypted: encryptSecret("dummy_key"),
        apiSecretEncrypted: encryptSecret("dummy_secret"),
        accessTokenEncrypted: encryptSecret("dummy_token"),
        accessSecretEncrypted: encryptSecret("dummy_access_secret"),
        isActive: true,
        normalPostEnabled: true,
        dailyApiLimit: 1, // Safe limit
        dailyPostCount: 1, // Already reached 1 post today
      },
    });

    const stock = await prisma.normalPostStock.create({
      data: { xAccountId: account.id, content: "上限到達ストック", isPosted: false },
    });

    const now = new Date();
    await prisma.postJob.create({
      data: {
        xAccountId: account.id,
        jobType: JobType.NORMAL_POST,
        scheduledAt: new Date(now.getTime() - 1000),
        idempotencyKey: "idemp_limit_1",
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

    assert.equal(dispatchCount, 0, "No dispatch allowed after daily limit is reached");
    assert.equal(res.skippedCount + res.failedCount, 1);
    assert.equal(res.jobs[0].errorCode, "DAILY_LIMIT_EXCEEDED");

    const preservedStock = await prisma.normalPostStock.findUnique({ where: { id: stock.id } });
    assert.equal(preservedStock?.isPosted, false, "Stock must remain unposted");
  });
});
