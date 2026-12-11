import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { verifyXCredentials } from '@/lib/twitter';
import { sanitizeAccountForClient } from '@/lib/accountSanitizer';
import { encryptSecret } from '@/lib/crypto';

export async function GET(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user || !(session.user as any).id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const userId = (session.user as any).id;
    const accounts = await prisma.xAccount.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' }
    });
    return NextResponse.json(accounts.map(sanitizeAccountForClient));
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: 'Failed to fetch accounts' }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user || !(session.user as any).id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    
    const userId = (session.user as any).id;
    
    // Fetch user tier
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { subscriptionTier: true }
    });
    
    const tier = user?.subscriptionTier || 'FREE';
    
    // Check limits
    const limits: Record<string, number> = {
      FREE: 3,
      TRIAL: 1,
      LITE: 3,
      STANDARD: 10,
      PREMIUM: 20,
      MASTER: 30
    };
    
    const maxAccounts = limits[tier] || 1;
    
    // オーナー特権（cjp490114@gmail.com の場合は無制限）
    const isOwner = session.user.email === 'cjp490114@gmail.com';
    
    const accountCount = await prisma.xAccount.count({
      where: { userId: userId }
    });
    
    if (!isOwner && accountCount >= maxAccounts) {
      return NextResponse.json(
        { error: `現在のプラン(${tier})ではこれ以上アカウントを追加できません。上限は${maxAccounts}個です。` }, 
        { status: 403 }
      );
    }

    const data = await req.json();
    const { apiKey, apiSecret, accessToken, accessSecret, handle } = data;

    if (!apiKey || !apiSecret || !accessToken || !accessSecret) {
      return NextResponse.json(
        { error: '4つのAPI認証キー（API Key, API Secret, Access Token, Access Secret）をすべて入力してください。' },
        { status: 400 }
      );
    }

    // Verify credentials via read-only X API call (safely skipped if kill-switch is OFF)
    const verifyResult = await verifyXCredentials({
      apiKey,
      apiSecret,
      accessToken,
      accessSecret,
      expectedHandle: handle,
    });

    if (!verifyResult.success && verifyResult.errorCode !== 'DISPATCH_BLOCKED') {
      return NextResponse.json(
        { error: verifyResult.errorMessage || 'X API接続確認に失敗しました。' },
        { status: 400 }
      );
    }

    // Use verified username from X API or fallback to user input handle
    const canonicalHandle = verifyResult.username 
      ? `@${verifyResult.username.replace(/^@/, '')}` 
      : (handle && handle.trim() !== '' ? `@${handle.replace(/^@/, '').trim()}` : '@x_user');

    const newAccount = await prisma.xAccount.create({
      data: {
        userId: userId,
        handle: canonicalHandle,
        apiKey: encryptSecret(apiKey.trim()),
        apiSecret: encryptSecret(apiSecret.trim()),
        accessToken: encryptSecret(accessToken.trim()),
        accessSecret: encryptSecret(accessSecret.trim()),
        isActive: true,
      }
    });

    return NextResponse.json(sanitizeAccountForClient(newAccount));
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: 'Failed to create account' }, { status: 500 });
  }
}

