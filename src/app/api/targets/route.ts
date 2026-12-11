import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { normalizeTwitterHandle } from '@/lib/twitterHandle';

export async function GET(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user || !(session.user as any).id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const userId = (session.user as any).id;

    const { searchParams } = new URL(req.url);
    const accountId = searchParams.get('accountId');

    if (!accountId) {
      return NextResponse.json({ error: 'Missing accountId' }, { status: 400 });
    }

    // Verify ownership
    const account = await prisma.xAccount.findUnique({
      where: { id: accountId }
    });
    if (!account || account.userId !== userId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 404 });
    }

    const targets = await prisma.targetAccount.findMany({
      where: { xAccountId: accountId },
      orderBy: { createdAt: 'desc' }
    });

    return NextResponse.json(targets);
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: 'Failed to fetch targets' }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user || !(session.user as any).id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const userId = (session.user as any).id;
    const data = await req.json();

    if (!data.xAccountId || !data.handle) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
    }

    // Verify ownership and fetch user subscription tier
    const account = await prisma.xAccount.findUnique({
      where: { id: data.xAccountId },
      include: { user: true }
    });
    if (!account || account.userId !== userId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 404 });
    }

    // Enforce limits based on subscriptionTier
    const tier = account.user.subscriptionTier || 'TRIAL';
    let limit = 1;
    if (tier === 'LITE') limit = 3;
    else if (tier === 'STANDARD') limit = 10;
    else if (tier === 'PREMIUM') limit = 20;
    else if (tier === 'MASTER') limit = 30;

    const existingCount = await prisma.targetAccount.count({
      where: { xAccountId: data.xAccountId }
    });

    if (existingCount >= limit) {
      return NextResponse.json({ 
        error: `登録数が現在のプラン上限（最大${limit}件）に達しています。` 
      }, { status: 400 });
    }

    const cleanHandle = normalizeTwitterHandle(data.handle);
    if (!cleanHandle) {
      return NextResponse.json({ error: '無効なXアカウントハンドル形式です（1〜15文字の半角英数字およびアンダースコア）。' }, { status: 400 });
    }

    const target = await prisma.targetAccount.create({
      data: {
        xAccountId: data.xAccountId,
        handle: `@${cleanHandle}`,
        minLikesFilter: parseInt(data.minLikesFilter) || 0,
      }
    });

    return NextResponse.json(target);
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: 'Failed to add target' }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user || !(session.user as any).id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const userId = (session.user as any).id;

    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json({ error: 'Missing target ID' }, { status: 400 });
    }

    // Verify ownership indirectly via target -> xAccount -> userId
    const target = await prisma.targetAccount.findUnique({
      where: { id },
      include: { xAccount: true }
    });

    if (!target || target.xAccount.userId !== userId) {
      return NextResponse.json({ error: 'Unauthorized or not found' }, { status: 404 });
    }

    await prisma.targetAccount.delete({
      where: { id }
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: 'Failed to delete target' }, { status: 500 });
  }
}
