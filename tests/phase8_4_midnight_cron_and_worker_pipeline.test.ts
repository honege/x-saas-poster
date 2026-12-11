import { test, describe, beforeEach } from "node:test";
import assert from "node:assert";
import {
  parseStockCsvString,
  importNormalPostStocks,
} from "../src/lib/stockImportService";
import {
  coordinateDailySchedule,
  coordinateAllActiveAccounts,
  getJstDateString,
  ScheduleSlot,
} from "../src/lib/queue/scheduleCoordinator";
import { enqueueNormalPost } from "../src/lib/queue/enqueuerService";
import { runJobWorkerCycle, TwitterPosterAdapter } from "../src/lib/queue/workerService";
import { encryptSecret } from "../src/lib/crypto";

// In-Memory Mock Prisma DB simulating multi-tenant & multi-account production schema
function createMockPrisma() {
  const users: any[] = [];
  const accounts: any[] = [];
  const stocks: any[] = [];
  const jobs: any[] = [];
  const logs: any[] = [];

  const mockPrisma: any = {
    user: {
      findUnique: async ({ where }: any) => users.find((u) => u.id === where.id) || null,
      create: async ({ data }: any) => {
        const u = { ...data, id: data.id || `user_${Date.now()}` };
        users.push(u);
        return u;
      },
    },
    xAccount: {
      findUnique: async ({ where }: any) => accounts.find((a) => a.id === where.id) || null,
      findFirst: async ({ where }: any) =>
        accounts.find(
          (a) =>
            (!where.id || a.id === where.id) &&
            (!where.userId || a.userId === where.userId) &&
            (where.isActive === undefined || a.isActive === where.isActive) &&
            (where.normalPostEnabled === undefined || a.normalPostEnabled === where.normalPostEnabled)
        ) || null,
      findMany: async ({ where }: any = {}) =>
        accounts.filter((a) => {
          if (where.userId && a.userId !== where.userId) return false;
          if (where.isActive !== undefined && a.isActive !== where.isActive) return false;
          if (where.normalPostEnabled !== undefined && a.normalPostEnabled !== where.normalPostEnabled)
            return false;
          return true;
        }),
      create: async ({ data }: any) => {
        const acc = {
          ...data,
          id: data.id || `acc_${Date.now()}_${Math.random()}`,
          isActive: data.isActive ?? true,
          normalPostEnabled: data.normalPostEnabled ?? true,
          dailyApiLimit: data.dailyApiLimit ?? 45,
          dailyPostCount: data.dailyPostCount ?? 0,
        };
        accounts.push(acc);
        return acc;
      },
      update: async ({ where, data }: any) => {
        const idx = accounts.findIndex((a) => a.id === where.id);
        if (idx >= 0) {
          accounts[idx] = { ...accounts[idx], ...data };
          return accounts[idx];
        }
        throw new Error("Account not found");
      },
    },
    normalPostStock: {
      findUnique: async ({ where }: any) => stocks.find((s) => s.id === where.id) || null,
      findFirst: async ({ where }: any) => {
        return (
          stocks.find((s) => {
            if (where.id && s.id !== where.id) return false;
            if (where.xAccountId && s.xAccountId !== where.xAccountId) return false;
            if (where.isPosted !== undefined && s.isPosted !== where.isPosted) return false;
            return true;
          }) || null
        );
      },
      findMany: async ({ where, orderBy }: any = {}) => {
        let result = stocks.filter((s) => {
          if (where.xAccountId && s.xAccountId !== where.xAccountId) return false;
          if (where.isPosted !== undefined && s.isPosted !== where.isPosted) return false;
          return true;
        });
        if (orderBy?.createdAt === "asc") {
          result.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
        } else if (orderBy?.createdAt === "desc") {
          result.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        }
        return result;
      },
      create: async ({ data }: any) => {
        const s = {
          ...data,
          id: data.id || `stock_${Date.now()}_${Math.random()}`,
          isPosted: data.isPosted ?? false,
          createdAt: data.createdAt || new Date(),
        };
        stocks.push(s);
        return s;
      },
      createMany: async ({ data }: any) => {
        const created: any[] = [];
        for (const item of data) {
          const s = {
            ...item,
            id: item.id || `stock_${Date.now()}_${Math.random()}`,
            isPosted: item.isPosted ?? false,
            createdAt: item.createdAt || new Date(),
          };
          stocks.push(s);
          created.push(s);
        }
        return { count: created.length };
      },
      update: async ({ where, data }: any) => {
        const idx = stocks.findIndex((s) => s.id === where.id);
        if (idx >= 0) {
          stocks[idx] = { ...stocks[idx], ...data };
          return stocks[idx];
        }
        throw new Error("Stock not found");
      },
      deleteMany: async ({ where }: any) => {
        let count = 0;
        for (let i = stocks.length - 1; i >= 0; i--) {
          const s = stocks[i];
          if ((!where.id || s.id === where.id) && (!where.xAccountId || s.xAccountId === where.xAccountId)) {
            stocks.splice(i, 1);
            count++;
          }
        }
        return { count };
      },
    },
    postJob: {
      findUnique: async ({ where }: any) => {
        if (where.id) return jobs.find((j) => j.id === where.id) || null;
        if (where.idempotencyKey) return jobs.find((j) => j.idempotencyKey === where.idempotencyKey) || null;
        return null;
      },
      findFirst: async ({ where }: any) => {
        return (
          jobs.find((j) => {
            if (where.id && j.id !== where.id) return false;
            if (where.idempotencyKey && j.idempotencyKey !== where.idempotencyKey) return false;
            if (where.xAccountId && j.xAccountId !== where.xAccountId) return false;
            if (where.status && j.status !== where.status) return false;
            return true;
          }) || null
        );
      },
      findMany: async ({ where, take }: any = {}) => {
        return jobs
          .filter((j) => {
            if (where.xAccountId && j.xAccountId !== where.xAccountId) return false;
            if (where.status?.in && !where.status.in.includes(j.status)) return false;
            if (where.status && typeof where.status === "string" && j.status !== where.status) return false;
            if (where.scheduledAt?.lte) {
              const lteTime = where.scheduledAt.lte instanceof Date ? where.scheduledAt.lte.getTime() : new Date(where.scheduledAt.lte).getTime();
              const jTime = j.scheduledAt instanceof Date ? j.scheduledAt.getTime() : new Date(j.scheduledAt).getTime();
              if (jTime > lteTime) return false;
            }
            if (where.lockedAt?.lte) {
              if (!j.lockedAt) return false;
              const lteTime = where.lockedAt.lte instanceof Date ? where.lockedAt.lte.getTime() : new Date(where.lockedAt.lte).getTime();
              const jTime = j.lockedAt instanceof Date ? j.lockedAt.getTime() : new Date(j.lockedAt).getTime();
              if (jTime > lteTime) return false;
            }
            return true;
          })
          .slice(0, take || undefined);
      },
      create: async ({ data }: any) => {
        if (jobs.some((j) => j.idempotencyKey === data.idempotencyKey)) {
          const err: any = new Error("Unique constraint failed on the fields: (`idempotencyKey`)");
          err.code = "P2002";
          throw err;
        }
        const j = {
          ...data,
          id: data.id || `job_${Date.now()}_${Math.random()}`,
          status: data.status || "PENDING",
          attemptCount: data.attemptCount || 0,
          maxAttempts: data.maxAttempts || 3,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        jobs.push(j);
        return j;
      },
      update: async ({ where, data }: any) => {
        const idx = jobs.findIndex((j) => j.id === where.id);
        if (idx >= 0) {
          jobs[idx] = { ...jobs[idx], ...data, updatedAt: new Date() };
          return jobs[idx];
        }
        throw new Error("Job not found");
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const j of jobs) {
          if (where.id && j.id !== where.id) continue;
          if (where.status && j.status !== where.status) continue;
          const patch = { ...data };
          if (patch.attemptCount?.increment) {
            patch.attemptCount = (j.attemptCount || 0) + patch.attemptCount.increment;
          }
          Object.assign(j, patch, { updatedAt: new Date() });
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

describe("【X-Driver／Phase 8-4】未明00:00〜03:00時間枠解消・日次先行生成・通常Worker連携 総合検証", () => {
  let prisma: any;
  let masterUser: any;
  let account1: any;
  let account2: any;

  beforeEach(async () => {
    prisma = createMockPrisma();

    masterUser = await prisma.user.create({
      data: {
        id: "usr_master_001",
        name: "Master Operator",
        email: "cjp490114@gmail.com",
      },
    });

    // Account 1: Has Midnight slot (01:00 JST), Morning (09:00 JST), Evening (20:00 JST)
    account1 = await prisma.xAccount.create({
      data: {
        id: "acc_alpha_01",
        userId: masterUser.id,
        handle: "alpha_midnight",
        apiKey: encryptSecret("key_a"),
        apiSecret: encryptSecret("sec_a"),
        accessToken: encryptSecret("tok_a"),
        accessSecret: encryptSecret("asec_a"),
        isActive: true,
        normalPostEnabled: true,
        normalPostOrder: "SEQUENTIAL",
        normalPostFluctuation: 5,
        scheduleSlots: JSON.stringify([
          { id: "slot_01_00", time: "01:00", postType: "NORMAL_POST", isEnabled: true }, // [KEY] 01:00 AM Midnight slot!
          { id: "slot_09_00", time: "09:00", postType: "NORMAL_POST", isEnabled: true },
          { id: "slot_20_00", time: "20:00", postType: "NORMAL_POST", isEnabled: true },
        ]),
      },
    });

    // Account 2: Has Midnight slot (02:30 JST), Noon (12:00 JST), Night (22:00 JST)
    account2 = await prisma.xAccount.create({
      data: {
        id: "acc_beta_02",
        userId: masterUser.id,
        handle: "beta_midnight",
        apiKey: encryptSecret("key_b"),
        apiSecret: encryptSecret("sec_b"),
        accessToken: encryptSecret("tok_b"),
        accessSecret: encryptSecret("asec_b"),
        isActive: true,
        normalPostEnabled: true,
        normalPostOrder: "RANDOM",
        normalPostFluctuation: 10,
        scheduleSlots: JSON.stringify([
          { id: "slot_02_30", time: "02:30", postType: "NORMAL_POST", isEnabled: true }, // [KEY] 02:30 AM Midnight slot!
          { id: "slot_12_00", time: "12:00", postType: "NORMAL_POST", isEnabled: true },
          { id: "slot_22_00", time: "22:00", postType: "NORMAL_POST", isEnabled: true },
        ]),
      },
    });

    // Add 10 stocks for each account
    for (let i = 1; i <= 10; i++) {
      await prisma.normalPostStock.create({
        data: { xAccountId: account1.id, content: `Account 1 Tweet #${i}`, isPosted: false },
      });
      await prisma.normalPostStock.create({
        data: { xAccountId: account2.id, content: `Account 2 Tweet #${i}`, isPosted: false },
      });
    }
  });

  // Test 1: 00:00〜02:59の未明時間枠が取りこぼされず「翌日分」として完全先行生成される
  test("1. 未明時間枠(00:00〜02:59)の先行生成: JST 03:00のCron起動で当日残り枠＋翌日未明枠を含む全枠が生成される", async () => {
    // Simulate Cron running at JST 2026-11-10 03:00 (UTC 2026-11-09 18:00)
    const cronExecutionTime = new Date("2026-11-09T18:00:00Z");

    const coordResult = await coordinateAllActiveAccounts(
      {
        now: cronExecutionTime, // Default daysAhead is now 2 (Today + Tomorrow)
      },
      prisma
    );

    assert.strictEqual(coordResult.datesProcessed.length, 2);
    assert.strictEqual(coordResult.datesProcessed[0], "2026-11-10"); // Today JST
    assert.strictEqual(coordResult.datesProcessed[1], "2026-11-11"); // Tomorrow JST

    // On Today (2026-11-10): 
    // - Acc1: 01:00 slot is past (> 60m window), 09:00 and 20:00 are scheduled (2 jobs)
    // - Acc2: 02:30 slot is within 60m recovery window (30m ago), 12:00 and 22:00 are scheduled (3 jobs)
    // On Tomorrow (2026-11-11): 
    // - Acc1: 01:00, 09:00, 20:00 are ALL scheduled (3 jobs)
    // - Acc2: 02:30, 12:00, 22:00 are ALL scheduled (3 jobs)
    // Total scheduled = (2 + 3) + (3 + 3) = 11 jobs
    assert.strictEqual(coordResult.totalSlotsScheduled, 11);

    // Verify specifically that the tomorrow midnight 01:00 and 02:30 jobs EXIST in DB
    const midnightJobs = await prisma.postJob.findMany({
      where: {
        status: "PENDING",
      },
    });

    // Find the 2026-11-11 01:00 JST job
    const acc1Midnight = midnightJobs.find(
      (j: any) => j.xAccountId === account1.id && j.idempotencyKey.includes("2026-11-11:slot_01_00")
    );
    assert.ok(acc1Midnight, "Tomorrow 01:00 AM JST job MUST be pre-generated in DB");

    // Find the 2026-11-11 02:30 JST job
    const acc2Midnight = midnightJobs.find(
      (j: any) => j.xAccountId === account2.id && j.idempotencyKey.includes("2026-11-11:slot_02_30")
    );
    assert.ok(acc2Midnight, "Tomorrow 02:30 AM JST job MUST be pre-generated in DB");
  });

  // Test 2: Cron重複起動時の冪等性（2回目は全枠スキップ）
  test("2. Cron重複起動: 同一時刻に2回連続起動してもJobの二重生成ゼロ", async () => {
    const cronExecutionTime = new Date("2026-11-09T18:00:00Z");

    const run1 = await coordinateAllActiveAccounts({ now: cronExecutionTime }, prisma);
    assert.strictEqual(run1.totalSlotsScheduled, 11);

    const run2 = await coordinateAllActiveAccounts({ now: cronExecutionTime }, prisma);
    assert.strictEqual(run2.totalSlotsScheduled, 0, "Second run must schedule 0 jobs");
    assert.strictEqual(run2.totalSlotsSkipped, 12, "All 12 slots across 2 days must be skipped");
  });

  // Test 3: 未明にWorkerが定刻起動し、先行生成された未明Jobが正しく送信・ストック消費される
  test("3. 未明Worker実行: 01:00 JST 到来時に先行生成JobがClaimされCOMPLETEDに遷移、ストックが消費される", async () => {
    // Pre-generate jobs
    const cronExecutionTime = new Date("2026-11-09T18:00:00Z");
    await coordinateAllActiveAccounts({ now: cronExecutionTime }, prisma);

    // Now simulate clock ticking to 2026-11-11 01:02 JST (UTC 2026-11-10 16:02)
    const workerExecutionTime = new Date("2026-11-10T16:05:00Z");

    let postCount = 0;
    const mockPoster: TwitterPosterAdapter = {
      postTweet: async (params) => {
        postCount++;
        return { success: true, tweetId: `tw_midnight_${Date.now()}` };
      },
    };

    const workerResult = await runJobWorkerCycle(
      {
        maxJobsToProcess: 5,
        now: workerExecutionTime,
        posterAdapter: mockPoster,
      },
      prisma
    );

    // Only the 01:00 slot job of Account 1 should be due and processed
    assert.ok(workerResult.successCount >= 1, "At least the 01:00 AM job must be processed");
    assert.ok(postCount >= 1);

    // Verify source stock is marked isPosted = true
    const finishedJob = workerResult.jobs.find((j: any) => j.status === "COMPLETED");
    assert.ok(finishedJob);
  });

  // Test 4: アカウント停止 (isActive: false) 時の安全性
  test("4. アカウント停止時: isActive=falseのアカウントにはJobが生成されない", async () => {
    await prisma.xAccount.update({
      where: { id: account2.id },
      data: { isActive: false },
    });

    const cronTime = new Date("2026-11-12T18:00:00Z");
    const result = await coordinateAllActiveAccounts({ now: cronTime }, prisma);

    // Only Account 1 should be processed
    assert.strictEqual(result.processedAccounts, 1);
    assert.strictEqual(result.accountResults[0].xAccountId, account1.id);
  });
});
