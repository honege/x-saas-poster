import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { fetchTargetTweets } from '@/lib/twitter';

export async function POST(req: Request, { params }: { params: Promise<{ accountId: string }> }) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user || !(session.user as any).id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const userId = (session.user as any).id;
    const { accountId } = await params;

    // Verify ownership of the account
    const account = await prisma.xAccount.findFirst({
      where: { id: accountId, userId }
    });

    if (!account) {
      return NextResponse.json({ error: 'Account not found or unauthorized' }, { status: 404 });
    }

    const body = await req.json();
    const { targetId } = body;

    if (!targetId) {
      return NextResponse.json({ error: 'Target ID is required' }, { status: 400 });
    }

    // Get the target account details
    const target = await prisma.targetAccount.findFirst({
      where: { id: targetId, xAccountId: accountId }
    });

    if (!target) {
      return NextResponse.json({ error: 'Target account not found' }, { status: 404 });
    }

    // Fetch tweets using RapidAPI
    const tweets = await fetchTargetTweets(target.handle, target.minLikesFilter);

    if (tweets.length === 0) {
      return NextResponse.json({ success: true, count: 0, message: 'フィルター条件（最小いいね数）を満たす投稿が見つかりませんでした。' });
    }

    let newlyStocked = 0;

    for (const t of tweets) {
      // Check if it already exists in the stock for this account
      const exists = await prisma.targetTweetStock.findFirst({
        where: {
          xAccountId: accountId,
          tweetId: t.id
        }
      });

      if (!exists) {
        await prisma.targetTweetStock.create({
          data: {
            xAccountId: accountId,
            targetHandle: target.handle,
            tweetId: t.id,
            text: t.text,
            isQuoted: false
          }
        });
        newlyStocked++;
      }
    }

    return NextResponse.json({
      success: true,
      count: newlyStocked,
      message: `${newlyStocked}件のツイートを新しくストックに蓄積しました！`
    });

  } catch (error: any) {
    console.error('Error fetching target tweets:', error);
    return NextResponse.json({ error: 'Failed to fetch tweets', details: error.message }, { status: 500 });
  }
}
