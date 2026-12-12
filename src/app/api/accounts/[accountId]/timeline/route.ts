import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { extractStoredPostMetrics } from '@/lib/timelineMetrics';

export const dynamic = 'force-dynamic';

export async function GET(
  req: Request,
  { params }: { params: Promise<{ accountId: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user || !(session.user as any).id) {
      return new NextResponse('Unauthorized', { status: 401 });
    }
    const userId = (session.user as any).id;

    const { accountId } = await params;

    // Verify account belongs to user
    const account = await prisma.xAccount.findFirst({
      where: {
        id: accountId,
        userId: userId,
      },
      select: {
        id: true,
        handle: true,
        normalPostEnabled: true,
      },
    });

    if (!account) {
      return NextResponse.json({ error: 'Account not found or unauthorized' }, { status: 404 });
    }

    const url = new URL(req.url);
    const page = Math.max(1, parseInt(url.searchParams.get('page') || '1'));
    const limit = Math.min(50, Math.max(1, parseInt(url.searchParams.get('limit') || '10')));
    const skip = (page - 1) * limit;

    // 1. Get next pending job for top reservation banner (Zero X API call, purely DB)
    const nextJob = await prisma.postJob.findFirst({
      where: {
        xAccountId: accountId,
        status: 'PENDING',
      },
      orderBy: { scheduledAt: 'asc' },
      select: {
        id: true,
        scheduledAt: true,
        jobType: true,
      },
    });

    // 2. Fetch real successful post logs (strictly exclude mock logs and false positives)
    const mockPostLogIds = [
      'd7b46dc9-cf90-49bb-b59d-ded3fd985ea0',
      '962f93ed-b34a-4ee2-937f-b7aa5ba65992',
    ];

    const whereClause = {
      xAccountId: accountId,
      status: 'SUCCESS',
      newPostId: { not: null },
      NOT: [
        { newPostId: { startsWith: 'mock_' } },
        { id: { in: mockPostLogIds } },
      ],
    };

    // Query logs with pagination
    const candidateLogs = await prisma.postLog.findMany({
      where: whereClause,
      orderBy: { createdAt: 'desc' },
      skip,
      take: limit,
    });

    const totalCount = await prisma.postLog.count({
      where: whereClause,
    });

    const cleanHandle = account.handle.replace(/^@/, '');

    // Correlate with PostJob and NormalPostStock to enrich with text and media
    const items = await Promise.all(
      candidateLogs.map(async (log) => {
        const postId = log.newPostId || '';
        const isNumeric = /^\d+$/.test(postId);
        if (!isNumeric) {
          return null; // Skip any malformed or non-X mock IDs
        }

        // Try lookup job by publishedTweetId first
        let job = await prisma.postJob.findFirst({
          where: {
            xAccountId: accountId,
            publishedTweetId: postId,
          },
          select: {
            id: true,
            payload: true,
            sourceStockId: true,
            publishedAt: true,
          },
        });

        // Fallback: lookup job by publishedAt close to log createdAt
        if (!job) {
          job = await prisma.postJob.findFirst({
            where: {
              xAccountId: accountId,
              publishedAt: {
                gte: new Date(log.createdAt.getTime() - 15 * 60 * 1000),
                lte: new Date(log.createdAt.getTime() + 15 * 60 * 1000),
              },
            },
            select: {
              id: true,
              payload: true,
              sourceStockId: true,
              publishedAt: true,
            },
          });
        }

        let content = (job?.payload as any)?.content;
        let rawMediaUrls = (job?.payload as any)?.mediaUrls;

        // If content missing, check source NormalPostStock
        if (!content && job?.sourceStockId) {
          const stock = await prisma.normalPostStock.findUnique({
            where: { id: job.sourceStockId },
            select: { content: true, mediaUrls: true },
          });
          if (stock) {
            content = stock.content;
            if (!rawMediaUrls) rawMediaUrls = stock.mediaUrls;
          }
        }

        // Check replyContent in log as fallback
        if (!content && log.replyContent && !log.replyContent.startsWith('slot:')) {
          content = log.replyContent;
        }

        // Format mediaUrls
        let mediaUrls: string[] = [];
        if (Array.isArray(rawMediaUrls)) {
          mediaUrls = rawMediaUrls.filter((u): u is string => typeof u === 'string' && u.length > 0);
        } else if (typeof rawMediaUrls === 'string' && rawMediaUrls.trim().length > 0) {
          mediaUrls = rawMediaUrls.split(',').map((u) => u.trim()).filter(Boolean);
        }

        const metrics = extractStoredPostMetrics(job?.payload);

        return {
          id: log.id,
          postId,
          postUrl: `https://x.com/${cleanHandle}/status/${postId}`,
          postedAt: log.createdAt.toISOString(),
          content: content || (log.postType === 'NORMAL_POST' ? '【投稿本文】' : '【引用ポスト】'),
          mediaUrls,
          postType: log.postType,
          targetHandle: log.targetHandle,
          originalPostId: log.originalPostId,
          status: 'SUCCESS',
          metrics,
        };
      })
    );

    // Filter out any skipped nulls
    const validItems = items.filter((item): item is NonNullable<typeof item> => item !== null);

    return NextResponse.json({
      success: true,
      account: {
        id: account.id,
        handle: account.handle,
      },
      nextJob: nextJob
        ? {
            id: nextJob.id,
            scheduledAt: nextJob.scheduledAt.toISOString(),
            jobType: nextJob.jobType,
          }
        : null,
      items: validItems,
      pagination: {
        page,
        limit,
        totalCount,
        hasMore: skip + validItems.length < totalCount,
      },
    });
  } catch (error: any) {
    console.error('[Timeline API] Error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
