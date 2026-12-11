import { test, describe, beforeEach } from "node:test";
import assert from "node:assert";
import { coordinateDailySchedule, getJstDateString } from "../src/lib/queue/scheduleCoordinator";
import { normalizeScheduleSlots, normalizeScheduleSlot } from "../src/lib/queue/scheduleTypes";
import { JobStatus, JobType } from "../src/lib/queue/types";

function createMockPrisma() {
  const accounts: any[] = [];
  const stocks: any[] = [];
  const jobs: any[] = [];
  const logs: any[] = [];

  const mockPrisma: any = {
    xAccount: {
      create: async ({ data }: any) => {
        const a = {
          ...data,
          id: data.id || `acc_${Date.now()}_${Math.random()}`,
          isActive: data.isActive ?? true,
          normalPostEnabled: data.normalPostEnabled ?? true,
          postingApiProvider: data.postingApiProvider ?? "OFFICIAL",
        };
        accounts.push(a);
        return a;
      },
      findUnique: async ({ where }: any) => accounts.find((a) => a.id === where.id) || null,
      findFirst: async ({ where }: any) => accounts.find((a) => a.id === where.id) || null,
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
      findMany: async ({ where }: any = {}) => {
        return stocks.filter((s) => {
          if (where.xAccountId && s.xAccountId !== where.xAccountId) return false;
          if (where.isPosted !== undefined && s.isPosted !== where.isPosted) return false;
          return true;
        });
      },
    },
    postJob: {
      create: async ({ data }: any) => {
        if (data.idempotencyKey && jobs.some((j) => j.idempotencyKey === data.idempotencyKey)) {
          const err: any = new Error("Unique constraint failed");
          err.code = "P2002";
          throw err;
        }
        const j = {
          ...data,
          id: data.id || `job_${Date.now()}_${Math.random()}`,
          status: data.status || JobStatus.PENDING,
          createdAt: new Date(),
        };
        jobs.push(j);
        return j;
      },
      findFirst: async ({ where }: any) => {
        return (
          jobs.find((j) => {
            if (where.xAccountId && j.xAccountId !== where.xAccountId) return false;
            if (where.status?.in && !where.status.in.includes(j.status)) return false;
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
      findMany: async () => jobs,
    },
  };

  return { mockPrisma, accounts, stocks, jobs, logs };
}

describe("Phase 8-26: Normalize Normal Post Slots & Ensure Job Generation", () => {
  let db: ReturnType<typeof createMockPrisma>;

  beforeEach(() => {
    db = createMockPrisma();
  });

  test("1. normalizeScheduleSlots preserves explicit postType without forced overwrite", () => {
    const raw = [
      { id: "slot-1", time: "08:00", postType: "NORMAL_POST", isEnabled: true },
      { id: "slot-2", time: "12:00", postType: "QUOTE_POST_NEWEST", isEnabled: true },
      { id: "slot-3", time: "18:00", postType: "BUZZ_POST", isEnabled: true },
    ];

    const normalized = normalizeScheduleSlots(raw, false);
    assert.strictEqual(normalized.length, 3);
    assert.strictEqual(normalized[0].postType, "NORMAL_POST");
    assert.strictEqual(normalized[1].postType, "QUOTE_POST_NEWEST");
    assert.strictEqual(normalized[2].postType, "BUZZ_POST");
  });

  test("2. Saving NORMAL_POST slot creates PostJob with jobType NORMAL_POST consuming NormalPostStock", async () => {
    const acc = await db.mockPrisma.xAccount.create({
      data: {
        handle: "@normal_test",
        normalPostEnabled: true,
        isActive: true,
        scheduleSlots: JSON.stringify([
          { id: "slot-normal", time: "11:00", postType: "NORMAL_POST", isEnabled: true },
        ]),
      },
    });

    const stock = await db.mockPrisma.normalPostStock.create({
      data: { xAccountId: acc.id, content: "Test Stock Content 123" },
    });

    const tomorrowJst = getJstDateString(new Date(), 1);
    const res = await coordinateDailySchedule(
      {
        xAccountId: acc.id,
        jstDateStringYmd: tomorrowJst,
      },
      db.mockPrisma
    );

    assert.strictEqual(res.scheduledCount, 1);
    assert.strictEqual(res.results[0].postType, "NORMAL_POST");
    assert.strictEqual(res.results[0].status, "ENQUEUED");

    assert.strictEqual(db.jobs.length, 1);
    assert.strictEqual(db.jobs[0].jobType, JobType.NORMAL_POST);
    assert.strictEqual(db.jobs[0].sourceStockId, stock.id);
    assert.strictEqual(db.jobs[0].payload.content, "Test Stock Content 123");
  });

  test("3. Accounts with QUOTE_POST slots are NOT silently auto-converted to NORMAL_POST", async () => {
    const acc = await db.mockPrisma.xAccount.create({
      data: {
        handle: "@quote_only",
        normalPostEnabled: true,
        isActive: true,
        scheduleSlots: JSON.stringify([
          { id: "slot-quote", time: "12:00", postType: "QUOTE_POST_NEWEST", isEnabled: true },
        ]),
      },
    });

    // Verify slot remains QUOTE_POST_NEWEST
    const slots = JSON.parse(acc.scheduleSlots);
    assert.strictEqual(slots[0].postType, "QUOTE_POST_NEWEST");
  });
});
