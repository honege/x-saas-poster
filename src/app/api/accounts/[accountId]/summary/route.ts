import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';

export async function GET(
  req: Request,
  { params }: { params: Promise<{ accountId: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user || !(session.user as any).id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const userId = (session.user as any).id;
    const { accountId } = await params;

    if (!accountId) {
      return NextResponse.json({ error: 'Missing accountId' }, { status: 400 });
    }

    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    // Parallel optimized query: Account info, DB count for stocks, next pending job, monthly metrics
    const [account, unpostedStockCount, postedStockCount, nextJob, monthlySuccessCount, monthlyFailedCount] = await Promise.all([
      prisma.xAccount.findFirst({
        where: { id: accountId, userId },
        select: {
          id: true,
          handle: true,
          isActive: true,
          normalPostEnabled: true,
          apiKey: true,
          accessToken: true,
          dailyPostCount: true,
          dailyApiLimit: true,
          autoReplyEnabled: true,
          postingApiProvider: true,
          _count: {
            select: { targetAccounts: true }
          }
        }
      }),
      prisma.normalPostStock.count({
        where: { xAccountId: accountId, isPosted: false }
      }),
      prisma.normalPostStock.count({
        where: { xAccountId: accountId, isPosted: true }
      }),
      prisma.postJob.findFirst({
        where: { xAccountId: accountId, status: 'PENDING' },
        orderBy: { scheduledAt: 'asc' },
        select: { id: true, scheduledAt: true, status: true }
      }),
      prisma.postLog.count({
        where: {
          xAccountId: accountId,
          status: 'SUCCESS',
          createdAt: { gte: startOfMonth },
        }
      }),
      prisma.postLog.count({
        where: {
          xAccountId: accountId,
          status: 'FAILED',
          createdAt: { gte: startOfMonth },
        }
      })
    ]);

    if (!account) {
      return NextResponse.json({ error: 'Account not found or unauthorized' }, { status: 404 });
    }

    const provider = account.postingApiProvider || 'OFFICIAL';
    const estimatedCost = provider === 'TWITTER_APIS'
      ? `$${(monthlySuccessCount * 0.0016).toFixed(4)} USD`
      : provider === 'TWITTERAPI_IO'
      ? `$${(monthlySuccessCount * 0.0020).toFixed(4)} USD`
      : '公式BYOK（X社直接請求）';

    const summary = {
      accountId: account.id,
      handle: account.handle,
      isActive: Boolean(account.isActive),
      normalPostEnabled: Boolean(account.normalPostEnabled),
      hasCredentials: Boolean(account.apiKey && account.accessToken),
      autoReplyEnabled: Boolean(account.autoReplyEnabled),
      postingApiProvider: provider,
      targetCount: account._count.targetAccounts,
      monthlyStats: {
        successCount: monthlySuccessCount,
        failedCount: monthlyFailedCount,
        estimatedCost,
        provider,
      },
      stats: {
        unpostedStockCount,
        postedStockCount,
        totalStockCount: unpostedStockCount + postedStockCount,
        nextJob: nextJob ? {
          id: nextJob.id,
          scheduledAt: nextJob.scheduledAt.toISOString(),
          status: nextJob.status,
        } : null
      }
    };

    return NextResponse.json(summary);
  } catch (error) {
    console.error('[AccountSummaryAPI] Error:', error);
    return NextResponse.json({ error: 'Failed to fetch account summary' }, { status: 500 });
  }
}
