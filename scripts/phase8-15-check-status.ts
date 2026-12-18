import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import { prisma } from '../src/lib/prisma';
import { isXDispatchEnabled } from '../src/lib/safetySwitch';

async function main() {
  const targetId = '8bdb8ad0-8eed-44ba-b8c9-042615e5608c';
  const account = await prisma.xAccount.findUnique({
    where: { id: targetId },
    select: {
      id: true,
      handle: true,
      isActive: true,
      normalPostEnabled: true,
      scheduleSlots: true,
      postStartHour: true,
      postEndHour: true,
      normalPostInterval: true,
      normalPostOrder: true,
      normalPostFluctuation: true,
      dailyPostCount: true,
      dailyApiLimit: true,
      updatedAt: true,
    }
  });

  const totalStocks = await prisma.normalPostStock.count({ where: { xAccountId: targetId } });
  const pendingStocks = await prisma.normalPostStock.count({ where: { xAccountId: targetId, isPosted: false } });
  const postedStocks = await prisma.normalPostStock.count({ where: { xAccountId: targetId, isPosted: true } });

  const pendingJobs = await prisma.postJob.findMany({
    where: { xAccountId: targetId, status: 'PENDING' },
    orderBy: { scheduledAt: 'asc' },
    take: 10
  });

  const recentJobs = await prisma.postJob.findMany({
    where: { xAccountId: targetId },
    orderBy: { updatedAt: 'desc' },
    take: 10,
    select: { id: true, jobType: true, status: true, scheduledAt: true, publishedAt: true, errorCode: true, errorMessage: true, updatedAt: true }
  });

  const recentLogs = await prisma.postLog.findMany({
    where: { xAccountId: targetId },
    orderBy: { createdAt: 'desc' },
    take: 10,
    select: { id: true, postType: true, status: true, targetHandle: true, newPostId: true, createdAt: true }
  });

  const otherAccount = await prisma.xAccount.findUnique({
    where: { id: '5d53402c-8636-4515-987d-e93d19a38824' },
    select: { id: true, handle: true, isActive: true, normalPostEnabled: true }
  });

  console.log('=== Account Details ===');
  console.log(JSON.stringify(account, null, 2));
  console.log('\n=== Stock Counts ===');
  console.log({ totalStocks, pendingStocks, postedStocks });
  console.log('\n=== Pending Jobs ===');
  console.log(JSON.stringify(pendingJobs, null, 2));
  console.log('\n=== Recent Jobs ===');
  console.log(JSON.stringify(recentJobs, null, 2));
  console.log('\n=== Recent PostLogs ===');
  console.log(JSON.stringify(recentLogs, null, 2));
  console.log('\n=== Other Account (@yamadam0001) ===');
  console.log(JSON.stringify(otherAccount, null, 2));
  console.log('\n=== Global Safety Switch ===');
  console.log('isXDispatchEnabled():', isXDispatchEnabled());
  console.log('ENV X_API_DISPATCH_ENABLED:', process.env.X_API_DISPATCH_ENABLED);
}

main().catch(console.error).finally(() => prisma.$disconnect());
