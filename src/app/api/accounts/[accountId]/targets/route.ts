import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { normalizeTwitterHandle } from '@/lib/twitterHandle';

export async function POST(
  req: Request,
  { params }: { params: Promise<{ accountId: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user || !(session.user as any).id) {
      return new NextResponse('Unauthorized', { status: 401 });
    }

    const userId = (session.user as any).id;
    const accountId = (await params).accountId;

    const account = await prisma.xAccount.findFirst({
      where: { id: accountId, userId: userId }
    });

    if (!account) {
      return new NextResponse('Account not found', { status: 404 });
    }

    const body = await req.json();
    const { handle, minLikesFilter } = body;

    const cleanTargetHandle = normalizeTwitterHandle(handle);
    if (!cleanTargetHandle) {
      return NextResponse.json(
        { error: '無効なXアカウントハンドル形式です（1〜15文字の半角英数字およびアンダースコア）。' },
        { status: 400 }
      );
    }

    // 自アカウントまたは同一ユーザー管理下の別アカウントの指定を防止（協調エンゲージメント規約違反防止）
    const userAccounts = await prisma.xAccount.findMany({
      where: { userId: userId },
      select: { handle: true }
    });
    const ownHandles = userAccounts
      .map(a => normalizeTwitterHandle(a.handle))
      .filter((h): h is string => Boolean(h));
    if (ownHandles.includes(cleanTargetHandle)) {
      return NextResponse.json(
        { error: '自身または同一ユーザー管理下の別アカウントを引用ターゲットに指定することは規約（協調的エンゲージメント禁止）により制限されています。' },
        { status: 400 }
      );
    }

    const target = await prisma.targetAccount.create({
      data: {
        xAccountId: account.id,
        handle: `@${cleanTargetHandle}`,
        minLikesFilter: minLikesFilter || 1000,
        isActive: true
      }
    });

    return NextResponse.json(target);
  } catch (error) {
    console.error('[TARGETS_POST]', error);
    return new NextResponse('Internal Error', { status: 500 });
  }
}
