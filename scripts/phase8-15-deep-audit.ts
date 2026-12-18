import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import { prisma } from '../src/lib/prisma';
import { isXDispatchEnabled } from '../src/lib/safetySwitch';

async function main() {
  console.log('=== [Phase 8-15] Deep Audit of DB, Cron, and Queue Status ===\n');

  // 1. All pending jobs across the entire database
  const allPendingJobs = await prisma.postJob.findMany({
    where: { status: 'PENDING' },
    select: {
      id: true,
      xAccountId: true,
      jobType: true,
      status: true,
      scheduledAt: true,
      idempotencyKey: true,
      sourceStockId: true,
      payload: true,
    },
    orderBy: { scheduledAt: 'asc' },
  });

  console.log(`Total PENDING jobs in entire DB: ${allPendingJobs.length}`);
  for (const j of allPendingJobs) {
    console.log(`- Job ${j.id}: account=${j.xAccountId}, type=${j.jobType}, scheduledAt=${j.scheduledAt.toISOString()}, key=${j.idempotencyKey}`);
  }

  // 2. Check for @yamadam0001 jobs
  const yamadaJobs = await prisma.postJob.findMany({
    where: { xAccountId: '5d53402c-8636-4515-987d-e93d19a38824' },
    select: { id: true, jobType: true, status: true, scheduledAt: true }
  });
  console.log(`\nJobs for @yamadam0001 (should be 0 pending): ${yamadaJobs.filter(j => j.status === 'PENDING').length} pending (total: ${yamadaJobs.length})`);

  // 3. Check for any QUOTE_POST jobs in DB
  const quoteJobs = await prisma.postJob.findMany({
    where: { jobType: 'QUOTE_POST' },
    select: { id: true, xAccountId: true, jobType: true, status: true, scheduledAt: true }
  });
  console.log(`\nQuote post jobs in DB (should have 0 pending): ${quoteJobs.filter(j => j.status === 'PENDING').length} pending (total: ${quoteJobs.length})`);

  // 4. Target Account @iroiro0029 config & scheduleSlots
  const targetId = '8bdb8ad0-8eed-44ba-b8c9-042615e5608c';
  const targetAcc = await prisma.xAccount.findUnique({
    where: { id: targetId },
    select: {
      id: true,
      handle: true,
      isActive: true,
      normalPostEnabled: true,
      scheduleSlots: true,
      normalPostOrder: true,
      normalPostInterval: true,
      normalPostFluctuation: true,
      dailyPostCount: true,
      dailyApiLimit: true,
    }
  });
  console.log(`\nTarget account config:`);
  console.log(JSON.stringify(targetAcc, null, 2));

  // 5. Oldest unposted stock for @iroiro0029 (FIFO candidate)
  const oldestStocks = await prisma.normalPostStock.findMany({
    where: { xAccountId: targetId, isPosted: false },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: 5,
    select: { id: true, content: true, isPosted: true, createdAt: true }
  });
  console.log(`\nOldest unposted stocks (top 5 by createdAt asc, id asc):`);
  console.log(JSON.stringify(oldestStocks, null, 2));

  // 6. Global switch
  console.log(`\nGlobal dispatch switch: isXDispatchEnabled() = ${isXDispatchEnabled()}`);
}

main().catch(console.error).finally(() => prisma.$disconnect());
