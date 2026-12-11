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
      delete: async ({ where }: any) => {
        const idx = accounts.findIndex((a) => a.id === where.id);
        if (idx >= 0) {
          const removed = accounts.splice(idx, 1)[0];
          // Cascade delete stocks, jobs, logs
          for (let i = stocks.length - 1; i >= 0; i--) {
            if (stocks[i].xAccountId === removed.id) stocks.splice(i, 1);
          }
          for (let i = jobs.length - 1; i >= 0; i--) {
            if (jobs[i].xAccountId === removed.id) jobs.splice(i, 1);
          }
          return removed;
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

describe("【X-Driver／Phase 8-3】管理画面一連操作フロー・複数アカウント運用基盤 E2E統合検証", () => {
  let prisma: any;
  let masterUser: any;
  let account1: any; // Primary account (@yamadam0001)
  let account2: any; // Secondary account (@test_sub_02)
  let account3: any; // Tertiary account (@test_sub_03 - STOPPED)

  beforeEach(async () => {
    prisma = createMockPrisma();

    masterUser = await prisma.user.create({
      data: {
        id: "usr_master_2026",
        name: "Master Operator",
        email: "cjp490114@gmail.com",
        subscriptionTier: "MASTER",
      },
    });

    // 1. Account 1: Registered with BYOK encrypted keys
    account1 = await prisma.xAccount.create({
      data: {
        id: "acc_yamadam_id",
        userId: masterUser.id,
        handle: "yamadam0001",
        apiKey: encryptSecret("k_yamada"),
        apiSecret: encryptSecret("s_yamada"),
        accessToken: encryptSecret("t_yamada"),
        accessSecret: encryptSecret("as_yamada"),
        isActive: true,
        normalPostEnabled: true,
        normalPostOrder: "SEQUENTIAL",
        normalPostFluctuation: 10,
        normalPostReplyDelay: 5,
        scheduleSlots: JSON.stringify([
          { id: "slot_y_09", time: "09:00", postType: "NORMAL_POST", isEnabled: true },
          { id: "slot_y_19", time: "19:00", postType: "NORMAL_POST", isEnabled: true },
        ]),
      },
    });

    // 2. Account 2: Added via UI with encrypted keys
    account2 = await prisma.xAccount.create({
      data: {
        id: "acc_sub02_id",
        userId: masterUser.id,
        handle: "test_sub_02",
        apiKey: encryptSecret("k_sub02"),
        apiSecret: encryptSecret("s_sub02"),
        accessToken: encryptSecret("t_sub02"),
        accessSecret: encryptSecret("as_sub02"),
        isActive: true,
        normalPostEnabled: true,
        normalPostOrder: "RANDOM",
        normalPostFluctuation: 15,
        normalPostReplyDelay: 3,
        scheduleSlots: JSON.stringify([
          { id: "slot_s2_12", time: "12:00", postType: "NORMAL_POST", isEnabled: true },
          { id: "slot_s2_22", time: "22:00", postType: "NORMAL_POST", isEnabled: true },
        ]),
      },
    });

    // 3. Account 3: Added but STOPPED (isActive: false)
    account3 = await prisma.xAccount.create({
      data: {
        id: "acc_sub03_id",
        userId: masterUser.id,
        handle: "test_sub_03",
        apiKey: encryptSecret("k_sub03"),
        apiSecret: encryptSecret("s_sub03"),
        accessToken: encryptSecret("t_sub03"),
        accessSecret: encryptSecret("as_sub03"),
        isActive: false, // STOPPED
        normalPostEnabled: true,
        scheduleSlots: JSON.stringify([
          { id: "slot_s3_10", time: "10:00", postType: "NORMAL_POST", isEnabled: true },
        ]),
      },
    });
  });

  // Step 1 ~ 10 フルワークフローシミュレーション
  test("E2Eフルワークフロー: アカウント選択 -> CSV登録 -> ストック編集 -> スケジュール保存 -> 日次Job生成 -> モックWorker -> 投稿済み更新 -> ログ確認", async () => {
    // 1. CSV登録 for Account 1 (3 items with replies)
    const csvA = `本文,メディアURL,返信本文,返信メディアURL
"メイン投稿文 A-1 #AI","https://cdn.example.com/a1.jpg","↳ ツリー返信 A-1",""
"メイン投稿文 A-2 #自動化","","↳ ツリー返信 A-2",""
"メイン投稿文 A-3 #テクノロジー","","",""`;

    const { rows: rowsA } = parseStockCsvString(csvA);
    const impResA = await importNormalPostStocks({ xAccountId: account1.id, stocks: rowsA }, prisma);
    assert.strictEqual(impResA.insertedCount, 3);

    // 2. CSV登録 for Account 2 (2 items)
    const csvB = `本文,メディアURL,返信本文,返信メディアURL
"メイン投稿文 B-1 #日常","","↳ ツリー返信 B-1",""
"メイン投稿文 B-2 #ビジネス","","",""`;

    const { rows: rowsB } = parseStockCsvString(csvB);
    const impResB = await importNormalPostStocks({ xAccountId: account2.id, stocks: rowsB }, prisma);
    assert.strictEqual(impResB.insertedCount, 2);

    // 3. ストック確認 & データ完全分離確認
    const stocksA = await prisma.normalPostStock.findMany({ where: { xAccountId: account1.id } });
    const stocksB = await prisma.normalPostStock.findMany({ where: { xAccountId: account2.id } });
    assert.strictEqual(stocksA.length, 3);
    assert.strictEqual(stocksB.length, 2);
    assert.ok(stocksA.every((s: any) => s.xAccountId === account1.id));
    assert.ok(stocksB.every((s: any) => s.xAccountId === account2.id));

    // 4. ストック編集 (Account 1 の A-1 をインライン編集)
    await prisma.normalPostStock.update({
      where: { id: stocksA[0].id },
      data: { content: "編集済み: メイン投稿文 A-1 #AI #最新情報" },
    });
    const editedStockA = await prisma.normalPostStock.findUnique({ where: { id: stocksA[0].id } });
    assert.strictEqual(editedStockA.content, "編集済み: メイン投稿文 A-1 #AI #最新情報");

    // 5. 日次スケジュールJob生成 (JST 2026-11-10分)
    const coordRes = await coordinateAllActiveAccounts(
      {
        daysAhead: 1,
        now: new Date("2026-11-09T18:00:00Z"), // JST 2026-11-10 03:00 (Cron実行時刻)
      },
      prisma
    );

    // Account 1 (2 slots: 09:00, 19:00) -> 2 jobs scheduled
    // Account 2 (2 slots: 12:00, 22:00) -> 2 jobs scheduled
    // Account 3 (STOPPED: isActive=false) -> 0 jobs scheduled
    assert.strictEqual(coordRes.processedAccounts, 2, "Only active accounts 1 and 2 are processed");
    assert.strictEqual(coordRes.totalSlotsScheduled, 4, "Total 4 jobs scheduled (2 for Acc1, 2 for Acc2)");

    // 6. 予約Job確認 (アカウント混線ゼロの検証)
    const jobsA = await prisma.postJob.findMany({ where: { xAccountId: account1.id } });
    const jobsB = await prisma.postJob.findMany({ where: { xAccountId: account2.id } });
    const jobsC = await prisma.postJob.findMany({ where: { xAccountId: account3.id } });

    assert.strictEqual(jobsA.length, 2);
    assert.strictEqual(jobsB.length, 2);
    assert.strictEqual(jobsC.length, 0, "Stopped Account 3 has exactly 0 jobs");

    // Job A's payload must reference Account 1 stock
    assert.strictEqual(jobsA[0].payload.xAccountId, account1.id);
    assert.strictEqual(jobsB[0].payload.xAccountId, account2.id);

    // 7. モックWorker実行 (外部X API実通信ゼロ)
    let postedTweets: any[] = [];
    const mockPoster: TwitterPosterAdapter = {
      postTweet: async (params) => {
        postedTweets.push(params);
        return { success: true, tweetId: `tw_${Date.now()}_${Math.random().toString(36).substring(2, 6)}` };
      },
    };

    // Make jobs due by setting scheduledAt in past for execution test
    for (const j of jobsA) {
      await prisma.postJob.update({ where: { id: j.id }, data: { scheduledAt: new Date(Date.now() - 5000) } });
    }

    const workerRes = await runJobWorkerCycle(
      {
        maxJobsToProcess: 5,
        timeLimitMs: 5000,
        now: new Date(),
        posterAdapter: mockPoster,
      },
      prisma
    );

    assert.strictEqual(workerRes.successCount, 2, "2 jobs of Account 1 successfully processed");
    assert.strictEqual(postedTweets.length, 2, "Mock poster called exactly twice");

    // 8. 投稿済み状態の更新確認 (isPosted: true)
    const completedJobsA = await prisma.postJob.findMany({
      where: { xAccountId: account1.id, status: "COMPLETED" },
    });
    assert.strictEqual(completedJobsA.length, 2);

    for (const cj of completedJobsA) {
      const st = await prisma.normalPostStock.findUnique({ where: { id: cj.sourceStockId } });
      assert.strictEqual(st.isPosted, true, "Source stock must be transitioned to isPosted=true");
    }

    // 9. 投稿履歴 (PostLog) の確認
    const logsA = await prisma.postLog.findMany({ where: { xAccountId: account1.id } });
    assert.strictEqual(logsA.length, 2, "2 PostLog records created for Account 1");
    for (const l of logsA) {
      assert.strictEqual(l.status, "SUCCESS");
      assert.strictEqual(l.xAccountId, account1.id);
      assert.ok(l.newPostId.startsWith("tw_"));
    }

    // 10. アカウント接続解除 (Account 2 を安全削除)
    await prisma.xAccount.delete({ where: { id: account2.id } });
    const acc2Check = await prisma.xAccount.findUnique({ where: { id: account2.id } });
    assert.strictEqual(acc2Check, null, "Account 2 successfully deleted");

    // Account 1 and its data must remain 100% intact
    const acc1Check = await prisma.xAccount.findUnique({ where: { id: account1.id } });
    assert.ok(acc1Check);
    const stocksACheck = await prisma.normalPostStock.findMany({ where: { xAccountId: account1.id } });
    assert.strictEqual(stocksACheck.length, 3, "Account 1 stocks unharmed");
  });
});
