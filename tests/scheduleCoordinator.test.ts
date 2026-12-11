import assert from "node:assert";
import { test, describe } from "node:test";
import {
  coordinateDailySchedule,
  createJstDate,
  ScheduleSlot,
} from "../src/lib/queue/scheduleCoordinator";
import { MockTwitterTargetFetcher } from "../src/lib/twitterTargetAdapter";
import { JobStatus, JobType } from "../src/lib/queue/types";

describe("X-Driver Phase 5: Unified Schedule Coordinator Tests", () => {
  test("Test 1: JST時刻が正確にUTC Dateに変換されることを確認 (08:00 JST -> 23:00 UTC)", () => {
    const jstDate = createJstDate("2026-10-14", "08:00");
    assert.strictEqual(jstDate.toISOString(), "2026-10-13T23:00:00.000Z");

    const jstNoon = createJstDate("2026-10-14", "12:00");
    assert.strictEqual(jstNoon.toISOString(), "2026-10-14T03:00:00.000Z");
  });

  const createMockDb = () => {
    const state = {
      xAccounts: [
        {
          id: "acc-1",
          userId: "user-1",
          handle: "@testuser",
          apiKey: "k1",
          apiSecret: "s1",
          accessToken: "t1",
          accessSecret: "as1",
          targetAccounts: [
            { id: "tgt-1", handle: "@influencer1", minLikesFilter: 100, isActive: true },
          ],
        },
      ],
      normalPostStocks: [
        { id: "stock-1", xAccountId: "acc-1", content: "Normal Post A", isPosted: false },
        { id: "stock-2", xAccountId: "acc-1", content: "Buzz Post B", isPosted: false },
      ],
      postJobs: [] as any[],
      postLogs: [] as any[],
    };

    const mockPrisma: any = {
      xAccount: {
        findUnique: async ({ where }: any) => state.xAccounts.find((a) => a.id === where.id) || null,
      },
      normalPostStock: {
        findMany: async ({ where }: any) =>
          state.normalPostStocks.filter((s) => s.xAccountId === where.xAccountId && s.isPosted === where.isPosted),
        findUnique: async ({ where }: any) => state.normalPostStocks.find((s) => s.id === where.id) || null,
      },
      postJob: {
        create: async ({ data }: any) => {
          const job = { id: `job_${Date.now()}_${Math.random()}`, ...data, createdAt: new Date() };
          state.postJobs.push(job);
          return job;
        },
        findFirst: async ({ where }: any) => {
          return (
            state.postJobs.find((j) => {
              if (where.xAccountId && j.xAccountId !== where.xAccountId) return false;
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
        findMany: async ({ where }: any) => {
          return state.postJobs.filter((j) => {
            if (where.xAccountId && j.xAccountId !== where.xAccountId) return false;
            if (where.jobType && j.jobType !== where.jobType) return false;
            if (where.status?.in && !where.status.in.includes(j.status)) return false;
            return true;
          });
        },
      },
      postLog: {
        findMany: async () => [],
      },
    };

    return { state, mockPrisma };
  };

  test("Test 2: スケジュールスロットに従い、通常投稿・引用投稿（新）・バズ投稿・引用投稿（古）の4Jobが正しく生成される", async () => {
    const { state, mockPrisma } = createMockDb();
    const mockFetcher = new MockTwitterTargetFetcher();

    const customSlots: ScheduleSlot[] = [
      { id: "s1", time: "08:00", postType: "NORMAL_POST", isEnabled: true },
      { id: "s2", time: "12:00", postType: "QUOTE_POST_NEWEST", isEnabled: true, commentTemplate: "最新情報" },
      { id: "s3", time: "18:00", postType: "BUZZ_POST", isEnabled: true },
      { id: "s4", time: "22:00", postType: "QUOTE_POST_OLDEST", isEnabled: true, commentTemplate: "定番まとめ" },
    ];

    const result = await coordinateDailySchedule(
      {
        xAccountId: "acc-1",
        jstDateStringYmd: "2026-10-14",
        slots: customSlots,
        fetcherAdapter: mockFetcher,
        now: createJstDate("2026-10-14", "07:00"),
      },
      mockPrisma
    );

    assert.strictEqual(result.totalSlots, 4);
    assert.strictEqual(result.scheduledCount, 4);
    assert.strictEqual(result.skippedCount, 0);
    assert.strictEqual(state.postJobs.length, 4);

    // Slot 1: NORMAL_POST (08:00 JST -> 23:00 UTC)
    assert.strictEqual(state.postJobs[0].jobType, JobType.NORMAL_POST);
    assert.strictEqual(state.postJobs[0].scheduledAt.toISOString(), "2026-10-13T23:00:00.000Z");

    // Slot 2: QUOTE_POST (12:00 JST -> 03:00 UTC) with NEWEST (deferred to runtime)
    assert.strictEqual(state.postJobs[1].jobType, JobType.QUOTE_POST);
    assert.strictEqual(state.postJobs[1].payload.targetTweetId, undefined);
    assert.strictEqual(state.postJobs[1].payload.resolveAtRuntime, true);
    assert.strictEqual(state.postJobs[1].payload.content, "最新情報");

    // Slot 3: BUZZ_POST -> JobType.NORMAL_POST (18:00 JST -> 09:00 UTC)
    assert.strictEqual(state.postJobs[2].jobType, JobType.NORMAL_POST);

    // Slot 4: QUOTE_POST (22:00 JST -> 13:00 UTC) with OLDEST (deferred to runtime)
    assert.strictEqual(state.postJobs[3].jobType, JobType.QUOTE_POST);
    assert.strictEqual(state.postJobs[3].payload.targetTweetId, undefined);
    assert.strictEqual(state.postJobs[3].payload.resolveAtRuntime, true);
  });

  test("Test 3: 重複スロットおよび無効スロットが安全にスキップされる", async () => {
    const { state, mockPrisma } = createMockDb();

    const customSlots: ScheduleSlot[] = [
      { id: "s1", time: "08:00", postType: "NORMAL_POST", isEnabled: false }, // Disabled
      { id: "s2", time: "12:00", postType: "NORMAL_POST", isEnabled: true },
    ];

    // Pre-insert an existing job for 12:00 JST
    const noonUtc = createJstDate("2026-10-14", "12:00");
    state.postJobs.push({
      id: "job-existing-1200",
      xAccountId: "acc-1",
      scheduledAt: noonUtc,
      status: JobStatus.PENDING,
    });

    const result = await coordinateDailySchedule(
      {
        xAccountId: "acc-1",
        jstDateStringYmd: "2026-10-14",
        slots: customSlots,
        now: createJstDate("2026-10-14", "07:00"),
      },
      mockPrisma
    );

    assert.strictEqual(result.scheduledCount, 0);
    assert.strictEqual(result.skippedCount, 2);
    assert.strictEqual(result.results[0].status, "SKIPPED_DISABLED");
    assert.strictEqual(result.results[1].status, "SKIPPED_ALREADY_EXISTS");
  });
});
