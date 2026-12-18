import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import { prisma } from '../src/lib/prisma';

async function main() {
  const accounts = await prisma.xAccount.findMany();
  for (const acc of accounts) {
    console.log(`\n================ Account: ${acc.handle} (${acc.id}) ================`);
    
    // PostLogs
    const logs = await prisma.postLog.findMany({
      where: { xAccountId: acc.id },
      orderBy: { createdAt: 'desc' },
    });
    console.log(`Total PostLogs: ${logs.length}`);
    for (const l of logs) {
      console.log('PostLog:', {
        id: l.id,
        postType: l.postType,
        status: l.status,
        newPostId: l.newPostId,
        createdAt: l.createdAt,
        replyContent: l.replyContent,
      });
    }

    // Completed PostJobs
    const jobs = await prisma.postJob.findMany({
      where: { xAccountId: acc.id, status: 'COMPLETED' },
      orderBy: { publishedAt: 'desc' },
    });
    console.log(`\nCompleted PostJobs: ${jobs.length}`);
    for (const j of jobs) {
      console.log('PostJob:', {
        id: j.id,
        jobType: j.jobType,
        publishedAt: j.publishedAt,
        sourceStockId: j.sourceStockId,
        idempotencyKey: j.idempotencyKey,
        content: (j.payload as any)?.content?.slice(0, 50),
        mediaUrls: (j.payload as any)?.mediaUrls,
      });
    }

    // Posted NormalPostStock
    const stocks = await prisma.normalPostStock.findMany({
      where: { xAccountId: acc.id, isPosted: true },
      orderBy: { createdAt: 'desc' },
    });
    console.log(`\nPosted Stocks (isPosted=true): ${stocks.length}`);
    for (const s of stocks) {
      console.log('Stock:', {
        id: s.id,
        content: s.content.slice(0, 50),
        mediaUrls: s.mediaUrls,
        createdAt: s.createdAt,
      });
    }
  }
}

main().finally(() => prisma.$disconnect());
