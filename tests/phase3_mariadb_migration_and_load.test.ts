/**
 * Phase 3 Isolated MariaDB 10.11 Integration, Safety, & Scale Benchmark Suite
 * Runs strictly against isolated local MariaDB (DATABASE_URL_BENCH) with 100% mocked X API / LINE.
 * ZERO production DB access, ZERO real X posts, ZERO paid API calls.
 */

import assert from "node:assert/strict";
import { PrismaClient, JobStatus, JobType } from "@prisma/client";
import { runJobWorkerCycle, TwitterPosterAdapter } from "../src/lib/queue/workerService";
import { claimDueJobs, createPostJob } from "../src/lib/queue/jobQueueService";
import { coordinateAllActiveAccounts } from "../src/lib/queue/scheduleCoordinator";
import { encryptSecret, decryptSecret } from "../src/lib/crypto";

const BENCH_DB_URL = process.env.DATABASE_URL;
if (!BENCH_DB_URL || !BENCH_DB_URL.includes("127.0.0.1:3316")) {
  throw new Error("Refusing to run benchmark against non-local isolated MariaDB URL.");
}

async function createInstrumentedPrisma() {
  const queryEvents: Array<{ query: string; duration: number }> = [];
  const prisma = new PrismaClient({
    datasources: { db: { url: BENCH_DB_URL } },
    log: [{ emit: "event", level: "query" }],
  });
  prisma.$on("query", (e: any) => {
    queryEvents.push({ query: e.query, duration: e.duration });
  });
  return { prisma, queryEvents };
}

async function seedSyntheticAccounts(
  prisma: PrismaClient,
  count: number,
  normalPostEnabled: boolean,
  withDueJobsCount: number
) {
  // Clean DB in reverse FK order
  await prisma.postLog.deleteMany();
  await prisma.postJob.deleteMany();
  await prisma.normalPostStock.deleteMany();
  await prisma.targetTweetStock.deleteMany();
  await prisma.targetAccount.deleteMany();
  await prisma.commentStock.deleteMany();
  await prisma.xAccount.deleteMany();
  await prisma.user.deleteMany();

  const user = await prisma.user.create({
    data: {
      id: "bench-user-1",
      email: "bench@example.local",
      name: "Bench User",
      subscriptionTier: "MASTER",
    },
  });

  const encKey = encryptSecret("mock_api_key_value");
  const encSecret = encryptSecret("mock_api_secret_value");
  const encToken = encryptSecret("mock_access_token_value");
  const encTokenSecret = encryptSecret("mock_access_secret_value");

  const accountIds: string[] = [];
  const now = new Date();

  for (let i = 0; i < count; i++) {
    const acc = await prisma.xAccount.create({
      data: {
        id: `bench-acc-${String(i + 1).padStart(3, "0")}`,
        userId: user.id,
        handle: `@bench_acc_${i + 1}`,
        apiKey: encKey,
        apiSecret: encSecret,
        accessToken: encToken,
        accessSecret: encTokenSecret,
        isActive: true,
        normalPostEnabled,
        autoReplyEnabled: false,
        postingApiProvider: "OFFICIAL",
        normalPostOrder: "SEQUENTIAL",
        scheduleSlots: JSON.stringify([{ time: "12:00", type: "NORMAL_POST", isActive: true }]),
      },
    });
    accountIds.push(acc.id);

    const stock = await prisma.normalPostStock.create({
      data: {
        id: `bench-stock-${String(i + 1).padStart(3, "0")}`,
        xAccountId: acc.id,
        content: `ベンチマーク投稿テスト #${i + 1}`,
        isPosted: false,
      },
    });

    if (i < withDueJobsCount) {
      await createPostJob(
        {
          xAccountId: acc.id,
          jobType: JobType.NORMAL_POST,
          scheduledAt: new Date(now.getTime() - 60 * 1000), // 1 min ago (due now)
          idempotencyKey: `bench-idem-${i + 1}-${Date.now()}`,
          sourceStockId: stock.id,
          payload: {
            xAccountId: acc.id,
            jobType: JobType.NORMAL_POST,
            content: stock.content,
            sourceStockId: stock.id,
          },
        },
        prisma
      );
    }
  }

  return { userId: user.id, accountIds };
}

/**
 * Simulates the legacy unoptimized per-minute pattern (pre-Phase 3):
 * - Always ran releaseStaleJobs UPDATE + claimDueJobs + full active XAccount scan + per-account PostLog scan
 */
async function simulateLegacyIdleMinute(prisma: PrismaClient, now: Date) {
  const staleCutoff = new Date(now.getTime() - 10 * 60 * 1000);
  // 1. Always executed UPDATE even when 0 stale jobs
  await prisma.postJob.updateMany({
    where: { status: JobStatus.PROCESSING, lockedAt: { lte: staleCutoff } },
    data: { status: JobStatus.PENDING, lockedAt: null, workerId: null },
  });
  // 2. Always executed candidate scan
  await prisma.postJob.findMany({
    where: { status: JobStatus.PENDING, scheduledAt: { lte: now } },
    take: 5,
  });
  // 3. Legacy auto-reply fetched ALL active accounts with all columns + N+1 PostLog per account!
  const allAccs = await prisma.xAccount.findMany({
    where: { isActive: true },
  });
  for (const acc of allAccs) {
    await prisma.postLog.findMany({
      where: {
        xAccountId: acc.id,
        postType: "NORMAL_POST",
        status: "SUCCESS",
        replyPosted: false,
      },
    });
  }
}

async function runOptimizedIdleCycle(prisma: PrismaClient, now: Date) {
  // 1. Optimized Worker cycle (O(1) fast exit)
  await runJobWorkerCycle({ now, posterAdapter: { postTweet: async () => ({ success: true, tweetId: "1" }) } }, prisma);
  // 2. Optimized Auto-Reply check (O(1) indexed inverted check)
  await Promise.all([
    prisma.postLog.findMany({
      where: { postType: "NORMAL_POST", status: "SUCCESS", replyPosted: false, replyContent: { not: null } },
      select: { id: true, xAccountId: true },
      take: 50,
    }),
    prisma.xAccount.findMany({
      where: { isActive: true, autoReplyEnabled: true },
      select: { id: true },
    }),
  ]);
}

async function main() {
  const { prisma, queryEvents } = await createInstrumentedPrisma();
  const benchmarkReport: Record<string, any> = {};
  let testsPassed = 0;

  try {
    // =========================================================================
    // PART 1: SCALE LOAD BENCHMARKS (Conditions A, B, C=50, D=100)
    // =========================================================================
    const conditions = [
      { key: "A_8_accounts_OFF_idle", accounts: 8, enabled: false, dueJobs: 0 },
      { key: "B_8_accounts_ON_1_due_each", accounts: 8, enabled: true, dueJobs: 8 },
      { key: "C_50_accounts_OFF_idle", accounts: 50, enabled: false, dueJobs: 0 },
      { key: "D_100_accounts_OFF_idle", accounts: 100, enabled: false, dueJobs: 0 },
    ];

    for (const cond of conditions) {
      await seedSyntheticAccounts(prisma, cond.accounts, cond.enabled, cond.dueJobs);
      const now = new Date();

      if (cond.dueJobs === 0) {
        // Compare Legacy Idle vs Optimized Idle
        queryEvents.length = 0;
        const tLegacy0 = performance.now();
        await simulateLegacyIdleMinute(prisma, now);
        const legacyMs = +(performance.now() - tLegacy0).toFixed(2);
        const legacyQueries = queryEvents.length;

        queryEvents.length = 0;
        const tOpt0 = performance.now();
        await runOptimizedIdleCycle(prisma, now);
        const optMs = +(performance.now() - tOpt0).toFixed(2);
        const optQueries = queryEvents.length;

        benchmarkReport[cond.key] = {
          accounts: cond.accounts,
          legacyQueries,
          optimizedQueries: optQueries,
          queryReductionPct: +(((legacyQueries - optQueries) / legacyQueries) * 100).toFixed(1),
          legacyElapsedMs: legacyMs,
          optimizedElapsedMs: optMs,
          externalApiCalls: 0,
        };
        assert.ok(optQueries <= 4, `Expected O(1) <=4 queries for idle ${cond.key}, got ${optQueries}`);
      } else {
        // Condition B: 8 accounts ON with 8 due jobs processed across 2 worker cycles (maxJobs=5)
        let mockTweetSeq = BigInt("2200000000000000000");
        const mockAdapter: TwitterPosterAdapter = {
          postTweet: async () => {
            mockTweetSeq = mockTweetSeq + BigInt(1);
            return { success: true, tweetId: mockTweetSeq.toString() };
          },
        };
        queryEvents.length = 0;
        const t0 = performance.now();
        const r1 = await runJobWorkerCycle({ maxJobsToProcess: 5, now, posterAdapter: mockAdapter }, prisma);
        const r2 = await runJobWorkerCycle({ maxJobsToProcess: 5, now, posterAdapter: mockAdapter }, prisma);
        const elapsedMs = +(performance.now() - t0).toFixed(2);
        assert.equal(r1.successCount + r2.successCount, 8);
        benchmarkReport[cond.key] = {
          accounts: cond.accounts,
          processedJobs: r1.processedCount + r2.processedCount,
          succeededJobs: r1.successCount + r2.successCount,
          totalQueries: queryEvents.length,
          totalElapsedMs: elapsedMs,
          avgMsPerJob: +(elapsedMs / 8).toFixed(2),
          mockedExternalCalls: 8,
        };
      }
      testsPassed++;
    }

    // =========================================================================
    // PART 2: SAFETY MECHANISM VERIFICATION ON REAL MARIADB 10.11
    // =========================================================================
    // 2.1 Concurrent 2-Worker Atomic Claim (zero double-claim on MariaDB!)
    await seedSyntheticAccounts(prisma, 1, true, 1);
    const now = new Date();
    const [claimA, claimB] = await Promise.all([
      claimDueJobs(5, "worker_concurrent_A", now, prisma),
      claimDueJobs(5, "worker_concurrent_B", now, prisma),
    ]);
    assert.equal(claimA.length + claimB.length, 1, "Concurrent MariaDB claim must never double-claim a job");
    testsPassed++;

    // 2.2 API Failure preserves stock (isPosted stays false!)
    await seedSyntheticAccounts(prisma, 1, true, 1);
    const failRes = await runJobWorkerCycle(
      {
        now,
        posterAdapter: {
          postTweet: async () => ({ success: false, error: { code: "X_API_500", message: "Simulated 500" } }),
        },
      },
      prisma
    );
    assert.equal(failRes.successCount, 0);
    const stockAfterFail = await prisma.normalPostStock.findUnique({ where: { id: "bench-stock-001" } });
    assert.equal(stockAfterFail?.isPosted, false, "Stock must be preserved on API failure");
    testsPassed++;

    // 2.3 Indeterminate outcome (timeout) must NOT auto-resend and preserves stock
    await seedSyntheticAccounts(prisma, 1, true, 1);
    const timeoutRes = await runJobWorkerCycle(
      {
        now,
        posterAdapter: {
          postTweet: async () => {
            const err: any = new Error("ETIMEDOUT");
            err.code = "ETIMEDOUT";
            throw err;
          },
          checkRecentPost: async () => ({ found: false, indeterminate: true }),
        },
      },
      prisma
    );
    assert.equal(timeoutRes.successCount, 0);
    const jobAfterTimeout = await prisma.postJob.findFirst({ where: { xAccountId: "bench-acc-001" } });
    assert.equal(jobAfterTimeout?.status, JobStatus.FAILED, "Indeterminate timeout must halt in FAILED without auto-retry");
    testsPassed++;

    // 2.4 Paused mode (X_API_DISPATCH_ENABLED=false, no mock adapter) blocks all dispatch
    const prevSwitch = process.env.X_API_DISPATCH_ENABLED;
    process.env.X_API_DISPATCH_ENABLED = "false";
    await seedSyntheticAccounts(prisma, 1, true, 1);
    const pausedRes = await runJobWorkerCycle({ now }, prisma);
    assert.equal(pausedRes.processedCount, 0, "Worker must halt when X_API_DISPATCH_ENABLED=false");
    const pendingStillIntact = await prisma.postJob.count({ where: { status: JobStatus.PENDING } });
    assert.equal(pendingStillIntact, 1);
    if (prevSwitch === undefined) delete process.env.X_API_DISPATCH_ENABLED;
    else process.env.X_API_DISPATCH_ENABLED = prevSwitch;
    testsPassed++;

    // 2.5 Expired stale job (>60m overdue) is automatically skipped (EXPIRED_STALE_JOB) and never posted
    await seedSyntheticAccounts(prisma, 1, true, 0);
    await createPostJob(
      {
        xAccountId: "bench-acc-001",
        jobType: JobType.NORMAL_POST,
        scheduledAt: new Date(now.getTime() - 120 * 60 * 1000), // 2 hours ago
        idempotencyKey: `expired-test-${Date.now()}`,
        sourceStockId: "bench-stock-001",
        payload: { xAccountId: "bench-acc-001", jobType: JobType.NORMAL_POST, content: "old", sourceStockId: "bench-stock-001" },
      },
      prisma
    );
    let expiredPostCalls = 0;
    const expRes = await runJobWorkerCycle(
      {
        now,
        posterAdapter: {
          postTweet: async () => {
            expiredPostCalls++;
            return { success: true, tweetId: "999" };
          },
        },
      },
      prisma
    );
    assert.equal(expiredPostCalls, 0, "Expired job must NEVER be posted");
    assert.equal(expRes.skippedCount, 1);
    assert.equal(expRes.jobs[0]?.errorCode, "EXPIRED_STALE_JOB");
    testsPassed++;

    // 2.6 OFF account skipping: coordinateAllActiveAccounts generates 0 jobs when normalPostEnabled=false
    await seedSyntheticAccounts(prisma, 8, false, 0);
    const schedRes = await coordinateAllActiveAccounts({ daysAhead: 1 }, prisma);
    assert.equal(schedRes.totalAccounts, 0, "OFF accounts must not be processed");
    assert.equal(schedRes.totalSlotsScheduled, 0, "OFF accounts must generate 0 jobs");
    const postJobCnt = await prisma.postJob.count();
    assert.equal(postJobCnt, 0);
    testsPassed++;

    // 2.7 AES-256-GCM round-trip verification
    const sampleCipher = encryptSecret("xdriver_roundtrip_test_token");
    assert.ok(sampleCipher.startsWith("enc:v1:"));
    assert.equal(decryptSecret(sampleCipher), "xdriver_roundtrip_test_token");
    testsPassed++;

    console.log(
      JSON.stringify(
        {
          suite: "Phase 3 MariaDB 10.11 Migration, Safety & Scale Benchmarks",
          testsPassed,
          allPassed: true,
          benchmarkReport,
        },
        null,
        2
      )
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("PHASE3_BENCH_FAIL:", err);
  process.exit(1);
});
