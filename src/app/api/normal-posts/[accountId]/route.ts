import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { importNormalPostStocks } from '@/lib/stockImportService';

// Get all normal post stocks for an account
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

    const account = await prisma.xAccount.findFirst({
      where: { id: accountId, userId },
      select: { id: true },
    });
    if (!account) {
      return NextResponse.json({ error: 'Account not found' }, { status: 404 });
    }

    const posts = await prisma.normalPostStock.findMany({
      where: { xAccountId: account.id },
      orderBy: { createdAt: 'desc' }
    });
    
    return NextResponse.json(posts);
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: 'Failed to fetch posts' }, { status: 500 });
  }
}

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
      where: { id: accountId, userId },
      select: { id: true },
    });
    if (!account) {
      return NextResponse.json({ error: 'Account not found' }, { status: 404 });
    }

    const data = await req.json();
    
    if (Array.isArray(data.posts)) {
      const importResult = await importNormalPostStocks(
        {
          xAccountId: account.id,
          stocks: data.posts.map((post: { content: string; replyContent?: string }) => ({
            content: post.content,
            replyContent: post.replyContent || null,
          })),
        },
        prisma
      );
      return NextResponse.json({
        success: true,
        count: importResult.insertedCount,
        skippedDuplicateCount: importResult.skippedDuplicateCount,
      });
    } else {
      const importResult = await importNormalPostStocks(
        {
          xAccountId: account.id,
          stocks: [
            {
              content: data.content,
              replyContent: data.replyContent || null,
            },
          ],
        },
        prisma
      );
      if (importResult.insertedStocks.length === 0) {
        return NextResponse.json(
          { error: '同一内容のストックが既に登録されているか、本文が空です。' },
          { status: 409 }
        );
      }
      return NextResponse.json(importResult.insertedStocks[0]);
    }
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: 'Failed to create post' }, { status: 500 });
  }
}

// Delete a normal post stock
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

    const { searchParams } = new URL(req.url);
    const postId = searchParams.get('postId');
    
    if (!postId) {
      return NextResponse.json({ error: 'Missing postId' }, { status: 400 });
    }

    await prisma.normalPostStock.deleteMany({
      where: { id: postId, xAccountId: account.id }
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: 'Failed to delete post' }, { status: 500 });
  }
}
