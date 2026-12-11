import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { postTestTweet } from '@/lib/twitter';
import { decryptSecret } from '@/lib/crypto';
import { isXDispatchEnabled, isTestPostDispatchEnabled } from '@/lib/safetySwitch';
import { estimatePostCreateCost } from '@/lib/xApiPricing';
import { acquireTestPostReservation, updateTestPostReservationStatus } from '@/lib/testPostReservation';
import {
  validateOneTimeApproval,
  validateStructuralRestrictions,
  ApprovalValidationError,
  getTestSlotScope,
} from '@/lib/testPostApproval';

// In-memory guard to prevent double-click / rapid spam execution
const recentTestPosts = new Map<string, number>();

// In-memory idempotency cache for fast-concurrency protection (expires after 10 minutes)
const idempotencyCache = new Map<string, number>();
const IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;

function cleanExpiredIdempotencyKeys(now: number) {
  for (const [key, timestamp] of idempotencyCache.entries()) {
    if (now - timestamp > IDEMPOTENCY_TTL_MS) {
      idempotencyCache.delete(key);
    }
  }
}

// In-memory duplicate content protection (different idempotency keys but identical content within 60 seconds)
const recentContentHashes = new Map<string, number>();
const CONTENT_HASH_TTL_MS = 60 * 1000;

function cleanExpiredContentHashes(now: number) {
  for (const [key, timestamp] of recentContentHashes.entries()) {
    if (now - timestamp > CONTENT_HASH_TTL_MS) {
      recentContentHashes.delete(key);
    }
  }
}

// 事前許可された管理者ユーザーID（本番Supabase初期マスター）およびオーナーEmail
const PRE_AUTHORIZED_ADMIN_USER_IDS = new Set<string>([
  'b53c4c0f-b344-4175-aec8-d3e41d590aa0',
  ...(process.env.ADMIN_USER_IDS ? process.env.ADMIN_USER_IDS.split(',').map((s) => s.trim()) : []),
]);

const PRE_AUTHORIZED_ADMIN_EMAILS = new Set<string>([
  'cjp490114@gmail.com',
  ...(process.env.ADMIN_EMAIL ? [process.env.ADMIN_EMAIL.trim()] : []),
]);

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

    // 1. サーバー側管理者権限の厳格検証
    // MASTERプラン契約状態だけでは判定しない。
    // 事前許可された管理者ID/メールアドレスと、対象Xアカウントの所有権を両方検証する。
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, subscriptionTier: true, email: true },
    });

    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 401 });
    }

    const isPreAuthorizedAdmin =
      PRE_AUTHORIZED_ADMIN_USER_IDS.has(user.id) ||
      (user.email ? PRE_AUTHORIZED_ADMIN_EMAILS.has(user.email) : false);

    if (!isPreAuthorizedAdmin) {
      return NextResponse.json(
        {
          success: false,
          outcomeStatus: 'FAILED',
          errorCode: 'FORBIDDEN',
          errorMessage:
            'テスト投稿の実行権限がありません。事前に許可された管理者ユーザーのみ実行可能です（一般会員・未認証ユーザー・他人のアカウントからの実行はMASTERプラン契約中であっても拒否されます）。',
        },
        { status: 403 }
      );
    }

    // 2. 安全キルスイッチの検証（通常配信停止中でも限定テストフラグのみで許可可能）
    if (!isXDispatchEnabled() && !isTestPostDispatchEnabled()) {
      return NextResponse.json(
        {
          success: false,
          outcomeStatus: 'FAILED',
          errorCode: 'DISPATCH_BLOCKED',
          errorMessage:
            '安全キルスイッチが有効（X_API_DISPATCH_ENABLED !== true かつ X_TEST_POST_ENABLED !== true）のため、Xへの実投稿は安全にブロックされています。',
        },
        { status: 403 }
      );
    }

    // 3. 対象Xアカウントの所有権検証（他人のアカウントへの実行は厳格に拒否）
    const account = await prisma.xAccount.findUnique({
      where: { id: accountId },
    });

    if (!account || account.userId !== userId) {
      return NextResponse.json(
        {
          success: false,
          outcomeStatus: 'FAILED',
          errorCode: 'FORBIDDEN',
          errorMessage: '対象アカウントが存在しないか、操作権限がありません（他人のアカウントに対する実行は拒否されます）。',
        },
        { status: 403 }
      );
    }

    // 4. 1アカウントあたりの1日投稿上限チェック（API課金・BAN防止・JST日付リセット）
    const todayJst = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Tokyo" });
    if (account.lastPostDate !== todayJst) {
      await prisma.xAccount.update({
        where: { id: account.id },
        data: { dailyPostCount: 0, lastPostDate: todayJst },
      }).catch(() => {});
      account.dailyPostCount = 0;
      account.lastPostDate = todayJst;
    }

    if (account.dailyPostCount >= account.dailyApiLimit) {
      return NextResponse.json(
        {
          success: false,
          outcomeStatus: 'FAILED',
          errorCode: 'DAILY_LIMIT_REACHED',
          errorMessage: `1日の投稿上限（${account.dailyApiLimit}回）に達しているため、テスト投稿は実行できません。設定画面から上限を引き上げるか翌日以降に実行してください。`,
        },
        { status: 429 }
      );
    }

    // 5. リクエストボディの抽出
    const body = await req.json().catch(() => ({}));
    const { text, quoteTweetId, mediaUrls, approvalToken, idempotencyKey } = body;

    // 6. 構造的制約の検証（引用投稿・メディア添付の完全禁止）
    try {
      validateStructuralRestrictions({ quoteTweetId, mediaUrls });
    } catch (structuralErr) {
      if (structuralErr instanceof ApprovalValidationError) {
        return NextResponse.json(
          {
            success: false,
            outcomeStatus: 'FAILED',
            errorCode: structuralErr.code,
            errorMessage: structuralErr.message,
          },
          { status: 400 }
        );
      }
      throw structuralErr;
    }

    // 7. ワンタイム承認の厳格検証（サーバー側強制）
    // - 有効期限（最大15分）
    // - アカウントID一致
    // - 承認本文SHA-256ハッシュ一致
    // - URL禁止
    // - トークン偽造・改ざんの検証
    let validatedApproval: ReturnType<typeof validateOneTimeApproval>;
    try {
      validatedApproval = validateOneTimeApproval({
        providedToken: approvalToken,
        accountId: account.id,
        text: text || '',
      });
    } catch (approvalErr) {
      if (approvalErr instanceof ApprovalValidationError) {
        const statusCode =
          approvalErr.code === 'EMPTY_TEXT' ||
          approvalErr.code === 'TEXT_TOO_LONG' ||
          approvalErr.code === 'URL_PROHIBITED'
            ? 400
            : 403;

        return NextResponse.json(
          {
            success: false,
            outcomeStatus: 'FAILED',
            errorCode: approvalErr.code,
            errorMessage: approvalErr.message,
          },
          { status: statusCode }
        );
      }
      throw approvalErr;
    }

    const { approvalTokenKey } = validatedApproval;

    // 8. 重複送信防止（一意キーの必須化 & DB原子的実行権取得 & 状態管理）
    if (!idempotencyKey || typeof idempotencyKey !== 'string' || !idempotencyKey.trim()) {
      return NextResponse.json(
        {
          success: false,
          outcomeStatus: 'FAILED',
          errorCode: 'BAD_REQUEST',
          errorMessage: '一意キー（idempotencyKey）が指定されていません。重複送信事故防止のため必須です。',
        },
        { status: 400 }
      );
    }

    const trimmedKey = idempotencyKey.trim();
    const now = Date.now();
    cleanExpiredIdempotencyKeys(now);

    // 8.1 インメモリの高速並行ガード（単一プロセス内のミリ秒単位連打を即座にブロック）
    if (idempotencyCache.has(trimmedKey)) {
      return NextResponse.json(
        {
          success: false,
          outcomeStatus: 'FAILED',
          errorCode: 'DUPLICATE_REQUEST',
          errorMessage:
            '同一の一意キー（idempotencyKey）での並行リクエストが検出されました。二重送信防止のため拒否されました。',
        },
        { status: 409 }
      );
    }

    // 8.2 アカウント単位の短時間連続実行ガード（5秒間隔デバウンス）
    const lastPostTime = recentTestPosts.get(accountId) || 0;
    if (now - lastPostTime < 5000) {
      return NextResponse.json(
        {
          success: false,
          outcomeStatus: 'FAILED',
          errorCode: 'RATE_LIMITED',
          errorMessage: '二重実行防止のため、5秒以上間隔を空けてから再試行してください。',
        },
        { status: 429 }
      );
    }

    // 8.3 異なる一意キーであっても同一本文の直近連投・重複送信を防止（60秒間同一内容ガード）
    const contentSignature = `${accountId}:${text.trim().toLowerCase()}`;
    cleanExpiredContentHashes(now);

    if (recentContentHashes.has(contentSignature)) {
      return NextResponse.json(
        {
          success: false,
          outcomeStatus: 'FAILED',
          errorCode: 'DUPLICATE_CONTENT',
          errorMessage:
            '同一アカウントで同一内容のテスト投稿が直近（60秒以内）に実行中または完了しています。意図しない連投・二重投稿防止のため拒否されました。',
        },
        { status: 409 }
      );
    }

    // 8.4 認証キー設定チェック
    if (!account.apiKey || !account.apiSecret || !account.accessToken || !account.accessSecret) {
      return NextResponse.json(
        {
          success: false,
          outcomeStatus: 'FAILED',
          errorCode: 'INVALID_CREDENTIALS',
          errorMessage: 'APIキー認証情報が設定されていません。基本設定でAPIキーを登録してください。',
        },
        { status: 400 }
      );
    }

    // 8.5 DBレベルでの原子的実行権確保（ワンタイム承認バインド & アドバイザリロック & 先行PROCESSING）
    // 8.5 DBレベルでの原子的実行権確保（スロット枠保証 & ワンタイム承認バインド & アドバイザリロック & 先行PROCESSING）
    // PostgreSQL トランザクション分離とアドバイザリロック（slotScope & approvalToken & idempotencyKey）により、
    // 複数タブ・複数サーバーレスインスタンス・同時リクエストが発生しても、
    // 1つのテスト枠（スロット）および1つの承認につき最大1件しか送信権（PROCESSINGレコード）を取得できないことをDBエンジンレベルで保証する。
    const slotScope = getTestSlotScope();
    const reservation = await acquireTestPostReservation({
      prisma,
      xAccountId: account.id,
      idempotencyKey: trimmedKey,
      approvalToken: approvalTokenKey,
      slotScope,
      postType: 'TEST_NORMAL_POST',
      targetHandle: null,
      originalPostId: null,
    }).catch((resErr) => {
      console.error('Failed to acquire test post reservation:', resErr);
      return null;
    });

    if (!reservation) {
      return NextResponse.json(
        {
          success: false,
          outcomeStatus: 'FAILED',
          errorCode: 'RESERVATION_FAILED',
          errorMessage: 'テスト投稿の実行権確保に失敗しました。時間をおいて再試行してください。',
        },
        { status: 500 }
      );
    }

    if (!reservation.acquired) {
      if (reservation.reason === 'TEST_SLOT_ALREADY_USED') {
        return NextResponse.json(
          {
            success: false,
            outcomeStatus: 'FAILED',
            errorCode: 'TEST_SLOT_ALREADY_USED',
            errorMessage:
              `このテスト実行枠（スロット: ${slotScope}）は既に実行中または完了しています（状態: ${reservation.existingStatus}）。アカウントあたりのテスト実行回数は最大1回に厳格に制限されています。`,
            tweetId: reservation.existingTweetId || undefined,
          },
          { status: 409 }
        );
      }

      if (reservation.reason === 'APPROVAL_ALREADY_USED') {
        return NextResponse.json(
          {
            success: false,
            outcomeStatus: 'FAILED',
            errorCode: 'APPROVAL_ALREADY_USED',
            errorMessage:
              `このワンタイム承認は既に使用済みまたは実行中です（状態: ${reservation.existingStatus}）。1承認につき実行権の獲得は最大1回に厳格に制限されています。`,
            tweetId: reservation.existingTweetId || undefined,
          },
          { status: 409 }
        );
      }

      return NextResponse.json(
        {
          success: false,
          outcomeStatus: 'FAILED',
          errorCode: 'DUPLICATE_REQUEST',
          errorMessage:
            reservation.reason === 'CONCURRENT_REQUEST'
              ? '同一の一意キーまたは承認トークンでの並行リクエストが検出されました。二重送信防止のため拒否されました。'
              : `同一の一意キー（idempotencyKey）でのリクエストが既に実行中または完了済みです（状態: ${reservation.existingStatus}）。二重送信防止のため拒否されました。`,
          tweetId: reservation.existingTweetId || undefined,
        },
        { status: 409 }
      );
    }

    // メモリキャッシュとデバウンス、コンテンツシグネチャのセット（DB確保成功時）
    idempotencyCache.set(trimmedKey, now);
    recentContentHashes.set(contentSignature, now);
    recentTestPosts.set(accountId, now);

    // 9. コスト見積もりの事前計算（xApiPricing.ts準拠・Write専用通常投稿）
    const estimatedCostUsd = estimatePostCreateCost(false).estimatedUsd; // URLなし通常投稿: $0.015

    // 10. 1件限定テスト投稿の実行（OAuth 1.0a 認証・URLなし通常投稿のみ）
    // ※この時点でDB上は 'PROCESSING' として排他確保されているため、他リクエストは一切実行できない
    const result = await postTestTweet({
      apiKey: decryptSecret(account.apiKey),
      apiSecret: decryptSecret(account.apiSecret),
      accessToken: decryptSecret(account.accessToken),
      accessSecret: decryptSecret(account.accessSecret),
      text: text.trim(),
      quoteTweetId: undefined, // 引用投稿は完全禁止
    });

    // 11. 実行結果に応じた状態更新（SUCCESS / FAILED / UNKNOWN）
    const finalStatus = result.outcomeStatus || (result.success ? 'SUCCESS' : 'FAILED');
    await updateTestPostReservationStatus({
      prisma,
      logId: reservation.logId,
      status: finalStatus,
      newPostId: result.tweetId || null,
      errorDetail: result.errorMessage || result.errorDetail || null,
    }).catch((logErr) => console.error('Failed to update test PostLog status:', logErr));

    // 12. 成功・失敗・結果不明の明確な判定とレスポンス返却
    if (result.success && result.tweetId) {
      // 成功時のみ日次カウントをインクリメント（JST日付付与）
      await prisma.xAccount.update({
        where: { id: account.id },
        data: { dailyPostCount: { increment: 1 }, lastPostDate: todayJst },
      }).catch(() => {});

      const cleanHandle = account.handle?.replace(/^@/, '') || '';
      const tweetUrl = `https://x.com/${cleanHandle}/status/${result.tweetId}`;

      return NextResponse.json({
        success: true,
        outcomeStatus: 'SUCCESS',
        tweetId: result.tweetId,
        text: result.text,
        isQuote: false,
        tweetUrl,
        estimatedCostUsd,
      });
    } else if (result.outcomeStatus === 'UNKNOWN') {
      // 通信タイムアウト / ソケット切断時: 二重投稿防止のため自動再投稿を禁止し、手動確認を要求
      return NextResponse.json(
        {
          success: false,
          outcomeStatus: 'UNKNOWN',
          errorCode: result.errorCode,
          errorMessage: result.errorMessage,
          autoRetryProhibited: true,
          detail:
            '通信タイムアウトまたはソケット切断によりAPI結果が不明です。二重投稿防止のため自動再投稿は禁止されています。X上の投稿状況を手動で確認してください。',
          httpStatus: result.httpStatus,
          estimatedCostUsd,
        },
        { status: 504 }
      );
    } else {
      // 明確なAPI失敗または検証エラー
      const statusCode =
        result.errorCode === 'PAYMENT_REQUIRED'
          ? 402
          : result.errorCode === 'WRITE_PERMISSION_DENIED'
          ? 403
          : result.errorCode === 'RATE_LIMITED'
          ? 429
          : result.errorCode === 'INVALID_CREDENTIALS'
          ? 401
          : result.errorCode === 'BAD_REQUEST'
          ? 400
          : result.errorCode === 'X_API_UNAVAILABLE'
          ? 503
          : typeof result.httpStatus === 'number' && result.httpStatus >= 400 && result.httpStatus < 600
          ? result.httpStatus
          : 400;

      return NextResponse.json(
        {
          success: false,
          outcomeStatus: 'FAILED',
          errorCode: result.errorCode,
          errorMessage: result.errorMessage,
          httpStatus: result.httpStatus,
          apiErrorCode: result.apiErrorCode,
          errorDetail: result.errorDetail,
          estimatedCostUsd,
        },
        { status: statusCode }
      );
    }
  } catch (error) {
    return NextResponse.json(
      {
        success: false,
        outcomeStatus: 'FAILED',
        errorCode: 'UNKNOWN_ERROR',
        errorMessage: 'テスト投稿処理中にエラーが発生しました。',
      },
      { status: 500 }
    );
  }
}
