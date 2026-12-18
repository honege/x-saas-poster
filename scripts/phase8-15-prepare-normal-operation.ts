import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import { prisma } from '../src/lib/prisma';
import { coordinateDailySchedule } from '../src/lib/queue/scheduleCoordinator';
import { isXDispatchEnabled } from '../src/lib/safetySwitch';

async function main() {
  console.log('=== [Phase 8-15] Preparing Normal Operation & Queue Hygiene ===\n');

  const targetAccountId = '8bdb8ad0-8eed-44ba-b8c9-042615e5608c';
  const yamadaAccountId = '5d53402c-8636-4515-987d-e93d19a38824';

  // 1. Cancel/Fail all past stale jobs for @yamadam0001
  const yamadaStaleJobs = await prisma.postJob.updateMany({
    where: {
      xAccountId: yamadaAccountId,
      status: 'PENDING',
    },
    data: {
      status: 'FAILED',
      errorCode: 'EXPIRED_STALE_JOB',
      errorMessage: '過去の未実行Jobのため安全停止クリーンアップ',
    },
  });
  console.log(`1. Cleaned up @yamadam0001 stale jobs: ${yamadaStaleJobs.count} marked as FAILED`);

  // 2. Cancel/Fail past stale jobs for @iroiro0029 (scheduled before now)
  const now = new Date();
  const iroiroStaleJobs = await prisma.postJob.updateMany({
    where: {
      xAccountId: targetAccountId,
      status: 'PENDING',
      scheduledAt: { lt: now },
    },
    data: {
      status: 'FAILED',
      errorCode: 'EXPIRED_STALE_JOB',
      errorMessage: '予約時刻超過による自動スキップ',
    },
  });
  console.log(`2. Cleaned up @iroiro0029 past jobs: ${iroiroStaleJobs.count} marked as FAILED`);

  // 3. Configure @iroiro0029 schedule slots: 08:00, 12:00, 18:00, 22:00 (ALL NORMAL_POST)
  const targetSlots = [
    { id: 'slot-1', time: '08:00', postType: 'NORMAL_POST', isEnabled: true },
    { id: 'slot-2', time: '12:00', postType: 'NORMAL_POST', isEnabled: true },
    { id: 'slot-3', time: '18:00', postType: 'NORMAL_POST', isEnabled: true },
    { id: 'slot-4', time: '22:00', postType: 'NORMAL_POST', isEnabled: true },
  ];

  await prisma.xAccount.update({
    where: { id: targetAccountId },
    data: {
      scheduleSlots: JSON.stringify(targetSlots),
      normalPostOrder: 'SEQUENTIAL',
      normalPostFluctuation: 15,
      autoReplyEnabled: false,
      normalPostEnabled: true,
      isActive: true,
    },
  });
  console.log('3. Updated @iroiro0029 scheduleSlots to 4 NORMAL_POST slots (08:00, 12:00, 18:00, 22:00 JST), order=SEQUENTIAL');

  // 4. Generate tomorrow jobs (2026-11-17) for @iroiro0029
  // Tomorrow date string in JST
  const jstTomorrowYmd = '2026-11-17';
  const coordResult = await coordinateDailySchedule(
    {
      xAccountId: targetAccountId,
      jstDateStringYmd: jstTomorrowYmd,
      slots: targetSlots as any,
      fluctuationMinutes: 15,
      recoveryWindowMinutes: 60,
      now: new Date(),
    },
    prisma
  );

  console.log(`4. Schedule coordination for ${jstTomorrowYmd}:`);
  console.log(`   - Scheduled count: ${coordResult.scheduledCount}`);
  console.log(`   - Skipped count: ${coordResult.skippedCount}`);
  for (const r of coordResult.results) {
    console.log(`   * Slot ${r.slotId} (${r.timeJst} JST): ${r.status} ${r.jobId ? `(Job: ${r.jobId})` : ''} ${r.reason || ''}`);
  }

  // 5. Inspect the generated upcoming jobs
  const upcomingJobs = await prisma.postJob.findMany({
    where: {
      xAccountId: targetAccountId,
      status: 'PENDING',
    },
    orderBy: { scheduledAt: 'asc' },
    select: {
      id: true,
      jobType: true,
      scheduledAt: true,
      idempotencyKey: true,
      sourceStockId: true,
      payload: true,
    },
  });

  console.log(`\n5. Currently PENDING upcoming jobs for @iroiro0029: ${upcomingJobs.length}`);
  for (let i = 0; i < upcomingJobs.length; i++) {
    const j = upcomingJobs[i];
    const payload = j.payload as any;
    console.log(`   #${i + 1}: Job ${j.id}`);
    console.log(`       Type: ${j.jobType}`);
    console.log(`       ScheduledAt: ${j.scheduledAt.toISOString()}`);
    console.log(`       Stock ID: ${j.sourceStockId}`);
    console.log(`       Text: ${payload?.content}`);
    console.log(`       Key: ${j.idempotencyKey}`);
  }

  // 6. Verify zero stale/past jobs remain
  const remainingStale = await prisma.postJob.count({
    where: {
      status: 'PENDING',
      scheduledAt: { lt: new Date() },
    },
  });
  console.log(`\n6. Remaining past stale jobs in entire DB: ${remainingStale} (must be 0)`);

  // 7. Global safety switch check
  console.log(`7. Global safety switch isXDispatchEnabled(): ${isXDispatchEnabled()} (must be false)`);

  console.log('\n=== Normal Operation Preparation Completed Successfully ===');
}

main().catch(console.error).finally(() => prisma.$disconnect());
