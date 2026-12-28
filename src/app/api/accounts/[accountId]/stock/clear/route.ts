import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

async function getClearSummary(accountId: string, db: any = prisma) {
  const [groupedCounts, processingRefs] = await Promise.all([
    db.normalPostStock.groupBy({
      by: ['isPosted'],
      where: { xAccountId: accountId },
      _count: { _all: true },
    }),
    db.postJob.findMany({
      where: {
        xAccountId: accountId,
        status: 'PROCESSING',
        sourceStockId: { not: null },
      },
      select: { sourceStockId: true },
      distinct: ['sourceStockId'],
    }),
  ]);

  const pendingCount = groupedCounts.find((g: any) => g.isPosted === false)?._count._all ?? 0;
  const postedCount = groupedCounts.find((g: any) => g.isPosted === true)?._count._all ?? 0;
  const processingStockIds = Array.from(
    new Set(processingRefs.map((j: any) => j.sourceStockId).filter((id: any): id is string => Boolean(id)))
  );
  const excludedProcessingCount =
    processingStockIds.length > 0
      ? await db.normalPostStock.count({
          where: { xAccountId: accountId, isPosted: false, id: { in: processingStockIds } },
        })
      : 0;
  const pendingJobsToCancelCount = await db.postJob.count({
    where: {
      xAccountId: accountId,
      status: 'PENDING',
      sourceStockId: {
        not: null,
        ...(processingStockIds.length > 0 ? { notIn: processingStockIds } : {}),
      },
    },
  });
  const deletableCount = Math.max(0, pendingCount - excludedProcessingCount);

  return {
    deletableCount,
    pendingJobsToCancelCount,
    excludedActiveJobCount: excludedProcessingCount,
    excludedProcessingCount,
    excludedPostedCount: postedCount,
    excludedCount: excludedProcessingCount + postedCount,
    pendingCount,
    postedCount,
    totalCount: pendingCount + postedCount,
    processingStockIds,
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

    const { processingStockIds: _, ...summary } = await getClearSummary(account.id);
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
    const expectedCancel =
      typeof body?.expectedPendingJobsToCancelCount === 'number' &&
      Number.isFinite(body.expectedPendingJobsToCancelCount)
        ? body.expectedPendingJobsToCancelCount
        : null;

    const result = await prisma.$transaction(async (tx: any) => {
      const before = await getClearSummary(account.id, tx);
      if (
        (expected !== null && before.deletableCount !== expected) ||
        (expectedCancel !== null && before.pendingJobsToCancelCount !== expectedCancel)
      ) {
        return { conflict: true, summary: before };
      }
      if (before.deletableCount === 0) {
        return { conflict: false, deletedCount: 0, cancelledPendingJobsCount: 0, summary: before };
      }

      const delJobs = await tx.postJob.deleteMany({
        where: {
          xAccountId: account.id,
          status: 'PENDING',
          sourceStockId: {
            not: null,
            ...(before.processingStockIds.length > 0 ? { notIn: before.processingStockIds } : {}),
          },
        },
      });
      const del = await tx.normalPostStock.deleteMany({
        where: {
          xAccountId: account.id,
          isPosted: false,
          ...(before.processingStockIds.length > 0 ? { id: { notIn: before.processingStockIds } } : {}),
        },
      });
      const after = await getClearSummary(account.id, tx);
      return {
        conflict: false,
        deletedCount: del.count,
        cancelledPendingJobsCount: delJobs.count,
        summary: after,
      };
    });

    const { processingStockIds: _, ...summary } = result.summary;
    if (result.conflict) {
      return NextResponse.json(
        {
          success: false,
          error: 'CONFIRMATION_COUNT_MISMATCH',
          message: `削除対象件数または予約取り消し件数が変化しました（現在：削除対象 ${summary.deletableCount}件／取り消し予約 ${summary.pendingJobsToCancelCount}件）。もう一度確認してください。`,
          ...summary,
        },
        { status: 409 }
      );
    }

    return NextResponse.json({
      success: true,
      deletedCount: result.deletedCount,
      cancelledPendingJobsCount: result.cancelledPendingJobsCount,
      ...summary,
      counts: { pending: summary.pendingCount, posted: summary.postedCount, total: summary.totalCount },
    });
  } catch (error) {
    console.error('[STOCK_DELETE_ALL]', error);
    return NextResponse.json({ success: false, error: 'DELETE_FAILED' }, { status: 500 });
  }
}
