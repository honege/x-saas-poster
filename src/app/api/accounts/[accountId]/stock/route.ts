import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { importNormalPostStocks } from '@/lib/stockImportService';
import {
  validateOwnedMediaUrls,
  deleteStorageObjectIfUnreferenced,
} from '@/lib/mediaStorage';

// GET: Fetch all stocks for an account with optional filter/search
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

    // Strict ownership verification
    const account = await prisma.xAccount.findFirst({
      where: { id: accountId, userId: userId },
    });

    if (!account) {
      return NextResponse.json({ error: 'Account not found' }, { status: 404 });
    }

    const { searchParams } = new URL(req.url);
    const filter = searchParams.get('filter') || 'pending'; // 'all' | 'pending' | 'posted' (default: 'pending')
    const query = searchParams.get('q')?.trim() || searchParams.get('search')?.trim() || '';

    // Pagination parameters
    let page = parseInt(searchParams.get('page') || '1', 10);
    if (isNaN(page) || page < 1) page = 1;

    let pageSize = parseInt(searchParams.get('pageSize') || '5', 10);
    if (![5, 10, 20].includes(pageSize)) pageSize = 5;

    const whereClause: any = { xAccountId: account.id };
    if (filter === 'pending') {
      whereClause.isPosted = false;
    } else if (filter === 'posted') {
      whereClause.isPosted = true;
    }

    if (query) {
      // MariaDB utf8mb4_unicode_ci is natively case-insensitive (no PostgreSQL mode: 'insensitive')
      whereClause.OR = [
        { content: { contains: query } },
        { replyContent: { contains: query } },
      ];
    }

    // Determine ordering: pending stocks are shown in posting order (createdAt asc, id asc)
    const orderBy: any =
      filter === 'pending'
        ? [{ createdAt: 'asc' }, { id: 'asc' }]
        : [{ createdAt: 'desc' }, { id: 'desc' }];

    // Parallel execution: aggregate counts via 1 groupBy instead of 3 separate COUNT queries
    const [stocks, groupedCounts, filteredCountOverride] = await Promise.all([
      prisma.normalPostStock.findMany({
        where: whereClause,
        orderBy,
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.normalPostStock.groupBy({
        by: ['isPosted'],
        where: { xAccountId: account.id },
        _count: { _all: true },
      }),
      query ? prisma.normalPostStock.count({ where: whereClause }) : Promise.resolve(null),
    ]);

    const pendingCount = groupedCounts.find((g) => g.isPosted === false)?._count._all ?? 0;
    const postedCount = groupedCounts.find((g) => g.isPosted === true)?._count._all ?? 0;
    const totalCount = pendingCount + postedCount;
    const filteredCount =
      filteredCountOverride !== null
        ? filteredCountOverride
        : filter === 'pending'
          ? pendingCount
          : filter === 'posted'
            ? postedCount
            : totalCount;

    const totalPages = Math.max(1, Math.ceil(filteredCount / pageSize));

    return NextResponse.json({
      success: true,
      stocks,
      items: stocks, // alias for items compatibility
      page,
      pageSize,
      totalCount: filteredCount,
      totalPages,
      counts: {
        total: totalCount,
        pending: pendingCount,
        posted: postedCount,
      },
    });
  } catch (error: any) {
    console.error('[STOCK_GET]', error);
    return NextResponse.json({ error: 'Failed to fetch stocks' }, { status: 500 });
  }
}

// POST: Add one or multiple stocks (with duplicate prevention)
export async function POST(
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
      where: { id: accountId, userId: userId },
    });

    if (!account) {
      return NextResponse.json({ error: 'Account not found' }, { status: 404 });
    }

    const body = await req.json();
    let rawStocks: any[] = [];

    if (Array.isArray(body.stocks)) {
      rawStocks = body.stocks;
    } else if (body.content) {
      rawStocks = [
        {
          content: body.content,
          mediaUrls: body.mediaUrls || null,
          replyContent: body.replyContent || null,
          replyMediaUrls: body.replyMediaUrls || null,
        },
      ];
    } else {
      return NextResponse.json({ error: 'Invalid data' }, { status: 400 });
    }

    // Validate all attached mediaUrls BEFORE saving any stock (strict ownership + format + count/mix rules)
    for (let idx = 0; idx < rawStocks.length; idx++) {
      const item = rawStocks[idx];
      if (item?.mediaUrls && String(item.mediaUrls).trim()) {
        const mediaCheck = validateOwnedMediaUrls(item.mediaUrls, userId, account.id);
        if (!mediaCheck.valid) {
          const rowPrefix = rawStocks.length > 1 ? `${idx + 1}行目のメディア検証エラー: ` : '';
          return NextResponse.json(
            {
              error: `${rowPrefix}${mediaCheck.errorMessage || '添付メディアが不正です。'}`,
              errorCode: mediaCheck.errorCode,
            },
            { status: 400 }
          );
        }
        item.mediaUrls = mediaCheck.urls.join(',');
      }
    }

    const importResult = await importNormalPostStocks(
      {
        xAccountId: account.id,
        stocks: rawStocks,
      },
      prisma
    );

    if (rawStocks.length === 1 && importResult.insertedCount === 0) {
      return NextResponse.json(
        { error: '同一内容のストックが既に登録されているか、本文が空です。' },
        { status: 409 }
      );
    }

    return NextResponse.json({
      success: true,
      insertedCount: importResult.insertedCount,
      skippedDuplicateCount: importResult.skippedDuplicateCount,
      skippedEmptyOrHeaderCount: importResult.skippedEmptyOrHeaderCount,
      insertedStocks: importResult.insertedStocks,
    });
  } catch (error: any) {
    console.error('[STOCK_POST]', error);
    return NextResponse.json({ error: 'Failed to create stocks' }, { status: 500 });
  }
}

// PUT: Edit a stock item
export async function PUT(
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
      where: { id: accountId, userId: userId },
    });

    if (!account) {
      return NextResponse.json({ error: 'Account not found' }, { status: 404 });
    }

    const body = await req.json();
    const { stockId, content, replyContent, mediaUrls, replyMediaUrls, isPosted } = body;

    if (!stockId) {
      return NextResponse.json({ error: 'Missing stockId' }, { status: 400 });
    }

    const targetStock = await prisma.normalPostStock.findFirst({
      where: { id: stockId, xAccountId: account.id },
    });

    if (!targetStock) {
      return NextResponse.json({ error: 'Stock not found' }, { status: 404 });
    }

    const normalizedNextMedia =
      mediaUrls !== undefined
        ? (typeof mediaUrls === 'string'
            ? mediaUrls.split(',').map((u) => u.trim()).filter(Boolean).join(',')
            : Array.isArray(mediaUrls)
              ? mediaUrls.map((u: unknown) => String(u || '').trim()).filter(Boolean).join(',')
              : '') || null
        : targetStock.mediaUrls;

    const isMediaChanging =
      mediaUrls !== undefined && (normalizedNextMedia || null) !== (targetStock.mediaUrls || null);

    // Reject attachment edit/removal if a PostJob for this stock is currently PROCESSING
    if (isMediaChanging) {
      const inFlightJob = await prisma.postJob.findFirst({
        where: {
          xAccountId: account.id,
          sourceStockId: stockId,
          status: 'PROCESSING',
        },
        select: { id: true },
      });

      if (inFlightJob) {
        return NextResponse.json(
          {
            error: '投稿処理中（PROCESSING）のストックは添付ファイルを変更・削除できません。',
            errorCode: 'STOCK_IN_PROCESSING',
          },
          { status: 409 }
        );
      }

      if (normalizedNextMedia) {
        const mediaCheck = validateOwnedMediaUrls(normalizedNextMedia, userId, account.id);
        if (!mediaCheck.valid) {
          return NextResponse.json(
            {
              error: mediaCheck.errorMessage || '添付メディアが不正です。',
              errorCode: mediaCheck.errorCode,
            },
            { status: 400 }
          );
        }
      }
    }

    const updated = await prisma.normalPostStock.update({
      where: { id: stockId },
      data: {
        ...(typeof content === 'string' ? { content: content.trim() } : {}),
        ...(typeof replyContent === 'string' ? { replyContent: replyContent.trim() || null } : {}),
        ...(mediaUrls !== undefined ? { mediaUrls: normalizedNextMedia } : {}),
        ...(replyMediaUrls !== undefined ? { replyMediaUrls: replyMediaUrls || null } : {}),
        ...(typeof isPosted === 'boolean' ? { isPosted } : {}),
      },
    });

    // Clean up removed canonical storage objects ONLY if unreferenced by any other stock
    if (isMediaChanging && targetStock.mediaUrls) {
      const prevUrls = targetStock.mediaUrls.split(',').map((u) => u.trim()).filter(Boolean);
      const nextUrlSet = new Set(
        (normalizedNextMedia || '').split(',').map((u) => u.trim()).filter(Boolean)
      );
      for (const oldUrl of prevUrls) {
        if (!nextUrlSet.has(oldUrl)) {
          await deleteStorageObjectIfUnreferenced({
            url: oldUrl,
            excludeStockId: stockId,
            prisma,
          }).catch(() => {});
        }
      }
    }

    return NextResponse.json({ success: true, stock: updated });
  } catch (error: any) {
    console.error('[STOCK_PUT]', error);
    return NextResponse.json({ error: 'Failed to update stock' }, { status: 500 });
  }
}

// DELETE: Delete a stock item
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
      where: { id: accountId, userId: userId },
    });

    if (!account) {
      return NextResponse.json({ error: 'Account not found' }, { status: 404 });
    }

    const { searchParams } = new URL(req.url);
    const stockId = searchParams.get('stockId');

    if (!stockId) {
      return NextResponse.json({ error: 'Missing stockId' }, { status: 400 });
    }

    const targetStock = await prisma.normalPostStock.findFirst({
      where: { id: stockId, xAccountId: account.id },
    });

    if (!targetStock) {
      return NextResponse.json({ error: 'Stock not found' }, { status: 404 });
    }

    // Reject deletion if this stock is currently PROCESSING in a worker
    const inFlightJob = await prisma.postJob.findFirst({
      where: {
        xAccountId: account.id,
        sourceStockId: stockId,
        status: 'PROCESSING',
      },
      select: { id: true },
    });

    if (inFlightJob) {
      return NextResponse.json(
        {
          error: '投稿処理中（PROCESSING）のストックは削除できません。',
          errorCode: 'STOCK_IN_PROCESSING',
        },
        { status: 409 }
      );
    }

    // Verify stock belongs to this account
    const count = await prisma.normalPostStock.deleteMany({
      where: { id: stockId, xAccountId: account.id },
    });

    if (count.count === 0) {
      return NextResponse.json({ error: 'Stock not found' }, { status: 404 });
    }

    // Clean up canonical storage objects ONLY if unreferenced by any other stock
    if (targetStock.mediaUrls) {
      const urls = targetStock.mediaUrls.split(',').map((u) => u.trim()).filter(Boolean);
      for (const oldUrl of urls) {
        await deleteStorageObjectIfUnreferenced({
          url: oldUrl,
          excludeStockId: stockId,
          prisma,
        }).catch(() => {});
      }
    }

    return NextResponse.json({ success: true, deletedCount: count.count });
  } catch (error: any) {
    console.error('[STOCK_DELETE]', error);
    return NextResponse.json({ error: 'Failed to delete stock' }, { status: 500 });
  }
}
