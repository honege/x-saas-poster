import { PrismaClient } from '@prisma/client';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(process.cwd(), '.env.supabase.backup'), override: true });
const prisma = new PrismaClient();

async function main() {
  const handles = ['@tikuwa2025', '@kamysummer', '@mohumohuuu0020'];
  const accounts = await prisma.xAccount.findMany({
    where: { handle: { in: handles } },
    include: {
      postJobs: {
        where: {
          scheduledAt: {
            gte: new Date('2026-11-23T00:00:00Z'),
            lte: new Date('2026-11-26T23:59:59Z'),
          }
        },
        orderBy: { scheduledAt: 'asc' },
      },
      postLogs: {
        where: {
          createdAt: {
            gte: new Date('2026-11-23T00:00:00Z'),
          }
        },
        orderBy: { createdAt: 'asc' },
      },
      normalPostStocks: {
        select: {
          id: true,
          content: true,
          isPosted: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'asc' },
        take: 5,
      }
    }
  });

  console.log('=== PHASE 8-29 TARGET ACCOUNTS DEEP AUDIT ===');
  for (const acc of accounts) {
    console.log('\n==================================================');
    console.log(`ACCOUNT: ${acc.handle} (ID: ${acc.id})`);
    console.log(`normalPostEnabled: ${acc.normalPostEnabled}`);
    console.log(`isActive: ${acc.isActive}`);
    console.log(`postingApiProvider: ${acc.postingApiProvider}`);
    console.log(`hasApiKey: ${Boolean(acc.apiKey)}, hasAccessToken: ${Boolean(acc.accessToken)}`);
    console.log(`dailyPostCount: ${acc.dailyPostCount}, lastPostDate: ${acc.lastPostDate}, dailyApiLimit: ${acc.dailyApiLimit}`);
    console.log(`scheduleSlots: ${acc.scheduleSlots}`);
    console.log(`replyTemplate: ${acc.replyTemplate}`);
    console.log(`normalPostOrder: ${acc.normalPostOrder}, fluctuation: ${acc.normalPostFluctuation}`);
    console.log(`createdAt: ${acc.createdAt.toISOString()}, updatedAt: ${acc.updatedAt.toISOString()}`);

    console.log(`\n--- POST JOBS (Total: ${acc.postJobs.length}) ---`);
    for (const j of acc.postJobs) {
      const scheduledJst = new Date(j.scheduledAt.getTime() + 9 * 3600 * 1000).toISOString().replace('Z', '+09:00');
      const updatedJst = new Date(j.updatedAt.getTime() + 9 * 3600 * 1000).toISOString().replace('Z', '+09:00');
      const createdJst = new Date(j.createdAt.getTime() + 9 * 3600 * 1000).toISOString().replace('Z', '+09:00');
      console.log(`  Job ID: ${j.id}`);
      console.log(`    jobType: ${j.jobType}, status: ${j.status}`);
      console.log(`    scheduledAt (UTC): ${j.scheduledAt.toISOString()} | (JST): ${scheduledJst}`);
      console.log(`    createdAt (JST): ${createdJst} | updatedAt (JST): ${updatedJst}`);
      console.log(`    attemptCount: ${j.attemptCount}`);
      console.log(`    errorCode: ${j.errorCode}`);
      console.log(`    errorMessage: ${j.errorMessage}`);
      console.log(`    targetPostId: ${(j as any).targetPostId}`);
      console.log(`    startedAt: ${(j as any).startedAt?.toISOString() || 'N/A'}, completedAt: ${(j as any).completedAt?.toISOString() || 'N/A'}`);
    }

    console.log(`\n--- POST LOGS (Total: ${acc.postLogs.length}) ---`);
    for (const l of acc.postLogs) {
      const createdJst = new Date(l.createdAt.getTime() + 9 * 3600 * 1000).toISOString().replace('Z', '+09:00');
      console.log(`  Log ID: ${l.id}`);
      console.log(`    postType: ${l.postType}, status: ${l.status}, createdAt (JST): ${createdJst}`);
      console.log(`    newPostId: ${l.newPostId}, originalPostId: ${l.originalPostId}`);
      console.log(`    apiProvider: ${l.apiProvider}, costUsd: ${l.apiCostUsd}`);
      console.log(`    errorCode: ${(l as any).errorCode}, errorMessage: ${(l as any).errorMessage}`);
    }

    console.log(`\n--- STOCK SAMPLE (Unposted count check) ---`);
    const unposted = await prisma.normalPostStock.count({ where: { xAccountId: acc.id, isPosted: false } });
    const posted = await prisma.normalPostStock.count({ where: { xAccountId: acc.id, isPosted: true } });
    console.log(`  Unposted Stocks: ${unposted}, Posted Stocks: ${posted}`);
  }

  await prisma.$disconnect();
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
