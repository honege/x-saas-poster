import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import { prisma } from '../src/lib/prisma';

async function main() {
  const accounts = await prisma.xAccount.findMany();
  for (const acc of accounts) {
    console.log(`\n=== Testing Timeline Query for ${acc.handle} ===`);

    // Next pending job
    const nextJob = await prisma.postJob.findFirst({
      where: { xAccountId: acc.id, status: 'PENDING' },
      orderBy: { scheduledAt: 'asc' },
    });
    console.log('Next Job:', nextJob ? { id: nextJob.id, scheduledAt: nextJob.scheduledAt } : null);

    // Query real successful posts (excluding mock_tw_ and non-numeric)
    const logs = await prisma.postLog.findMany({
      where: {
        xAccountId: acc.id,
        status: 'SUCCESS',
        newPostId: { not: null },
        NOT: [
          { newPostId: { startsWith: 'mock_' } },
          { id: { in: ['d7b46dc9-cf90-49bb-b59d-ded3fd985ea0', '962f93ed-b34a-4ee2-937f-b7aa5ba65992'] } },
        ],
      },
      orderBy: { createdAt: 'desc' },
    });

    console.log(`Real Successful PostLogs: ${logs.length}`);
    for (const l of logs) {
      const isNumericTweetId = /^\d+$/.test(l.newPostId || '');
      if (!isNumericTweetId) {
        console.warn(`Skipping non-numeric ID: ${l.newPostId}`);
        continue;
      }

      // Find matching job
      const job = await prisma.postJob.findFirst({
        where: {
          xAccountId: acc.id,
          publishedAt: {
            gte: new Date(l.createdAt.getTime() - 15 * 60 * 1000),
            lte: new Date(l.createdAt.getTime() + 15 * 60 * 1000),
          },
        },
      });

      let text = (job?.payload as any)?.content;
      let mediaUrls = (job?.payload as any)?.mediaUrls;

      if (!text && job?.sourceStockId) {
        const stock = await prisma.normalPostStock.findUnique({
          where: { id: job.sourceStockId },
        });
        text = stock?.content;
        mediaUrls = stock?.mediaUrls;
      }

      if (!text && l.replyContent && !l.replyContent.startsWith('slot:')) {
        text = l.replyContent;
      }

      const cleanHandle = acc.handle.replace('@', '');
      const postUrl = `https://x.com/${cleanHandle}/status/${l.newPostId}`;

      console.log('Timeline Item:', {
        id: l.id,
        postId: l.newPostId,
        postUrl,
        postedAt: l.createdAt.toISOString(),
        text: text?.slice(0, 40),
        mediaUrls,
      });
    }
  }
}

main().finally(() => prisma.$disconnect());
