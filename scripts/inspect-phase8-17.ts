import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import { prisma } from '../src/lib/prisma';

async function main() {
  console.log('=== Step 1: Account Info ===');
  const account = await prisma.xAccount.findFirst({
    where: { handle: { contains: 'iroiro0029' } },
  });
  console.log(JSON.stringify(account, null, 2));

  if (!account) return;

  console.log('\n=== Step 2: All Posted NormalPostStocks for @iroiro0029 ===');
  const postedStocks = await prisma.normalPostStock.findMany({
    where: { xAccountId: account.id, isPosted: true },
    orderBy: { createdAt: 'asc' },
  });
  console.log(`Found ${postedStocks.length} posted stocks:`);
  for (const s of postedStocks) {
    console.log({
      id: s.id,
      content: s.content.slice(0, 50),
      isPosted: s.isPosted,
      createdAt: s.createdAt,
    });
  }

  console.log('\n=== Step 3: All PostJobs for @iroiro0029 ===');
  const allJobs = await prisma.postJob.findMany({
    where: { xAccountId: account.id },
    orderBy: { scheduledAt: 'asc' },
  });
  console.log(`Total jobs for @iroiro0029: ${allJobs.length}`);
  for (const j of allJobs) {
    console.log({
      id: j.id,
      jobType: j.jobType,
      status: j.status,
      scheduledAt: j.scheduledAt,
      publishedAt: j.publishedAt,
      sourceStockId: j.sourceStockId,
      errorCode: j.errorCode,
      errorMessage: j.errorMessage,
      payloadContent: (j.payload as any)?.content?.slice(0, 40),
    });
  }

  console.log('\n=== Step 4: All PostLogs for @iroiro0029 ===');
  const allLogs = await prisma.postLog.findMany({
    where: { xAccountId: account.id },
    orderBy: { createdAt: 'desc' },
  });
  console.log(`Total logs for @iroiro0029: ${allLogs.length}`);
  for (const l of allLogs) {
    console.log({
      id: l.id,
      postType: l.postType,
      status: l.status,
      newPostId: l.newPostId,
      originalPostId: l.originalPostId,
      targetHandle: l.targetHandle,
      replyContent: l.replyContent?.slice(0, 50),
      createdAt: l.createdAt,
    });
  }
}

main().finally(() => prisma.$disconnect());
