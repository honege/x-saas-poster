import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

async function getClearSummary(accountId: string, db: any = prisma) {
  const [groupedCounts, activeJobRefs] = await Promise.all([
    db.normalPostStock.groupBy({
      by: ['isPosted'],
      where: { xAccountId: accountId },
      _count: { _all: true },
    }),
    db.postJob.findMany({
      where: {
        xAccountId: accountId,
        status: { in: ['PENDING', 'PROCESSING'] },
        sourceStockId: { not: null },
      },
      select: { sourceStockId: true },
      distinct: ['sourceStockId'],
    }),
  ]);

  const pendingCount = groupedCounts.find((g: any) => g.isPosted === false)?._count._all ?? 0;
  const postedCount = groupedCounts.find((g: any) => g.isPosted === true)?._count._all ?? 0;
  const activeStockIds = Array.from(
    new Set(activeJobRefs.map((j: any) => j.sourceStockId).filter((id: any): id is string => Boolean(id)))
  );
  const excludedActiveJobCount =
    activeStockIds.length > 0
      ? await db.normalPostStock.count({
          where: { xAccountId: accountId, isPosted: false, id: { in: activeStockIds } },
        })
      : 0;
  const deletableCount = Math.max(0, pendingCount - excludedActiveJobCount);

  return {
    deletableCount,
    excludedActiveJobCount,
    excludedPostedCount: postedCount,
    excludedCount: excludedActiveJobCount + postedCount,
    pendingCount,
    postedCount,
    totalCount: pendingCount + postedCount,
    activeStockIds,
  };
}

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

    const account = await prisma.xAccount.findFirst({ where: { id: accountId, userId }, select: { id: true } });
    if (!account) return NextResponse.json({ error: 'Account not found' }, { status: 404 });

    const { activeStockIds: _, ...summary } = await getClearSummary(account.id);
    return NextResponse.json({ success: true, ...summary });
  } catch (error) {
    console.error('[STOCK_CLEAR_PREVIEW]', error);
    return NextResponse.json({ success: false, error: 'Failed to count deletable stocks' }, { status: 500 });
  }
}

export async function DELETE(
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

    const account = await prisma.xAccount.findFirst({
      where: { id: accountId, userId },
      select: { id: true },
    });
    if (!account) {
      return NextResponse.json({ error: 'Account not found' }, { status: 404 });
    }

    const body = await req.json().catch(() => ({}));
    const expected =
      typeof body?.expectedDeletableCount === 'number' && Number.isFinite(body.expectedDeletableCount)
        ? body.expectedDeletableCount
        : null;

    const result = await prisma.$transaction(async (tx: any) => {
      const before = await getClearSummary(account.id, tx);
      if (expected !== null && before.deletableCount !== expected) {
        return { conflict: true, summary: before };
      }
      if (before.deletableCount === 0) {
        return { conflict: false, deletedCount: 0, summary: before };
      }

      const del = await tx.normalPostStock.deleteMany({
        where: {
          xAccountId: account.id,
          isPosted: false,
          ...(before.activeStockIds.length > 0 ? { id: { notIn: before.activeStockIds } } : {}),
        },
      });
      const after = await getClearSummary(account.id, tx);
      return { conflict: false, deletedCount: del.count, summary: after };
    });

    const { activeStockIds: _, ...summary } = result.summary;
    if (result.conflict) {
      return NextResponse.json(
        {
          success: false,
          error: 'CONFIRMATION_COUNT_MISMATCH',
          message: `削除対象件数が ${expected}件 から ${summary.deletableCount}件 に変化しました。もう一度確認してください。`,
          ...summary,
        },
        { status: 409 }
      );
    }

    return NextResponse.json({
      success: true,
      deletedCount: result.deletedCount,
      ...summary,
      counts: { pending: summary.pendingCount, posted: summary.postedCount, total: summary.totalCount },
    });
  } catch (error) {
    console.error('[STOCK_DELETE_ALL]', error);
    return NextResponse.json({ success: false, error: 'DELETE_FAILED' }, { status: 500 });
  }
}
