import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { decryptSecret } from '@/lib/crypto';
import {
  sanitizeGlobalKeysForClient,
  prepareGlobalKeyUpdateData,
} from '@/lib/globalSettingsService';
import { verifyExternalApiKeyConnection } from '@/lib/apiProviders/keyResolver';

/**
 * GET /api/global-settings
 * Returns the logged-in user's global external API key registration flags (never raw keys)
 * and the user's owned X accounts summary for bulk settings management.
 */
export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user || !(session.user as any).id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const userId = (session.user as any).id as string;

    const [user, xAccounts] = await Promise.all([
      prisma.user.findUnique({
        where: { id: userId },
        select: {
          globalTwitterApisApiKey: true,
          globalTwitterApiIoApiKey: true,
        },
      }),
      prisma.xAccount.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          handle: true,
          isActive: true,
          normalPostEnabled: true,
          postingApiProvider: true,
          normalPostOrder: true,
          normalPostFluctuation: true,
          twitterApisApiKey: true,
          twitterApiIoApiKey: true,
        },
      }),
    ]);

    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    const globalKeys = sanitizeGlobalKeysForClient(user);

    return NextResponse.json({
      ...globalKeys,
      accounts: xAccounts.map((acc) => ({
        id: acc.id,
        handle: acc.handle,
        isActive: acc.isActive,
        normalPostEnabled: acc.normalPostEnabled,
        postingApiProvider: acc.postingApiProvider || 'OFFICIAL',
        normalPostOrder: acc.normalPostOrder || 'SEQUENTIAL',
        normalPostFluctuation: acc.normalPostFluctuation ?? 15,
        hasIndividualTwitterApisKey: Boolean(acc.twitterApisApiKey && acc.twitterApisApiKey.trim().length > 0),
        hasIndividualTwitterApiIoKey: Boolean(acc.twitterApiIoApiKey && acc.twitterApiIoApiKey.trim().length > 0),
      })),
    });
  } catch (error) {
    console.error('[GLOBAL_SETTINGS_GET_ERROR]', error);
    return NextResponse.json({ error: 'Failed to load global settings' }, { status: 500 });
  }
}

/**
 * PUT /api/global-settings
 * Saves encrypted global external API keys for the logged-in user ONLY.
 * Never modifies any XAccount settings or deletes existing keys.
 */
export async function PUT(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user || !(session.user as any).id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const userId = (session.user as any).id as string;

    const body = await req.json().catch(() => ({}));
    const prepared = prepareGlobalKeyUpdateData({
      twitterApisApiKey: body?.twitterApisApiKey,
      twitterApiIoApiKey: body?.twitterApiIoApiKey,
    });

    if (!prepared.updatedTwitterApis && !prepared.updatedTwitterApiIo) {
      return NextResponse.json(
        { error: '保存するAPIキーを入力してください。' },
        { status: 400 }
      );
    }

    const updatedUser = await prisma.user.update({
      where: { id: userId },
      data: prepared.data,
      select: {
        globalTwitterApisApiKey: true,
        globalTwitterApiIoApiKey: true,
      },
    });

    const sanitized = sanitizeGlobalKeysForClient(updatedUser);

    return NextResponse.json({
      success: true,
      message: '保存しました',
      updated: {
        twitterApis: prepared.updatedTwitterApis,
        twitterApiIo: prepared.updatedTwitterApiIo,
      },
      ...sanitized,
    });
  } catch (error) {
    console.error('[GLOBAL_SETTINGS_PUT_ERROR]', error);
    return NextResponse.json({ error: '共通APIキーの保存に失敗しました。' }, { status: 500 });
  }
}

/**
 * POST /api/global-settings
 * Executes free administrative connection check for global TwitterAPIs / TwitterAPI.io key.
 * NEVER writes any key to DB and never returns raw keys.
 */
export async function POST(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user || !(session.user as any).id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const userId = (session.user as any).id as string;

    const body = await req.json().catch(() => ({}));
    const { action, apiKey } = body;

    if (action !== 'verify_twitter_apis' && action !== 'verify_twitterapi_io') {
      return NextResponse.json({ error: 'Unsupported action' }, { status: 400 });
    }

    const provider = action === 'verify_twitter_apis' ? 'TWITTER_APIS' : 'TWITTERAPI_IO';
    let targetKey: string | null = null;
    let sourceNote = '未保存入力キー';

    if (typeof apiKey === 'string' && apiKey.trim().length > 0 && apiKey.trim() !== 'configured') {
      targetKey = apiKey.trim();
    } else {
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: {
          globalTwitterApisApiKey: true,
          globalTwitterApiIoApiKey: true,
        },
      });
      const encrypted =
        provider === 'TWITTER_APIS'
          ? user?.globalTwitterApisApiKey
          : user?.globalTwitterApiIoApiKey;

      if (!encrypted) {
        return NextResponse.json(
          {
            success: false,
            valid: false,
            canPost: false,
            message: '⚠️ 共通APIキーが保存されていません。APIキーを入力してください。',
          },
          { status: 400 }
        );
      }

      targetKey = decryptSecret(encrypted);
      sourceNote = '共通APIキー';
    }

    const verifyResult = await verifyExternalApiKeyConnection(provider, targetKey, {
      sourceNote,
    });

    return NextResponse.json(verifyResult);
  } catch (error: any) {
    console.error('[GLOBAL_SETTINGS_POST_ERROR]', error);
    return NextResponse.json(
      {
        success: false,
        valid: false,
        canPost: false,
        message: '❌ 接続確認中にエラーが発生しました。',
      },
      { status: 500 }
    );
  }
}
