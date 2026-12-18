import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { isXDispatchEnabled, isTestPostDispatchEnabled } from '@/lib/safetySwitch';
import {
  resolveDecryptedExternalApiKey,
  verifyExternalApiKeyConnection,
} from '@/lib/apiProviders/keyResolver';
import {
  TWITTERAPIS_TEST_ALLOWED_HANDLE,
  TWITTERAPIS_TEST_FIXED_TEXT,
  TWITTERAPIS_TEST_COST_USD,
  isAllowedKowaiTargetAccount,
  validateSameOriginCsrf,
  executeKowaiTwitterApisOneShotTest,
} from '@/lib/twitterApisOneShotTest';

/**
 * GET /api/accounts/[accountId]/twitterapis-test-post
 * Free pre-flight verification for @kowai0012 ONLY:
 * - Confirms logged-in owner & @kowai0012 target lock
 * - Verifies saved TwitterAPIs API key (common/individual) via free /account/me endpoint
 * - Returns target handle, fixed test text, and estimated cost ($0.0016)
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ accountId: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user || !(session.user as any).id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const userId = (session.user as any).id as string;
    const { accountId } = await params;

    const [account, user] = await Promise.all([
      prisma.xAccount.findUnique({
        where: { id: accountId },
        select: {
          id: true,
          userId: true,
          handle: true,
          twitterApisApiKey: true,
          twitterApiIoApiKey: true,
        },
      }),
      prisma.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          globalTwitterApisApiKey: true,
          globalTwitterApiIoApiKey: true,
        },
      }),
    ]);

    if (!account || account.userId !== userId) {
      return NextResponse.json({ error: 'Not found or unauthorized' }, { status: 404 });
    }

    if (!isAllowedKowaiTargetAccount(account)) {
      return NextResponse.json(
        {
          success: false,
          errorCode: 'FORBIDDEN_ACCOUNT_SCOPE',
          errorMessage: 'この検証経路は @kowai0012 専用です。他のアカウントからは利用できません。',
        },
        { status: 403 }
      );
    }

    const resolvedKey = resolveDecryptedExternalApiKey('TWITTER_APIS', account, user);
    if (resolvedKey.source === 'NONE' || !resolvedKey.apiKey) {
      return NextResponse.json({
        success: false,
        readyForAuthInput: false,
        targetHandle: TWITTERAPIS_TEST_ALLOWED_HANDLE,
        fixedText: TWITTERAPIS_TEST_FIXED_TEXT,
        estimatedCostUsd: TWITTERAPIS_TEST_COST_USD,
        keySource: 'NONE',
        keySourceLabel: 'APIキー未登録',
        apiKeyValid: false,
        message: '⚠️ TwitterAPIsの共通APIキーまたは個別APIキーが未登録です。',
      });
    }

    const check = await verifyExternalApiKeyConnection('TWITTER_APIS', resolvedKey.apiKey, {
      sourceNote: resolvedKey.label,
    });

    return NextResponse.json({
      success: check.valid,
      readyForAuthInput: check.valid,
      targetHandle: TWITTERAPIS_TEST_ALLOWED_HANDLE,
      fixedText: TWITTERAPIS_TEST_FIXED_TEXT,
      estimatedCostUsd: TWITTERAPIS_TEST_COST_USD,
      keySource: resolvedKey.source,
      keySourceLabel: resolvedKey.label,
      apiKeyValid: check.valid,
      httpStatus: check.httpStatus,
      message: check.message,
    });
  } catch {
    return NextResponse.json(
      {
        success: false,
        errorCode: 'PREFLIGHT_ERROR',
        errorMessage: '事前確認中にサーバーエラーが発生しました。',
      },
      { status: 500 }
    );
  }
}

/**
 * POST /api/accounts/[accountId]/twitterapis-test-post
 * Owner-approved one-shot TwitterAPIs Per-request credentials test post for @kowai0012 ONLY.
 * - Strictly server-side HTTPS execution
 * - Never persists auth_token or ct0 in DB or logs
 * - Never touches NormalPostStock, PostJob, XAccount settings, or other 7 accounts
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ accountId: string }> }
) {
  try {
    // 0. Global Safety Kill Switch Check: Fail Closed while paused
    if (!isXDispatchEnabled() && !isTestPostDispatchEnabled()) {
      return NextResponse.json(
        {
          success: false,
          outcome: 'BLOCKED',
          errorCode: 'DISPATCH_PAUSED',
          errorMessage: '外部投稿は安全停止スイッチにより一時停止中です（X_API_DISPATCH_ENABLED / X_TEST_POST_ENABLED !== true）。',
        },
        { status: 503 }
      );
    }

    // 1. CSRF same-origin validation
    const csrf = validateSameOriginCsrf(req.headers);
    if (!csrf.ok) {
      return NextResponse.json(
        {
          success: false,
          outcome: 'FAILED',
          errorCode: 'CSRF_REJECTED',
          errorMessage: csrf.reason,
        },
        { status: 403 }
      );
    }

    // 2. Authenticated logged-in owner check
    const session = await getServerSession(authOptions);
    if (!session?.user || !(session.user as any).id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const userId = (session.user as any).id as string;
    const { accountId } = await params;

    const [account, user] = await Promise.all([
      prisma.xAccount.findUnique({
        where: { id: accountId },
        select: {
          id: true,
          userId: true,
          handle: true,
          twitterApisApiKey: true,
          twitterApiIoApiKey: true,
        },
      }),
      prisma.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          globalTwitterApisApiKey: true,
          globalTwitterApiIoApiKey: true,
        },
      }),
    ]);

    if (!account || account.userId !== userId) {
      return NextResponse.json({ error: 'Not found or unauthorized' }, { status: 404 });
    }

    const body = await req.json().catch(() => ({}));

    const result = await executeKowaiTwitterApisOneShotTest({
      account,
      user,
      body,
    });

    return NextResponse.json(result, { status: result.statusCode });
  } catch {
    // Never log request body or headers so ephemeral tokens can never appear in logs
    return NextResponse.json(
      {
        success: false,
        outcome: 'FAILED',
        errorCode: 'INTERNAL_SERVER_ERROR',
        errorMessage: 'TwitterAPIs テスト投稿処理中にエラーが発生しました。',
      },
      { status: 500 }
    );
  }
}
