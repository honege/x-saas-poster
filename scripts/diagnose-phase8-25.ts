import { PrismaClient } from '@prisma/client';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(process.cwd(), '.env.supabase.backup'), override: true });

const prisma = new PrismaClient();

async function main() {
  const accounts = await prisma.xAccount.findMany({
    include: {
      normalPostStocks: {
        select: {
          id: true,
          isPosted: true,
        },
      },
      postJobs: {
        where: {
          createdAt: {
            gte: new Date(new Date().setHours(0, 0, 0, 0) - 24 * 3600 * 1000), // past 48h
          },
        },
        select: {
          id: true,
          jobType: true,
          status: true,
          scheduledAt: true,
          createdAt: true,
          errorCode: true,
          errorMessage: true,
        },
        orderBy: { scheduledAt: 'asc' },
      },
      postLogs: {
        take: 3,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          postType: true,
          status: true,
          originalPostId: true,
          newPostId: true,
          createdAt: true,
          apiProvider: true,
        },
      },
    },
    orderBy: { handle: 'asc' },
  });

  console.log(`=== 8 PRODUCTION ACCOUNTS DIAGNOSTIC ===`);
  const report: any[] = [];

  for (const acc of accounts) {
    let parsedSlots: any[] = [];
    try {
      if (acc.scheduleSlots) {
        parsedSlots = JSON.parse(acc.scheduleSlots);
      }
    } catch (e) {
      // ignore
    }

    const unpostedStocks = acc.normalPostStocks.filter((s) => !s.isPosted);
    const postedStocks = acc.normalPostStocks.filter((s) => s.isPosted);

    const hasApiKey = Boolean(acc.apiKey);
    const hasApiSecret = Boolean(acc.apiSecret);
    const hasAccessToken = Boolean(acc.accessToken);
    const hasAccessSecret = Boolean(acc.accessSecret);
    const hasFullByok = hasApiKey && hasApiSecret && hasAccessToken && hasAccessSecret;

    const normalPostJobs = acc.postJobs.filter((j) => j.jobType === 'NORMAL_POST');
    const pendingJobs = normalPostJobs.filter((j) => (j.status as string) === 'PENDING' || (j.status as string) === 'SCHEDULED' || (j.status as string) === 'QUEUED');
    const nextPendingJob = pendingJobs.length > 0 ? pendingJobs[0].scheduledAt : null;

    report.push({
      handle: acc.handle,
      id: acc.id,
      normalPostEnabled: acc.normalPostEnabled,
      isActive: acc.isActive,
      postingApiProvider: acc.postingApiProvider,
      hasFullByok,
      dailyApiLimit: acc.dailyApiLimit,
      dailyPostCount: acc.dailyPostCount,
      lastPostDate: acc.lastPostDate,
      slotsCount: parsedSlots.length,
      rawScheduleSlots: acc.scheduleSlots,
      rawReplyTemplate: acc.replyTemplate,
      slotsSample: parsedSlots.slice(0, 5),
      unpostedStockCount: unpostedStocks.length,
      postedStockCount: postedStocks.length,
      recentJobsCount: acc.postJobs.length,
      normalPostJobsCount: normalPostJobs.length,
      normalPostJobStatuses: normalPostJobs.map((j) => ({ status: j.status, scheduledAt: j.scheduledAt, errorCode: j.errorCode, errorMessage: j.errorMessage })),
      nextPendingJob,
      recentLogs: acc.postLogs,
    });
  }

  console.log(JSON.stringify(report, null, 2));
}

main().catch(console.error).finally(() => prisma.$disconnect());
