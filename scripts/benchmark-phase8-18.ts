import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import { prisma } from '../src/lib/prisma';
import { coordinateDailySchedule } from '../src/lib/queue/scheduleCoordinator';

async function measureSpeedup() {
  console.log('=== [Phase 8-18] Speedup Verification Measurement ===\n');

  const account = await prisma.xAccount.findFirst({
    where: { handle: { contains: 'iroiro0029' } },
  });
  if (!account) throw new Error('Account not found');
  const accountId = account.id;

  // Measurement 1: DB setting update alone
  const t0 = performance.now();
  await prisma.xAccount.update({
    where: { id: accountId },
    data: { normalPostEnabled: false },
  });
  const t1 = performance.now();
  const dbUpdateOnlyMs = t1 - t0;
  console.log(`1. DB Setting Update (xAccount.update): ${dbUpdateOnlyMs.toFixed(1)} ms`);

  // Measurement 2: Query nextJob & count (the queries done in the API response)
  const t2 = performance.now();
  const [foundJob, jobCount] = await Promise.all([
    prisma.postJob.findFirst({
      where: { xAccountId: accountId, status: 'PENDING' },
      orderBy: { scheduledAt: 'asc' },
      select: { id: true, scheduledAt: true, status: true },
    }),
    prisma.postJob.count({
      where: { xAccountId: accountId, status: 'PENDING' },
    }),
  ]);
  const t3 = performance.now();
  const queryTimeMs = t3 - t2;
  console.log(`2. Status & NextJob query (Promise.all): ${queryTimeMs.toFixed(1)} ms`);

  // Measurement 3: New Decoupled API Response Pipeline (DB update + status query, with coordinateDailySchedule in after())
  const t4 = performance.now();
  await prisma.xAccount.update({
    where: { id: accountId },
    data: { normalPostEnabled: false },
  });
  await Promise.all([
    prisma.postJob.findFirst({
      where: { xAccountId: accountId, status: 'PENDING' },
      orderBy: { scheduledAt: 'asc' },
      select: { id: true, scheduledAt: true, status: true },
    }),
    prisma.postJob.count({
      where: { xAccountId: accountId, status: 'PENDING' },
    }),
  ]);
  const t5 = performance.now();
  const newApiResponseMs = t5 - t4;
  console.log(`3. NEW Decoupled API Response Time: ${newApiResponseMs.toFixed(1)} ms\n`);

  // Measurement 4: Old Synchronous Pipeline (for comparison)
  const todayJst = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Tokyo" });
  const t6 = performance.now();
  await prisma.xAccount.update({
    where: { id: accountId },
    data: { normalPostEnabled: false },
  });
  await coordinateDailySchedule({
    xAccountId: accountId,
    jstDateStringYmd: todayJst,
  });
  await Promise.all([
    prisma.postJob.findFirst({
      where: { xAccountId: accountId, status: 'PENDING' },
      orderBy: { scheduledAt: 'asc' },
      select: { id: true, scheduledAt: true, status: true },
    }),
    prisma.postJob.count({
      where: { xAccountId: accountId, status: 'PENDING' },
    }),
  ]);
  const t7 = performance.now();
  const oldPipelineMs = t7 - t6;
  console.log(`4. OLD Synchronous Pipeline Time: ${oldPipelineMs.toFixed(1)} ms\n`);

  // Ensure account remains OFF
  await prisma.xAccount.update({
    where: { id: accountId },
    data: { normalPostEnabled: false },
  });

  const speedupFactor = oldPipelineMs / newApiResponseMs;
  const reductionMs = oldPipelineMs - newApiResponseMs;

  console.log('=== Performance Comparison Summary ===');
  console.log(`Before (Synchronous blocking): ${oldPipelineMs.toFixed(1)} ms`);
  console.log(`After (Decoupled with background after()): ${newApiResponseMs.toFixed(1)} ms`);
  console.log(`Latency Reduction: -${reductionMs.toFixed(1)} ms (${((reductionMs / oldPipelineMs) * 100).toFixed(1)}% faster)`);
  console.log(`Speedup: ${speedupFactor.toFixed(1)}x faster!`);
}

measureSpeedup()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
