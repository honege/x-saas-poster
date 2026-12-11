import { test, describe, beforeEach } from "node:test";
import assert from "node:assert";
import {
  parseStockCsvString,
  importNormalPostStocks,
} from "../src/lib/stockImportService";
import {
  coordinateDailySchedule,
  coordinateAllActiveAccounts,
  ScheduleSlot,
} from "../src/lib/queue/scheduleCoordinator";
import { enqueueNormalPost } from "../src/lib/queue/enqueuerService";
import { runJobWorkerCycle, mockTwitterAdapter, TwitterPosterAdapter } from "../src/lib/queue/workerService";

// In-Memory Mock Prisma DB for deterministic, multi-account isolation testing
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
        const u = { ...data, id: data.id || `user_${Date.now()}_${Math.random()}` };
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
      count: async ({ where }: any = {}) => {
        return stocks.filter((s) => {
          if (where.xAccountId && s.xAccountId !== where.xAccountId) return false;
          if (where.isPosted !== undefined && s.isPosted !== where.isPosted) return false;
          return true;
        }).length;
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
        // Enforce unique idempotencyKey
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
      // Force fallback to Prisma transaction-based claiming in mock environment
      throw new Error("MOCK_FALLBACK_TO_TRANSACTION");
    },
    $transaction: async (cb: any) => (typeof cb === "function" ? cb(mockPrisma) : Promise.all(cb)),
    _dump: () => ({ users, accounts, stocks, jobs, logs }),
  };

  return mockPrisma;
}

describe("【X-Driver／Phase 8-2】Auto-Threads機能移植・複数アカウント運用・日次スケジュール総合検証", () => {
  let prisma: any;
  let user1: any;
  let user2: any;
  let accountA: any; // User1, Active, NormalPostEnabled: true
  let accountB: any; // User1, Active, NormalPostEnabled: true
  let accountC: any; // User2, Active, NormalPostEnabled: false (Stop state)

  beforeEach(async () => {
    prisma = createMockPrisma();

    user1 = await prisma.user.create({
      data: { id: "user_owner_001", name: "Master Owner", email: "master@toolking.jp" },
    });
    user2 = await prisma.user.create({
      data: { id: "user_other_002", name: "Other User", email: "other@example.com" },
    });

    // Account A: Owner's Primary Account (@alpha_owner)
    accountA = await prisma.xAccount.create({
      data: {
        id: "acc_alpha_id",
        userId: user1.id,
        handle: "alpha_owner",
        apiKey: "k1",
        apiSecret: "s1",
        accessToken: "t1",
        accessSecret: "as1",
        isActive: true,
        normalPostEnabled: true,
        normalPostOrder: "SEQUENTIAL",
        normalPostFluctuation: 0,
        normalPostReplyDelay: 3,
        scheduleSlots: JSON.stringify([
          { id: "slot_a_09", time: "09:00", postType: "NORMAL_POST", isEnabled: true },
          { id: "slot_a_12", time: "12:00", postType: "NORMAL_POST", isEnabled: true },
          { id: "slot_a_20", time: "20:00", postType: "NORMAL_POST", isEnabled: true },
        ]),
      },
    });

    // Account B: Owner's Secondary Account (@beta_sub)
    accountB = await prisma.xAccount.create({
      data: {
        id: "acc_beta_id",
        userId: user1.id,
        handle: "beta_sub",
        isActive: true,
        normalPostEnabled: true,
        normalPostOrder: "RANDOM",
        normalPostFluctuation: 0,
        normalPostReplyDelay: 5,
        scheduleSlots: JSON.stringify([
          { id: "slot_b_09", time: "09:00", postType: "NORMAL_POST", isEnabled: true }, // Same hour 09:00 as Account A
          { id: "slot_b_21", time: "21:00", postType: "NORMAL_POST", isEnabled: true },
        ]),
      },
    });

    // Account C: Another User's Account (@gamma_disabled) - normalPostEnabled is FALSE
    accountC = await prisma.xAccount.create({
      data: {
        id: "acc_gamma_id",
        userId: user2.id,
        handle: "gamma_disabled",
        isActive: true,
        normalPostEnabled: false, // Stopped
        scheduleSlots: JSON.stringify([
          { id: "slot_c_12", time: "12:00", postType: "NORMAL_POST", isEnabled: true },
        ]),
      },
    });
  });

  // 1. CSV 50件インポート・重複排除・4列パース
  test("1. CSV 50件取り込み: 4列パース・ヘッダ自動スキップ・重複排除・アカウント完全紐付け", async () => {
    let csvContent = "本文,メディアURL,返信本文,返信メディアURL\n";
    for (let i = 1; i <= 48; i++) {
      csvContent += `"メイン投稿文 #${i} 【自動投稿】","https://cdn.example.com/img_${i}.jpg","↳ プロモ返信 #${i} 詳細はこちら","https://cdn.example.com/reply_${i}.jpg"\n`;
    }
    // Add intentional duplicates and empty row
    csvContent += `"メイン投稿文 #1 【自動投稿】","","",""\n`; // Duplicate of #1
    csvContent += `"   "\n`; // Empty line
    csvContent += `"メイン投稿文 #49 【自動投稿】","","",""\n`;

    const { rows, skippedEmptyOrHeaderCount } = parseStockCsvString(csvContent);
    assert.strictEqual(rows.length, 50, "Total valid rows parsed should be 50");
    assert.strictEqual(skippedEmptyOrHeaderCount, 2, "Header row and empty row should be skipped");

    // Import into Account A
    const resA = await importNormalPostStocks({ xAccountId: accountA.id, stocks: rows }, prisma);
    assert.strictEqual(resA.success, true);
    assert.strictEqual(resA.insertedCount, 49, "49 unique stocks inserted into Account A (1 duplicate skipped)");
    assert.strictEqual(resA.skippedDuplicateCount, 1);

    // Verify all inserted stocks belong strictly to Account A
    const dbStocksA = await prisma.normalPostStock.findMany({ where: { xAccountId: accountA.id } });
    assert.strictEqual(dbStocksA.length, 49);
    for (const s of dbStocksA) {
      assert.strictEqual(s.xAccountId, accountA.id);
      assert.strictEqual(s.isPosted, false);
    }

    // Re-importing same batch must result in 0 inserted (All duplicate rejected)
    const resDup = await importNormalPostStocks({ xAccountId: accountA.id, stocks: rows }, prisma);
    assert.strictEqual(resDup.insertedCount, 0, "Second import of same content must insert 0");
    assert.strictEqual(resDup.skippedDuplicateCount, 50, "All 50 rows must be flagged as duplicates");
  });

  // 2. 複数アカウントの完全分離（所有権チェック・データ隔離）
  test("2. 複数アカウント完全分離: アカウントAのストックをBから参照・編集・削除不可", async () => {
    const stockA = await prisma.normalPostStock.create({
      data: {
        xAccountId: accountA.id,
        content: "Account A Private Stock Content",
        isPosted: false,
      },
    });

    const stockB = await prisma.normalPostStock.create({
      data: {
        xAccountId: accountB.id,
        content: "Account B Private Stock Content",
        isPosted: false,
      },
    });

    // Query stocks for Account A: Must NOT contain stockB
    const stocksForA = await prisma.normalPostStock.findMany({ where: { xAccountId: accountA.id } });
    assert.strictEqual(stocksForA.length, 1);
    assert.strictEqual(stocksForA[0].id, stockA.id);

    // Query stocks for Account B: Must NOT contain stockA
    const stocksForB = await prisma.normalPostStock.findMany({ where: { xAccountId: accountB.id } });
    assert.strictEqual(stocksForB.length, 1);
    assert.strictEqual(stocksForB[0].id, stockB.id);

    // Attempt to delete stockA using Account B id: Must delete 0 items
    const deleteAttempt = await prisma.normalPostStock.deleteMany({
      where: { id: stockA.id, xAccountId: accountB.id },
    });
    assert.strictEqual(deleteAttempt.count, 0, "Cannot delete Account A's stock with Account B scope");

    // Stock A must still exist unharmed
    const stockAStillExists = await prisma.normalPostStock.findFirst({ where: { id: stockA.id } });
    assert.ok(stockAStillExists);
  });

  // 3. ストック編集（PUT）と個別削除（DELETE）
  test("3. ストック個別編集・削除: 本文更新・ツリー返信更新・個別削除が正確に動作", async () => {
    const stock = await prisma.normalPostStock.create({
      data: {
        xAccountId: accountA.id,
        content: "Original Content",
        replyContent: "Original Reply",
        isPosted: false,
      },
    });

    const updated = await prisma.normalPostStock.update({
      where: { id: stock.id },
      data: {
        content: "Edited Content for X-Driver",
        replyContent: "Edited Promo Reply Link",
      },
    });
    assert.strictEqual(updated.content, "Edited Content for X-Driver");
    assert.strictEqual(updated.replyContent, "Edited Promo Reply Link");

    const delRes = await prisma.normalPostStock.deleteMany({
      where: { id: stock.id, xAccountId: accountA.id },
    });
    assert.strictEqual(delRes.count, 1);

    const check = await prisma.normalPostStock.findFirst({ where: { id: stock.id } });
    assert.strictEqual(check, null);
  });

  // 4. 日次スケジュールJob一括生成 & アカウント別設定反映
  test("4. 日次スケジュールJob生成: アカウントA(3枠)のJob生成、停止中アカウントC(0枠)の安全除外", async () => {
    // Populate stocks for Account A (5 stocks)
    for (let i = 1; i <= 5; i++) {
      await prisma.normalPostStock.create({
        data: {
          xAccountId: accountA.id,
          content: `Stock Item #${i} for Account A`,
          isPosted: false,
        },
      });
    }

    const testNow = new Date("2026-11-09T00:00:00Z"); // 2026-11-09 09:00 JST
    const coordRes = await coordinateAllActiveAccounts(
      {
        daysAhead: 1,
        now: testNow,
      },
      prisma
    );

    // Account A: 3 slots scheduled
    // Account B: 0 stocks available -> skipped
    // Account C: normalPostEnabled: false -> excluded from query
    assert.strictEqual(coordRes.processedAccounts, 2, "Account A and Account B processed");
    assert.strictEqual(coordRes.totalSlotsScheduled, 3, "Account A scheduled 3 jobs");

    const jobsA = await prisma.postJob.findMany({ where: { xAccountId: accountA.id } });
    assert.strictEqual(jobsA.length, 3);
    for (const j of jobsA) {
      assert.strictEqual(j.jobType, "NORMAL_POST");
      assert.strictEqual(j.status, "PENDING");
      assert.ok(j.idempotencyKey.includes("acc_alpha_id"));
      assert.ok(j.payload.content.startsWith("Stock Item #"));
    }

    // Account C must have 0 jobs
    const jobsC = await prisma.postJob.findMany({ where: { xAccountId: accountC.id } });
    assert.strictEqual(jobsC.length, 0, "Stopped account C must have 0 jobs generated");
  });

  // 5. Cron二重起動（冪等性）の検証
  test("5. Cron二重起動の完全冪等性: 連続実行しても2回目は全スロットがスキップされ重複Jobゼロ", async () => {
    for (let i = 1; i <= 5; i++) {
      await prisma.normalPostStock.create({
        data: {
          xAccountId: accountA.id,
          content: `Stock Item #${i} for Idempotency Test`,
          isPosted: false,
        },
      });
    }

    const testNow = new Date("2026-11-09T00:00:00Z");

    // First Cron run
    const run1 = await coordinateAllActiveAccounts({ daysAhead: 1, now: testNow }, prisma);
    assert.strictEqual(run1.totalSlotsScheduled, 3, "First run schedules 3 jobs");

    // Second Cron run (same day, immediate retry)
    const run2 = await coordinateAllActiveAccounts({ daysAhead: 1, now: testNow }, prisma);
    assert.strictEqual(run2.totalSlotsScheduled, 0, "Second run must schedule 0 new jobs");
    assert.strictEqual(run2.totalSlotsSkipped, 5, "All slots across accounts must be skipped (3 already exists + 2 no stock)");

    // Total jobs in DB must remain exactly 3
    const totalJobs = await prisma.postJob.findMany({ where: { xAccountId: accountA.id } });
    assert.strictEqual(totalJobs.length, 3, "No duplicate jobs created in DB");
  });

  // 6. 同一時刻枠を持つ複数アカウントの独立同時実行
  test("6. 同一時刻の複数アカウント: Account AとBが同じ09:00 JST枠を持っていても競合せず両方生成", async () => {
    await prisma.normalPostStock.create({
      data: { xAccountId: accountA.id, content: "Account A 09:00 Tweet", isPosted: false },
    });
    await prisma.normalPostStock.create({
      data: { xAccountId: accountB.id, content: "Account B 09:00 Tweet", isPosted: false },
    });

    const runA = await coordinateDailySchedule(
      {
        xAccountId: accountA.id,
        jstDateStringYmd: "2026-11-10",
        slots: [{ id: "slot_09", time: "09:00", postType: "NORMAL_POST", isEnabled: true }],
      },
      prisma
    );
    assert.strictEqual(runA.scheduledCount, 1);

    const runB = await coordinateDailySchedule(
      {
        xAccountId: accountB.id,
        jstDateStringYmd: "2026-11-10",
        slots: [{ id: "slot_09", time: "09:00", postType: "NORMAL_POST", isEnabled: true }],
      },
      prisma
    );
    assert.strictEqual(runB.scheduledCount, 1);

    const jobA = await prisma.postJob.findFirst({ where: { xAccountId: accountA.id } });
    const jobB = await prisma.postJob.findFirst({ where: { xAccountId: accountB.id } });
    assert.ok(jobA);
    assert.ok(jobB);
    assert.notStrictEqual(jobA.id, jobB.id);
    assert.strictEqual(jobA.payload.content, "Account A 09:00 Tweet");
    assert.strictEqual(jobB.payload.content, "Account B 09:00 Tweet");
  });

  // 7. ストック枯渇時の安全スキップ
  test("7. ストック枯渇時: NO_UNPOSTED_STOCK_AVAILABLE で安全スキップしエラー例外を発生させない", async () => {
    const run = await coordinateDailySchedule(
      {
        xAccountId: accountA.id,
        jstDateStringYmd: "2026-11-11",
        slots: [{ id: "slot_test", time: "12:00", postType: "NORMAL_POST", isEnabled: true }],
      },
      prisma
    );

    assert.strictEqual(run.scheduledCount, 0);
    assert.strictEqual(run.skippedCount, 1);
    assert.strictEqual(run.results[0].status, "FAILED");
    assert.strictEqual(run.results[0].reason, "NO_UNPOSTED_STOCK_AVAILABLE");
  });

  // 8. モックWorkerによる通常投稿実行 & ストック消費 & ツリー返信連動
  test("8. Worker自動投稿実証: モックAdapterでJob実行 -> COMPLETED -> Stock isPosted更新", async () => {
    const stock = await prisma.normalPostStock.create({
      data: {
        xAccountId: accountA.id,
        content: "Main Post Content for Worker Test",
        replyContent: "↳ Tree Auto Reply Promo",
        isPosted: false,
      },
    });

    const enq = await enqueueNormalPost(
      {
        xAccountId: accountA.id,
        scheduledAt: new Date(Date.now() - 5000), // Due in the past
      },
      prisma
    );
    assert.strictEqual(enq.success, true);
    assert.ok(enq.job);

    let postCallCount = 0;
    const mockPoster: TwitterPosterAdapter = {
      postTweet: async (params) => {
        postCallCount++;
        return { success: true, tweetId: `mock_tweet_${Date.now()}` };
      },
    };

    const workerResult = await runJobWorkerCycle(
      {
        maxJobsToProcess: 10,
        timeLimitMs: 5000,
        now: new Date(),
        posterAdapter: mockPoster,
      },
      prisma
    );

    assert.strictEqual(workerResult.successCount, 1, "Job should be processed successfully");
    assert.strictEqual(postCallCount, 1, "Mock postTweet called once");

    const finishedJob = await prisma.postJob.findUnique({ where: { id: enq.job.id } });
    assert.strictEqual(finishedJob.status, "COMPLETED");
    assert.ok(finishedJob.publishedTweetId);

    const updatedStock = await prisma.normalPostStock.findFirst({ where: { id: stock.id } });
    assert.strictEqual(updatedStock.isPosted, true, "Stock must be marked as posted");
  });
});
