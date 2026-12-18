import * as dotenv from 'dotenv';
const parsed = dotenv.config({ path: '.env.supabase.backup', override: true });
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient({
  datasources: {
    db: {
      url: process.env.DATABASE_URL
    }
  }
});

async function main() {
  console.log('--- Benchmarking Account Queries (Supabase Production DB) ---');
  
  // 1. Fetch user accounts
  const accounts = await prisma.xAccount.findMany({
    select: { id: true, handle: true, userId: true },
    orderBy: { createdAt: 'asc' }
  });

  console.log('Accounts found:', accounts.map(a => ({ id: a.id, handle: a.handle })));
  if (accounts.length === 0) {
    console.log('No accounts found');
    return;
  }

  const userId = accounts[0].userId;

  // 2. Measure current findMany with full stocks include (Current Dashboard page.tsx query)
  console.log('\n[1] Current Approach: Full findMany with all stocks for all accounts:');
  const runs = 5;
  const currentTimes: number[] = [];
  let totalStockCount = 0;

  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    const result = await prisma.xAccount.findMany({
      where: { userId: userId },
      include: {
        targetAccounts: true,
        normalPostStocks: {
          select: { id: true, isPosted: true, createdAt: true },
          orderBy: { createdAt: 'asc' }
        },
        postJobs: {
          where: { status: 'PENDING' },
          orderBy: { scheduledAt: 'asc' },
          take: 1
        },
        postLogs: { take: 5, orderBy: { createdAt: 'desc' } }
      }
    });
    const t1 = performance.now();
    currentTimes.push(t1 - t0);
    if (i === 0) {
      totalStockCount = result.reduce((sum, a) => sum + a.normalPostStocks.length, 0);
    }
  }

  const avgCurrent = currentTimes.reduce((a, b) => a + b, 0) / runs;
  console.log(`Current DB query avg: ${avgCurrent.toFixed(1)} ms (total stocks transferred: ${totalStockCount})`);
  console.log(`Individual runs: ${currentTimes.map(t => t.toFixed(1) + 'ms').join(', ')}`);

  // 3. Measure optimized targeted query for single account summary (Targeted approach)
  console.log('\n[2] Optimized Approach: Single account summary with DB count & parallel queries:');
  const targetAccountId = accounts[0].id;
  const optTimes: number[] = [];

  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    // Parallel fetch: account info, unposted count, posted count, next job
    const [account, unpostedCount, postedCount, nextJob] = await Promise.all([
      prisma.xAccount.findUnique({
        where: { id: targetAccountId },
        select: {
          id: true,
          handle: true,
          isActive: true,
          normalPostEnabled: true,
          apiKey: true,
          dailyPostCount: true,
          dailyApiLimit: true,
          autoReplyEnabled: true,
          _count: {
            select: { targetAccounts: true }
          }
        }
      }),
      prisma.normalPostStock.count({
        where: { xAccountId: targetAccountId, isPosted: false }
      }),
      prisma.normalPostStock.count({
        where: { xAccountId: targetAccountId, isPosted: true }
      }),
      prisma.postJob.findFirst({
        where: { xAccountId: targetAccountId, status: 'PENDING' },
        orderBy: { scheduledAt: 'asc' },
        select: { id: true, scheduledAt: true, status: true }
      })
    ]);
    const t1 = performance.now();
    optTimes.push(t1 - t0);
  }

  const avgOpt = optTimes.reduce((a, b) => a + b, 0) / runs;
  console.log(`Optimized DB query avg: ${avgOpt.toFixed(1)} ms`);
  console.log(`Individual runs: ${optTimes.map(t => t.toFixed(1) + 'ms').join(', ')}`);
  console.log(`Speedup factor: ${(avgCurrent / avgOpt).toFixed(2)}x faster DB query`);
}

main()
  .catch(console.error)
  .finally(async () => {
    await prisma.$disconnect();
  });
