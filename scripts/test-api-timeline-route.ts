import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import { prisma } from '../src/lib/prisma';

async function testTimelineRouteLogic() {
  console.log('Testing Timeline Route Logic against Production Supabase...');
  const accounts = await prisma.xAccount.findMany();

  for (const acc of accounts) {
    console.log(`\n========================================`);
    console.log(`Account: ${acc.handle} (${acc.id})`);

    const nextJob = await prisma.postJob.findFirst({
      where: {
        xAccountId: acc.id,
        status: 'PENDING',
      },
      orderBy: { scheduledAt: 'asc' },
      select: {
        id: true,
        scheduledAt: true,
        jobType: true,
      },
    });

    console.log('Next Scheduled Job:', nextJob);

    const mockPostLogIds = [
      'd7b46dc9-cf90-49bb-b59d-ded3fd985ea0',
      '962f93ed-b34a-4ee2-937f-b7aa5ba65992',
    ];

    const whereClause = {
      xAccountId: acc.id,
      status: 'SUCCESS',
      newPostId: { not: null },
      NOT: [
        { newPostId: { startsWith: 'mock_' } },
        { id: { in: mockPostLogIds } },
      ],
    };

    const candidateLogs = await prisma.postLog.findMany({
      where: whereClause,
      orderBy: { createdAt: 'desc' },
      take: 10,
    });

    const totalCount = await prisma.postLog.count({ where: whereClause });
    console.log(`Total real posts in DB: ${totalCount}`);

    const cleanHandle = acc.handle.replace(/^@/, '');

    for (const log of candidateLogs) {
      const postId = log.newPostId || '';
      if (!/^\d+$/.test(postId)) {
        console.log(`[FILTERED] Skipped non-numeric ID: ${postId}`);
        continue;
      }

      let job = await prisma.postJob.findFirst({
        where: {
          xAccountId: acc.id,
          publishedTweetId: postId,
        },
      });

      if (!job) {
        job = await prisma.postJob.findFirst({
          where: {
            xAccountId: acc.id,
            publishedAt: {
              gte: new Date(log.createdAt.getTime() - 15 * 60 * 1000),
              lte: new Date(log.createdAt.getTime() + 15 * 60 * 1000),
            },
          },
        });
      }

      let content = (job?.payload as any)?.content;
      let rawMediaUrls = (job?.payload as any)?.mediaUrls;

      if (!content && job?.sourceStockId) {
        const stock = await prisma.normalPostStock.findUnique({
          where: { id: job.sourceStockId },
        });
        if (stock) {
          content = stock.content;
          if (!rawMediaUrls) rawMediaUrls = stock.mediaUrls;
        }
      }

      if (!content && log.replyContent && !log.replyContent.startsWith('slot:')) {
        content = log.replyContent;
      }

      console.log({
        logId: log.id,
        tweetId: postId,
        url: `https://x.com/${cleanHandle}/status/${postId}`,
        contentPreview: content?.slice(0, 35),
        postedAt: log.createdAt.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' }),
        media: rawMediaUrls || 'none',
      });
    }
  }
}

testTimelineRouteLogic()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
