/**
 * Phase 8-37: Scoped One-Shot TwitterAPIs Verification Service (@kowai0012 ONLY)
 *
 * Security & Isolation Invariants:
 * - Strictly locked to @kowai0012 (ID: e1bb219c-e5fb-4ef9-bf34-59b946192629); all other 7 accounts rejected (403)
 * - Uses TwitterAPIs Per-request credentials (x-auth-token + x-ct0) strictly in-memory for 1 single call
 * - NEVER persists auth_token or ct0 to DB, PostLog, browser storage, or logs
 * - NEVER touches NormalPostStock, PostJob, XAccount ON/OFF, or postingApiProvider
 * - NEVER auto-retries on failure; enforces idempotency key + CSRF origin check + explicit owner risk consent
 */

import { twitterApisPosterAdapter, UnifiedPostOutput } from '@/lib/apiProviders/adapters';
import {
  resolveDecryptedExternalApiKey,
  verifyExternalApiKeyConnection,
  AccountExternalKeyHolder,
  UserGlobalKeyHolder,
} from '@/lib/apiProviders/keyResolver';

export const TWITTERAPIS_TEST_ALLOWED_ACCOUNT_ID = 'e1bb219c-e5fb-4ef9-bf34-59b946192629';
export const TWITTERAPIS_TEST_ALLOWED_HANDLE = '@kowai0012';
export const TWITTERAPIS_TEST_FIXED_TEXT = 'X-Driver 外部API接続テスト';
export const TWITTERAPIS_TEST_COST_USD = 0.0016;

export function normalizeXHandle(handle?: string | null): string {
  const raw = (handle || '').trim().toLowerCase();
  if (!raw) return '';
  return raw.startsWith('@') ? raw : `@${raw}`;
}

export function isAllowedKowaiTargetAccount(account?: { id?: string; handle?: string | null } | null): boolean {
  if (!account || !account.id) return false;
  return (
    account.id === TWITTERAPIS_TEST_ALLOWED_ACCOUNT_ID &&
    normalizeXHandle(account.handle) === TWITTERAPIS_TEST_ALLOWED_HANDLE
  );
}

/**
 * Validates same-origin CSRF protection for state-changing POST requests.
 */
export function validateSameOriginCsrf(headers: Headers): { ok: boolean; reason?: string } {
  const host = (headers.get('x-forwarded-host') || headers.get('host') || '').trim().toLowerCase();
  const origin = (headers.get('origin') || '').trim().toLowerCase();
  const referer = (headers.get('referer') || '').trim().toLowerCase();

  if (!host) {
    return { ok: false, reason: 'Hostヘッダーが欠落しているためCSRF検証に失敗しました。' };
  }

  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      if (originHost !== host) {
        return { ok: false, reason: '不正なOriginからのリクエスト（CSRF保護により拒否されました）。' };
      }
      return { ok: true };
    } catch {
      return { ok: false, reason: 'Originヘッダーの形式が不正です。' };
    }
  }

  if (referer) {
    try {
      const refHost = new URL(referer).host.toLowerCase();
      if (refHost !== host) {
        return { ok: false, reason: '不正なRefererからのリクエスト（CSRF保護により拒否されました）。' };
      }
      return { ok: true };
    } catch {
      return { ok: false, reason: 'Refererヘッダーの形式が不正です。' };
    }
  }

  return { ok: false, reason: 'Origin/Refererヘッダーが確認できないため送信を拒否しました。' };
}

export interface EphemeralTokenValidationResult {
  ok: boolean;
  error?: string;
}

/**
 * Validates format of ephemeral per-request cookies without logging or echoing their values.
 */
export function validateEphemeralSessionInputs(
  authToken: unknown,
  ct0: unknown
): EphemeralTokenValidationResult {
  if (typeof authToken !== 'string' || typeof ct0 !== 'string') {
    return { ok: false, error: 'auth_token と ct0 の両方を入力してください。' };
  }
  const a = authToken.trim();
  const c = ct0.trim();
  if (!a || !c) {
    return { ok: false, error: 'auth_token と ct0 の両方が必須です（片方のみでは認証できません）。' };
  }
  if (/[\s\r\n\0]/.test(a) || /[\s\r\n\0]/.test(c)) {
    return { ok: false, error: 'auth_token または ct0 に不正な空白・改行文字が含まれています。' };
  }
  if (a.length < 16 || c.length < 16 || a.length > 512 || c.length > 512) {
    return { ok: false, error: 'auth_token または ct0 の形式（長さ）が正しくありません。x.comのCookie値を再確認してください。' };
  }
  return { ok: true };
}

export interface OneShotTestRequestBody {
  authToken?: unknown;
  ct0?: unknown;
  riskAcknowledged?: unknown;
  identityConfirmed?: unknown;
  executeConfirmed?: unknown;
  confirmHandle?: unknown;
  idempotencyKey?: unknown;
}

export interface OneShotTestExecutionResult {
  statusCode: number;
  success: boolean;
  outcome: 'SUCCESS' | 'FAILED' | 'INDETERMINATE';
  targetHandle: string;
  apiProvider: 'TWITTER_APIS';
  text: string;
  estimatedCostUsd: number;
  httpStatus?: number;
  postId?: string;
  postUrl?: string;
  keySourceLabel?: string;
  errorCode?: string;
  errorMessage?: string;
}

// In-memory single-use idempotency & cooldown store (prevents replay / double-click)
const usedIdempotencyKeys = new Map<string, number>();
const lastAttemptByAccount = new Map<string, number>();
const IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;
const COOLDOWN_MS = 15 * 1000;

export function resetOneShotReplayCacheForTest() {
  usedIdempotencyKeys.clear();
  lastAttemptByAccount.clear();
}

function purgeExpiredReplayCache(now: number) {
  for (const [k, ts] of usedIdempotencyKeys.entries()) {
    if (now - ts > IDEMPOTENCY_TTL_MS) {
      usedIdempotencyKeys.delete(k);
    }
  }
}

/**
 * Executes a single, owner-approved, strictly scoped TwitterAPIs post for @kowai0012.
 * Never persists authToken/ct0, never consumes stocks, never modifies jobs or account settings.
 */
export async function executeKowaiTwitterApisOneShotTest(params: {
  account: { id: string; handle: string } & AccountExternalKeyHolder;
  user: UserGlobalKeyHolder | null;
  body: OneShotTestRequestBody;
  fetchImpl?: typeof fetch;
  nowMs?: number;
}): Promise<OneShotTestExecutionResult> {
  const now = params.nowMs ?? Date.now();
  purgeExpiredReplayCache(now);

  // 1. Strict @kowai0012 account lock
  if (!isAllowedKowaiTargetAccount(params.account)) {
    return {
      statusCode: 403,
      success: false,
      outcome: 'FAILED',
      targetHandle: params.account.handle,
      apiProvider: 'TWITTER_APIS',
      text: TWITTERAPIS_TEST_FIXED_TEXT,
      estimatedCostUsd: 0,
      errorCode: 'FORBIDDEN_ACCOUNT_SCOPE',
      errorMessage: 'この検証経路は @kowai0012 専用です。他のアカウントからは利用できません。',
    };
  }

  // 2. Explicit owner consent & target identity confirmation
  if (params.body.riskAcknowledged !== true) {
    return {
      statusCode: 400,
      success: false,
      outcome: 'FAILED',
      targetHandle: TWITTERAPIS_TEST_ALLOWED_HANDLE,
      apiProvider: 'TWITTER_APIS',
      text: TWITTERAPIS_TEST_FIXED_TEXT,
      estimatedCostUsd: 0,
      errorCode: 'RISK_CONSENT_REQUIRED',
      errorMessage: '第三者（TwitterAPIs）への一時セッション情報送信リスクへの明示的了承が必要です。',
    };
  }

  if (
    params.body.identityConfirmed !== true ||
    normalizeXHandle(String(params.body.confirmHandle || '')) !== TWITTERAPIS_TEST_ALLOWED_HANDLE
  ) {
    return {
      statusCode: 400,
      success: false,
      outcome: 'FAILED',
      targetHandle: TWITTERAPIS_TEST_ALLOWED_HANDLE,
      apiProvider: 'TWITTER_APIS',
      text: TWITTERAPIS_TEST_FIXED_TEXT,
      estimatedCostUsd: 0,
      errorCode: 'IDENTITY_CONFIRMATION_REQUIRED',
      errorMessage: '投稿先 @kowai0012 の本人確認が完了していないため送信できません。',
    };
  }

  if (params.body.executeConfirmed !== true) {
    return {
      statusCode: 400,
      success: false,
      outcome: 'FAILED',
      targetHandle: TWITTERAPIS_TEST_ALLOWED_HANDLE,
      apiProvider: 'TWITTER_APIS',
      text: TWITTERAPIS_TEST_FIXED_TEXT,
      estimatedCostUsd: 0,
      errorCode: 'EXECUTE_APPROVAL_REQUIRED',
      errorMessage: '実送信の最終承認が必要です。',
    };
  }

  // 3. Idempotency & rapid-resend prevention (no duplicate sends, no auto-retry)
  const idempotencyKey =
    typeof params.body.idempotencyKey === 'string' ? params.body.idempotencyKey.trim() : '';
  if (!idempotencyKey || idempotencyKey.length < 8) {
    return {
      statusCode: 400,
      success: false,
      outcome: 'FAILED',
      targetHandle: TWITTERAPIS_TEST_ALLOWED_HANDLE,
      apiProvider: 'TWITTER_APIS',
      text: TWITTERAPIS_TEST_FIXED_TEXT,
      estimatedCostUsd: 0,
      errorCode: 'MISSING_IDEMPOTENCY_KEY',
      errorMessage: '再送防止キー（idempotencyKey）が不足しています。',
    };
  }

  if (usedIdempotencyKeys.has(idempotencyKey)) {
    return {
      statusCode: 409,
      success: false,
      outcome: 'FAILED',
      targetHandle: TWITTERAPIS_TEST_ALLOWED_HANDLE,
      apiProvider: 'TWITTER_APIS',
      text: TWITTERAPIS_TEST_FIXED_TEXT,
      estimatedCostUsd: 0,
      errorCode: 'DUPLICATE_REQUEST_BLOCKED',
      errorMessage: '同一の検証リクエストはすでに処理済みです（二重送信防止のため遮断しました）。',
    };
  }

  const lastAttempt = lastAttemptByAccount.get(params.account.id);
  if (lastAttempt && now - lastAttempt < COOLDOWN_MS) {
    return {
      statusCode: 429,
      success: false,
      outcome: 'FAILED',
      targetHandle: TWITTERAPIS_TEST_ALLOWED_HANDLE,
      apiProvider: 'TWITTER_APIS',
      text: TWITTERAPIS_TEST_FIXED_TEXT,
      estimatedCostUsd: 0,
      errorCode: 'COOLDOWN_ACTIVE',
      errorMessage: '連続送信防止のため15秒間待機してから実行してください。',
    };
  }

  // 4. Validate ephemeral per-request tokens (strictly in-memory)
  const tokenCheck = validateEphemeralSessionInputs(params.body.authToken, params.body.ct0);
  if (!tokenCheck.ok) {
    return {
      statusCode: 400,
      success: false,
      outcome: 'FAILED',
      targetHandle: TWITTERAPIS_TEST_ALLOWED_HANDLE,
      apiProvider: 'TWITTER_APIS',
      text: TWITTERAPIS_TEST_FIXED_TEXT,
      estimatedCostUsd: 0,
      errorCode: 'INVALID_EPHEMERAL_SESSION',
      errorMessage: tokenCheck.error,
    };
  }

  // 5. Resolve existing TwitterAPIs API key (individual -> user global)
  const resolvedKey = resolveDecryptedExternalApiKey('TWITTER_APIS', params.account, params.user);
  if (resolvedKey.source === 'NONE' || !resolvedKey.apiKey) {
    return {
      statusCode: 400,
      success: false,
      outcome: 'FAILED',
      targetHandle: TWITTERAPIS_TEST_ALLOWED_HANDLE,
      apiProvider: 'TWITTER_APIS',
      text: TWITTERAPIS_TEST_FIXED_TEXT,
      estimatedCostUsd: 0,
      errorCode: 'TWITTER_APIS_KEY_NOT_CONFIGURED',
      errorMessage: 'TwitterAPIsの共通APIキーまたは個別APIキーが登録されていません。',
    };
  }

  // 6. Pre-flight free check: confirm TwitterAPIs API key is valid BEFORE attempting paid write
  const preflight = await verifyExternalApiKeyConnection('TWITTER_APIS', resolvedKey.apiKey, {
    sourceNote: resolvedKey.label,
    fetchImpl: params.fetchImpl,
  });
  if (!preflight.valid) {
    return {
      statusCode: 400,
      success: false,
      outcome: 'FAILED',
      targetHandle: TWITTERAPIS_TEST_ALLOWED_HANDLE,
      apiProvider: 'TWITTER_APIS',
      text: TWITTERAPIS_TEST_FIXED_TEXT,
      estimatedCostUsd: 0,
      httpStatus: preflight.httpStatus,
      keySourceLabel: resolvedKey.label,
      errorCode: 'API_KEY_PREFLIGHT_FAILED',
      errorMessage: `事前APIキー確認失敗: ${preflight.message}`,
    };
  }

  // Lock replay key & cooldown immediately before outbound write
  usedIdempotencyKeys.set(idempotencyKey, now);
  lastAttemptByAccount.set(params.account.id, now);

  // 7. Execute single post through existing TwitterAPIs adapter with ephemeral per-request credentials
  const postRes: UnifiedPostOutput = await twitterApisPosterAdapter.post({
    xAccountId: params.account.id,
    text: TWITTERAPIS_TEST_FIXED_TEXT,
    credentials: {
      externalApiKey: resolvedKey.apiKey,
    },
    ephemeralPerRequestSession: {
      authToken: String(params.body.authToken).trim(),
      ct0: String(params.body.ct0).trim(),
      verifiedTargetAccountId: params.account.id,
      ownerRiskAcknowledged: true,
    },
    fetchMock: params.fetchImpl as any,
  });

  if (postRes.outcome === 'SUCCESS' && postRes.postId) {
    const postUrl =
      postRes.postUrl || `https://x.com/kowai0012/status/${postRes.postId}`;
    return {
      statusCode: 200,
      success: true,
      outcome: 'SUCCESS',
      targetHandle: TWITTERAPIS_TEST_ALLOWED_HANDLE,
      apiProvider: 'TWITTER_APIS',
      text: TWITTERAPIS_TEST_FIXED_TEXT,
      estimatedCostUsd: postRes.costEstimatedUsd,
      httpStatus: postRes.httpStatus,
      postId: postRes.postId,
      postUrl,
      keySourceLabel: resolvedKey.label,
    };
  }

  return {
    statusCode: postRes.outcome === 'INDETERMINATE' ? 504 : 400,
    success: false,
    outcome: postRes.outcome,
    targetHandle: TWITTERAPIS_TEST_ALLOWED_HANDLE,
    apiProvider: 'TWITTER_APIS',
    text: TWITTERAPIS_TEST_FIXED_TEXT,
    estimatedCostUsd: 0,
    httpStatus: postRes.httpStatus,
    keySourceLabel: resolvedKey.label,
    errorCode: postRes.errorCode || 'TWITTER_APIS_POST_FAILED',
    errorMessage: postRes.errorMessage || 'TwitterAPIs テスト投稿に失敗しました。',
  };
}
