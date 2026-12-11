import { test, describe, beforeEach } from "node:test";
import assert from "node:assert";
import { coordinateAllActiveAccounts, coordinateDailySchedule, createJstDate, getJstDateString } from "../src/lib/queue/scheduleCoordinator";
import { runJobWorkerCycle } from "../src/lib/queue/workerService";
import { JobStatus, JobType } from "../src/lib/queue/types";
import { encryptSecret } from "../src/lib/crypto";

function createMockPrisma() {
  const users: any[] = [];
  const accounts: any[] = [];
  const stocks: any[] = [];
  const jobs: any[] = [];
  const logs: any[] = [];

  const mockPrisma: any = {
    user: {
      create: async ({ data }: any) => {
        const u = { ...data, id: data.id || `usr_${Date.now()}_${Math.random()}` };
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
          isActive: data.isActive ?? true,
          normalPostEnabled: data.normalPostEnabled ?? true,
          dailyApiLimit: data.dailyApiLimit ?? 45,
          dailyPostCount: data.dailyPostCount ?? 0,
          lastPostDate: data.lastPostDate ?? null,
          normalPostOrder: data.normalPostOrder ?? "SEQUENTIAL",
          normalPostFluctuation: data.normalPostFluctuation ?? 15,
          postingApiProvider: data.postingApiProvider ?? "OFFICIAL",
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        accounts.push(a);
        return a;
      },
      findUnique: async ({ where }: any) => accounts.find((a) => a.id === where.id) || null,
      findFirst: async ({ where }: any) =>
        accounts.find((a) => {
          if (where.id && a.id !== where.id) return false;
          if (where.userId && a.userId !== where.userId) return false;
          if (where.handle && a.handle !== where.handle) return false;
          if (where.isActive !== undefined && a.isActive !== where.isActive) return false;
          if (where.normalPostEnabled !== undefined && a.normalPostEnabled !== where.normalPostEnabled) return false;
          return true;
        }) || null,
      findMany: async ({ where }: any = {}) =>
        accounts.filter((a) => {
          if (where.isActive !== undefined && a.isActive !== where.isActive) return false;
          if (where.normalPostEnabled !== undefined && a.normalPostEnabled !== where.normalPostEnabled) return false;
          if (where.postJobs?.none) {
            const hasPending = jobs.some(
              (j) =>
                j.xAccountId === a.id &&
                j.status === where.postJobs.none.status &&
                j.scheduledAt >= where.postJobs.none.scheduledAt.gte
            );
            if (hasPending) return false;
          }
          return true;
        }),
      update: async ({ where, data }: any) => {
        const a = accounts.find((acc) => acc.id === where.id);
        if (a) Object.assign(a, data);
        return a;
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const a of accounts) {
          if (where?.dailyPostCount?.gt !== undefined && a.dailyPostCount <= where.dailyPostCount.gt) continue;
          Object.assign(a, data);
          count++;
        }
        return { count };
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
      findMany: async ({ where, orderBy }: any = {}) => {
        let res = stocks.filter((s) => {
          if (where.xAccountId && s.xAccountId !== where.xAccountId) return false;
          if (where.isPosted !== undefined && s.isPosted !== where.isPosted) return false;
          return true;
        });
        return res;
      },
      findUnique: async ({ where }: any) => stocks.find((s) => s.id === where.id) || null,
      update: async ({ where, data }: any) => {
        const s = stocks.find((stk) => stk.id === where.id);
        if (s) Object.assign(s, data);
        return s;
      },
    },
    postJob: {
      create: async ({ data }: any) => {
        // Unique idempotencyKey constraint
        if (data.idempotencyKey && jobs.some((j) => j.idempotencyKey === data.idempotencyKey)) {
          const err: any = new Error("Unique constraint failed on idempotencyKey");
          err.code = "P2002";
          throw err;
        }
        const j = {
          ...data,
          id: data.id || `job_${Date.now()}_${Math.random()}`,
          status: data.status || JobStatus.PENDING,
          attemptCount: 0,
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
            if (where.id && j.id !== where.id) return false;
            if (where.status && where.status.in && !where.status.in.includes(j.status)) return false;
            if (where.status && typeof where.status === "string" && j.status !== where.status) return false;
            if (where.OR) {
              const matchesOr = where.OR.some((cond: any) => {
                if (cond.idempotencyKey && j.idempotencyKey === cond.idempotencyKey) return true;
                if (cond.scheduledAt?.gte && cond.scheduledAt?.lte) {
                  return j.scheduledAt >= cond.scheduledAt.gte && j.scheduledAt <= cond.scheduledAt.lte;
                }
                return false;
              });
              if (!matchesOr) return false;
            }
            return true;
          }) || null
        );
      },
      findMany: async ({ where }: any = {}) => {
        return jobs.filter((j) => {
          if (where.xAccountId && j.xAccountId !== where.xAccountId) return false;
          if (where.status && where.status.in && !where.status.in.includes(j.status)) return false;
          if (where.status && typeof where.status === "string" && j.status !== where.status) return false;
          if (where.scheduledAt?.lte && j.scheduledAt > where.scheduledAt.lte) return false;
          if (where.scheduledAt?.gte && j.scheduledAt < where.scheduledAt.gte) return false;
          return true;
        });
      },
      count: async ({ where }: any = {}) => {
        return jobs.filter((j) => {
          if (where.xAccountId && j.xAccountId !== where.xAccountId) return false;
          if (where.status && j.status !== where.status) return false;
          return true;
        }).length;
      },
      update: async ({ where, data }: any) => {
        const j = jobs.find((job) => job.id === where.id);
        if (j) Object.assign(j, data);
        return j;
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const j of jobs) {
          if (where.id?.in && !where.id.in.includes(j.id)) continue;
          if (where.id && j.id !== where.id) continue;
          if (where.status?.in && !where.status.in.includes(j.status)) continue;
          if (where.status && typeof where.status === "string" && j.status !== where.status) continue;
          Object.assign(j, data, { updatedAt: new Date() });
          count++;
        }
        return { count };
      },
    },
    postLog: {
      create: async ({ data }: any) => {
        const l = {
          ...data,
          id: data.id || `log_${Date.now()}_${Math.random()}`,
          createdAt: new Date(),
        };
        logs.push(l);
        return l;
      },
      findMany: async ({ where }: any = {}) => {
        return logs.filter((l) => {
          if (where.xAccountId && l.xAccountId !== where.xAccountId) return false;
          return true;
        });
      },
    },
    $transaction: async (fn: any) => fn(mockPrisma),
  };

  return { mockPrisma, users, accounts, stocks, jobs, logs };
}

describe("Phase 8-25: Multi-Account Auto-Post Coordination & Dispatch Fix", () => {
  let db: ReturnType<typeof createMockPrisma>;

  beforeEach(() => {
    db = createMockPrisma();
  });

  test("1. coordinateDailySchedule reads account.scheduleSlots from DB when slots param is omitted", async () => {
    const acc = await db.mockPrisma.xAccount.create({
      data: {
        handle: "@tikuwa2025",
        normalPostEnabled: true,
        isActive: true,
        scheduleSlots: JSON.stringify([
          { id: "slot-custom-18", time: "18:00", postType: "BUZZ_POST", isEnabled: true },
        ]),
      },
    });

    // Add unposted stock
    await db.mockPrisma.normalPostStock.create({
      data: { xAccountId: acc.id, content: "Tikuwa Stock Post 1" },
    });

    // Run coordinateDailySchedule for tomorrow without passing slots
    const tomorrowJst = getJstDateString(new Date(), 1);
    const res = await coordinateDailySchedule(
      {
        xAccountId: acc.id,
        jstDateStringYmd: tomorrowJst,
      },
      db.mockPrisma
    );

    assert.strictEqual(res.scheduledCount, 1, "Should schedule 1 job for slot-custom-18");
    assert.strictEqual(res.results[0].slotId, "slot-custom-18");
    assert.strictEqual(res.results[0].postType, "BUZZ_POST");
    assert.strictEqual(res.results[0].status, "ENQUEUED");

    // PostJob should exist
    assert.strictEqual(db.jobs.length, 1);
    assert.strictEqual(db.jobs[0].xAccountId, acc.id);
  });

  test("2. Multi-account isolation: 8 accounts coordinated simultaneously without data bleed", async () => {
    const accountIds: string[] = [];

    // Create 8 accounts (7 ON, 1 OFF)
    for (let i = 1; i <= 8; i++) {
      const isOff = i === 4; // 4th account is OFF
      const handle = `@acc_test_${i}`;
      const acc = await db.mockPrisma.xAccount.create({
        data: {
          handle,
          normalPostEnabled: !isOff,
          isActive: true,
          scheduleSlots: JSON.stringify([
            { id: `slot_acc_${i}`, time: "14:00", postType: "NORMAL_POST", isEnabled: true },
          ]),
        },
      });
      accountIds.push(acc.id);

      // Add stock for each account
      await db.mockPrisma.normalPostStock.create({
        data: { xAccountId: acc.id, content: `Unique Content for ${handle}` },
      });
    }

    const mockNow = new Date("2026-11-23T01:00:00.000Z"); // 10:00 AM JST
    const res = await coordinateAllActiveAccounts(
      {
        daysAhead: 1,
        now: mockNow,
      },
      db.mockPrisma
    );

    // 7 active ON accounts should be coordinated, 1 OFF account skipped
    assert.strictEqual(res.totalAccounts, 7);
    assert.strictEqual(res.totalSlotsScheduled, 7);

    // Verify all 7 scheduled jobs have strictly isolated account IDs and contents
    for (const job of db.jobs) {
      const parentAcc = db.accounts.find((a) => a.id === job.xAccountId);
      assert.ok(parentAcc, "Job must link to valid account");
      assert.ok(parentAcc.normalPostEnabled, "Only ON accounts can have jobs scheduled");
      assert.ok(job.payload.content.includes(parentAcc.handle), "Payload content must belong strictly to this account");
    }

    // Verify OFF account has ZERO jobs
    const offAcc = db.accounts[3];
    const offJobs = db.jobs.filter((j) => j.xAccountId === offAcc.id);
    assert.strictEqual(offJobs.length, 0, "OFF account must have 0 jobs");
  });

  test("3. Idempotency: Multiple runs of coordinateAllActiveAccounts produce 0 duplicate jobs", async () => {
    const acc = await db.mockPrisma.xAccount.create({
      data: {
        handle: "@idempotency_acc",
        normalPostEnabled: true,
        isActive: true,
        scheduleSlots: JSON.stringify([
          { id: "slot-idem-1", time: "10:00", postType: "NORMAL_POST", isEnabled: true },
        ]),
      },
    });

    await db.mockPrisma.normalPostStock.create({
      data: { xAccountId: acc.id, content: "Idempotent Stock Item 1" },
    });

    const mockNow = new Date("2026-11-23T00:00:00.000Z"); // 09:00 AM JST
    // Run 1
    const res1 = await coordinateAllActiveAccounts({ daysAhead: 1, now: mockNow }, db.mockPrisma);
    assert.strictEqual(res1.totalSlotsScheduled, 1);
    assert.strictEqual(db.jobs.length, 1);

    // Run 2 (immediate repeat)
    const res2 = await coordinateAllActiveAccounts({ daysAhead: 1, now: mockNow }, db.mockPrisma);
    assert.strictEqual(res2.totalSlotsScheduled, 0, "Second run should schedule 0 jobs");
    assert.strictEqual(res2.totalSlotsSkipped, 1, "Slot should be reported as skipped");
    assert.strictEqual(db.jobs.length, 1, "Total jobs in DB must remain exactly 1");
  });

  test("4. Worker execution: OFF account fails with ACCOUNT_AUTO_POST_DISABLED and skips dispatch", async () => {
    const acc = await db.mockPrisma.xAccount.create({
      data: {
        handle: "@disabled_auto_post",
        normalPostEnabled: false, // Turn OFF
        isActive: true,
        apiKey: encryptSecret("key"),
        apiSecret: encryptSecret("secret"),
        accessToken: encryptSecret("token"),
        accessSecret: encryptSecret("secret"),
      },
    });

    const stock = await db.mockPrisma.normalPostStock.create({
      data: { xAccountId: acc.id, content: "Stock for disabled account" },
    });

    // Suppose a job was previously enqueued before turning OFF
    const pastDate = new Date(Date.now() - 5 * 60 * 1000); // 5 min ago
    const job = await db.mockPrisma.postJob.create({
      data: {
        xAccountId: acc.id,
        jobType: JobType.NORMAL_POST,
        status: JobStatus.PENDING,
        scheduledAt: pastDate,
        sourceStockId: stock.id,
        payload: { content: stock.content, xAccountId: acc.id, jobType: JobType.NORMAL_POST },
      },
    });

    let mockDispatchCalled = false;
    const dummyAdapter: any = {
      postTweet: async () => {
        mockDispatchCalled = true;
        return { success: true, tweetId: "fake_123" };
      },
    };

    const workerRes = await runJobWorkerCycle(
      {
        now: new Date(),
        posterAdapter: dummyAdapter,
      },
      db.mockPrisma
    );

    assert.strictEqual(mockDispatchCalled, false, "External poster must NOT be called for OFF account");
    assert.strictEqual(db.jobs[0].status, JobStatus.FAILED);
    assert.strictEqual(db.jobs[0].errorCode, "ACCOUNT_AUTO_POST_DISABLED");
    assert.strictEqual(db.stocks[0].isPosted, false, "Stock must remain unposted");
  });

  test("5. Worker execution: Stale jobs beyond 60m are safely expired without blasting", async () => {
    const acc = await db.mockPrisma.xAccount.create({
      data: {
        handle: "@stale_acc",
        normalPostEnabled: true,
        isActive: true,
        apiKey: encryptSecret("key"),
        apiSecret: encryptSecret("secret"),
        accessToken: encryptSecret("token"),
        accessSecret: encryptSecret("secret"),
      },
    });

    const stock = await db.mockPrisma.normalPostStock.create({
      data: { xAccountId: acc.id, content: "Stale Stock Content" },
    });

    // Job scheduled 3 hours ago
    const threeHoursAgo = new Date(Date.now() - 3 * 3600 * 1000);
    await db.mockPrisma.postJob.create({
      data: {
        xAccountId: acc.id,
        jobType: JobType.NORMAL_POST,
        status: JobStatus.PENDING,
        scheduledAt: threeHoursAgo,
        sourceStockId: stock.id,
        payload: { content: stock.content, xAccountId: acc.id, jobType: JobType.NORMAL_POST },
      },
    });

    let mockDispatchCalled = false;
    const dummyAdapter: any = {
      postTweet: async () => {
        mockDispatchCalled = true;
        return { success: true, tweetId: "fake_123" };
      },
    };

    await runJobWorkerCycle(
      {
        now: new Date(),
        posterAdapter: dummyAdapter,
        maxStaleJobWindowMs: 60 * 60 * 1000,
      },
      db.mockPrisma
    );

    assert.strictEqual(mockDispatchCalled, false, "Stale job must not be posted to X");
    assert.strictEqual(db.jobs[0].status, JobStatus.FAILED);
    assert.strictEqual(db.jobs[0].errorCode, "EXPIRED_STALE_JOB");
    assert.strictEqual(db.stocks[0].isPosted, false, "Stock must not be consumed by expired job");
  });

  test("6. Worker execution: Success consumes stock and logs real Post ID", async () => {
    const acc = await db.mockPrisma.xAccount.create({
      data: {
        handle: "@success_acc",
        normalPostEnabled: true,
        isActive: true,
        apiKey: encryptSecret("key"),
        apiSecret: encryptSecret("secret"),
        accessToken: encryptSecret("token"),
        accessSecret: encryptSecret("secret"),
      },
    });

    const stock = await db.mockPrisma.normalPostStock.create({
      data: { xAccountId: acc.id, content: "Fresh Stock Content" },
    });

    const dueTime = new Date(Date.now() - 60 * 1000); // 1 min ago
    await db.mockPrisma.postJob.create({
      data: {
        xAccountId: acc.id,
        jobType: JobType.NORMAL_POST,
        status: JobStatus.PENDING,
        scheduledAt: dueTime,
        sourceStockId: stock.id,
        payload: { content: stock.content, xAccountId: acc.id, jobType: JobType.NORMAL_POST },
      },
    });

    const dummyAdapter: any = {
      postTweet: async () => {
        return { success: true, tweetId: "2199887766554433221" };
      },
    };

    const workerRes = await runJobWorkerCycle(
      {
        now: new Date(),
        posterAdapter: dummyAdapter,
      },
      db.mockPrisma
    );

    assert.strictEqual(workerRes.successCount, 1);
    assert.strictEqual(db.jobs[0].status, JobStatus.COMPLETED);
    assert.strictEqual(db.jobs[0].publishedTweetId, "2199887766554433221");
    assert.strictEqual(db.stocks[0].isPosted, true, "Stock must be marked posted");
    assert.strictEqual(db.logs.length, 1);
    assert.strictEqual(db.logs[0].newPostId, "2199887766554433221");
    assert.strictEqual(db.logs[0].status, "SUCCESS");
  });
});
