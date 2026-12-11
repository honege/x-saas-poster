import { test, describe, beforeEach } from "node:test";
import assert from "node:assert";
import { coordinateAllActiveAccounts, coordinateDailySchedule } from "../src/lib/queue/scheduleCoordinator";
import { runJobWorkerCycle } from "../src/lib/queue/workerService";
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
          id: data.id || `acc_${Date.now()}`,
          isActive: data.isActive ?? true,
          normalPostEnabled: data.normalPostEnabled ?? true,
          dailyApiLimit: data.dailyApiLimit ?? 45,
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
            if (where.OR) {
              const matchesOr = where.OR.some((cond: any) => {
                if (cond.idempotencyKey && j.idempotencyKey === cond.idempotencyKey) return true;
                if (cond.scheduledAt) {
                  const jTime = new Date(j.scheduledAt).getTime();
                  const gte = cond.scheduledAt.gte ? new Date(cond.scheduledAt.gte).getTime() : -Infinity;
                  const lte = cond.scheduledAt.lte ? new Date(cond.scheduledAt.lte).getTime() : Infinity;
                  if (jTime >= gte && jTime <= lte) return true;
                }
                return false;
              });
              if (!matchesOr) return false;
            }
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
          Object.assign(j, data, { updatedAt: new Date() });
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
    },
    $queryRaw: async () => {
      throw new Error("MOCK_FALLBACK_TO_TRANSACTION");
    },
    $transaction: async (cb: any) => (typeof cb === "function" ? cb(mockPrisma) : Promise.all(cb)),
    _dump: () => ({ users, accounts, stocks, jobs, logs }),
  };

  return mockPrisma;
}

describe("【X-Driver／Phase 8-5】自動投稿スケジュール競合解消・複数アカウント運用 総合検証", () => {
  let prisma: any;
  let masterUser: any;
  let accountA: any;
  let accountB: any;

  beforeEach(async () => {
    prisma = createMockPrisma();

    masterUser = await prisma.user.create({
      data: {
        id: "usr_master_001",
        name: "Master Operator",
        email: "cjp490114@gmail.com",
      },
    });

    // Account A: 4 slots per day (08:00, 12:00, 18:00, 22:00 JST), fluctuation 10m
    // Also has legacy postIntervalMin/Max set in DB
    accountA = await prisma.xAccount.create({
      data: {
        id: "acc_alpha_01",
        userId: masterUser.id,
        handle: "account_a",
        apiKey: encryptSecret("key_a"),
        apiSecret: encryptSecret("sec_a"),
        accessToken: encryptSecret("tok_a"),
        accessSecret: encryptSecret("asec_a"),
        isActive: true,
        normalPostEnabled: true,
        normalPostOrder: "SEQUENTIAL",
        normalPostFluctuation: 10,
        postIntervalMin: 60,
        postIntervalMax: 120,
        scheduleSlots: JSON.stringify([
          { id: "slot_08_00", time: "08:00", postType: "NORMAL_POST", isEnabled: true },
          { id: "slot_12_00", time: "12:00", postType: "NORMAL_POST", isEnabled: true },
          { id: "slot_18_00", time: "18:00", postType: "NORMAL_POST", isEnabled: true },
          { id: "slot_22_00", time: "22:00", postType: "NORMAL_POST", isEnabled: true },
        ]),
      },
    });

    // Account B: 3 slots per day (09:00, 12:00, 21:00 JST) - Notice simultaneous 12:00 slot with A!
    accountB = await prisma.xAccount.create({
      data: {
        id: "acc_beta_02",
        userId: masterUser.id,
        handle: "account_b",
        apiKey: encryptSecret("key_b"),
        apiSecret: encryptSecret("sec_b"),
        accessToken: encryptSecret("tok_b"),
        accessSecret: encryptSecret("asec_b"),
        isActive: true,
        normalPostEnabled: true,
        normalPostOrder: "RANDOM",
        normalPostFluctuation: 5,
        postIntervalMin: 90,
        postIntervalMax: 180,
        scheduleSlots: JSON.stringify([
          { id: "slot_09_00", time: "09:00", postType: "NORMAL_POST", isEnabled: true },
          { id: "slot_12_00", time: "12:00", postType: "NORMAL_POST", isEnabled: true },
          { id: "slot_21_00", time: "21:00", postType: "NORMAL_POST", isEnabled: true },
        ]),
      },
    });

    // Separate stocks: 10 for Account A, 10 for Account B
    for (let i = 1; i <= 10; i++) {
      await prisma.normalPostStock.create({
        data: { xAccountId: accountA.id, content: `Account A Tweet #${i}`, isPosted: false },
      });
      await prisma.normalPostStock.create({
        data: { xAccountId: accountB.id, content: `Account B Tweet #${i}`, isPosted: false },
      });
    }
  });

  // Test 1: 24時間グリッド方式が排他的に使用され、旧ランダム間隔による追加Jobは一切生成されない
  test("1. スケジュール競合排除: 24時間グリッドのみからJob生成、旧間隔からの二重生成ゼロ", async () => {
    // Cron runs at JST 03:00 (UTC 18:00) with daysAhead = 2
    const cronNow = new Date("2026-11-10T18:00:00Z"); // 2026-11-11 03:00 JST

    const coordResult = await coordinateAllActiveAccounts({ now: cronNow, daysAhead: 2 }, prisma);

    // Acc A has 4 slots/day * 2 days = 8 slots
    // Acc B has 3 slots/day * 2 days = 6 slots
    // Total scheduled = 14 slots exactly
    assert.strictEqual(coordResult.totalSlotsScheduled, 14);

    const allJobs = await prisma.postJob.findMany({});
    assert.strictEqual(allJobs.length, 14, "Must have exactly 14 jobs (no extraneous random jobs)");

    // Verify all jobs have slot-based idempotency keys
    for (const job of allJobs) {
      assert.ok(job.idempotencyKey.startsWith("slot:"), "All jobs must use slot-anchored idempotency key");
    }
  });

  // Test 2: 同時刻投稿 (12:00 JST) でのアカウント完全分離
  test("2. 同時刻投稿の完全分離: Account AとBが同じ12:00枠を持っても競合せず双方が独立生成", async () => {
    const cronNow = new Date("2026-11-10T18:00:00Z");
    await coordinateAllActiveAccounts({ now: cronNow, daysAhead: 1 }, prisma);

    const jobs = await prisma.postJob.findMany({});
    
    // Find 12:00 job for Acc A
    const jobA12 = jobs.find((j: any) => j.xAccountId === accountA.id && j.idempotencyKey.includes("slot_12_00"));
    assert.ok(jobA12, "Account A must have 12:00 job");
    const payloadA = typeof jobA12.payload === "string" ? JSON.parse(jobA12.payload) : jobA12.payload;
    assert.ok(payloadA.content.startsWith("Account A"), "Account A job must use Account A stock");

    // Find 12:00 job for Acc B
    const jobB12 = jobs.find((j: any) => j.xAccountId === accountB.id && j.idempotencyKey.includes("slot_12_00"));
    assert.ok(jobB12, "Account B must have 12:00 job");
    const payloadB = typeof jobB12.payload === "string" ? JSON.parse(jobB12.payload) : jobB12.payload;
    assert.ok(payloadB.content.startsWith("Account B"), "Account B job must use Account B stock");

    // Keys must differ
    assert.notStrictEqual(jobA12.idempotencyKey, jobB12.idempotencyKey);
  });

  // Test 3: Cron二重起動時の完全冪等性
  test("3. Cron二重起動: 2回連続実行しても2回目は全枠スキップされ重複Jobゼロ", async () => {
    const cronNow = new Date("2026-11-10T18:00:00Z");

    const run1 = await coordinateAllActiveAccounts({ now: cronNow, daysAhead: 2 }, prisma);
    assert.strictEqual(run1.totalSlotsScheduled, 14);

    const run2 = await coordinateAllActiveAccounts({ now: cronNow, daysAhead: 2 }, prisma);
    assert.strictEqual(run2.totalSlotsScheduled, 0, "Second run must schedule 0 jobs");
    assert.strictEqual(run2.totalSlotsSkipped, 14, "All 14 slots must be skipped as SKIPPED_ALREADY_EXISTS");

    const totalJobs = await prisma.postJob.findMany({});
    assert.strictEqual(totalJobs.length, 14, "Database job count must remain exactly 14");
  });

  // Test 4: アカウント単独停止時の安全除外
  test("4. アカウント単独停止: normalPostEnabled=falseのアカウントにはJobが生成されない", async () => {
    // Disable normal posting for Account B
    await prisma.xAccount.update({
      where: { id: accountB.id },
      data: { normalPostEnabled: false },
    });

    const cronNow = new Date("2026-11-10T18:00:00Z");
    const result = await coordinateAllActiveAccounts({ now: cronNow, daysAhead: 2 }, prisma);

    // Only Account A (8 slots) should be scheduled
    assert.strictEqual(result.totalAccounts, 1);
    assert.strictEqual(result.totalSlotsScheduled, 8);

    const bJobs = await prisma.postJob.findMany({ where: { xAccountId: accountB.id } });
    assert.strictEqual(bJobs.length, 0, "Account B must have 0 jobs");
  });

  // Test 5: ストック不足時の安全スキップ
  test("5. ストック不足時: NO_UNPOSTED_STOCK_AVAILABLE で安全スキップし例外を出さない", async () => {
    // Mark all Account B stocks as posted
    for (const s of (await prisma.normalPostStock.findMany({ where: { xAccountId: accountB.id } }))) {
      await prisma.normalPostStock.update({ where: { id: s.id }, data: { isPosted: true } });
    }

    const cronNow = new Date("2026-11-10T18:00:00Z");
    const result = await coordinateAllActiveAccounts({ now: cronNow, daysAhead: 1 }, prisma);

    // Acc A gets 4, Acc B gets 0 (all skipped due to no stock)
    assert.strictEqual(result.totalSlotsScheduled, 4);

    const bResults = result.accountResults.find((r: any) => r.xAccountId === accountB.id);
    assert.ok(bResults);
    assert.strictEqual(bResults.scheduledCount, 0);
  });

  // Test 6: Worker実行時のストック混線ゼロ・順次消費
  test("6. Worker実動時: アカウントAの投稿はAのストックを消費しBに波及しない", async () => {
    const cronNow = new Date("2026-11-10T18:00:00Z");
    await coordinateAllActiveAccounts({ now: cronNow, daysAhead: 1 }, prisma);

    const mockPosterAdapter = {
      postTweet: async (credentials: any, params: any) => {
        return { success: true, tweetId: `tw_${Date.now()}` };
      },
    };

    // Simulate worker executing for job 1 (Account A 08:00)
    const jobs = await prisma.postJob.findMany({ where: { xAccountId: accountA.id } });
    const targetJob = jobs[0];

    // Trigger mock worker cycle
    const workerRes = await runJobWorkerCycle(
      {
        now: new Date(new Date(targetJob.scheduledAt).getTime() + 1000), // right on time
        maxJobsToProcess: 1,
        posterAdapter: mockPosterAdapter,
      },
      prisma
    );

    assert.strictEqual(workerRes.processedCount, 1);
    assert.strictEqual(workerRes.successCount, 1);

    // Verify stock consumed for A
    const consumedStock = await prisma.normalPostStock.findUnique({
      where: { id: targetJob.sourceStockId },
    });
    assert.strictEqual(consumedStock.isPosted, true);
    assert.strictEqual(consumedStock.xAccountId, accountA.id);

    // Verify Account B stocks remain 100% unposted
    const bUnpostedCount = await prisma.normalPostStock.count({
      where: { xAccountId: accountB.id, isPosted: false },
    });
    assert.strictEqual(bUnpostedCount, 10, "All 10 Account B stocks must remain untouched");
  });
});
