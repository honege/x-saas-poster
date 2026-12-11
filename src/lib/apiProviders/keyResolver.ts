/**
 * Shared External API Key Resolution & Free Connection Verification
 * Phase 8-33: Single source of truth for external API key priority
 *   1. Account-level individual API key (ACCOUNT)
 *   2. User-level global API key (GLOBAL)
 *   3. None configured (NONE)
 *
 * Used identically by:
 *  - Account individual settings UI & connection check
 *  - Global settings connection check
 *  - Worker runtime external API key resolution (safety guard preserved)
 */

import { decryptSecret } from '@/lib/crypto';
import type { PostingApiProvider } from '@/lib/apiProviders/pricing';

export type ExternalApiProvider = 'TWITTER_APIS' | 'TWITTERAPI_IO';
export type ResolvedKeySource = 'ACCOUNT' | 'GLOBAL' | 'NONE';

export interface AccountExternalKeyHolder {
  twitterApisApiKey?: string | null;
  twitterApiIoApiKey?: string | null;
}

export interface UserGlobalKeyHolder {
  globalTwitterApisApiKey?: string | null;
  globalTwitterApiIoApiKey?: string | null;
}

export interface ResolvedEncryptedKey {
  source: ResolvedKeySource;
  encryptedKey: string | null;
  label: '個別APIキーを使用' | '共通APIキーを使用' | 'APIキー未登録';
}

export interface ResolvedDecryptedKey {
  source: ResolvedKeySource;
  apiKey: string | null;
  label: '個別APIキーを使用' | '共通APIキーを使用' | 'APIキー未登録';
}

export interface ExternalKeyVerificationResult {
  success: boolean;
  valid: boolean;
  canPost: false;
  httpStatus?: number;
  message: string;
}

function hasNonEmptyString(val?: string | null): val is string {
  return typeof val === 'string' && val.trim().length > 0;
}

/**
 * Resolves the encrypted external API key following strict priority:
 * 1. Account individual key
 * 2. Logged-in user global key
 * 3. None
 */
export function resolveExternalApiKey(
  provider: ExternalApiProvider,
  account?: AccountExternalKeyHolder | null,
  user?: UserGlobalKeyHolder | null
): ResolvedEncryptedKey {
  const accountKey =
    provider === 'TWITTER_APIS'
      ? account?.twitterApisApiKey
      : account?.twitterApiIoApiKey;

  if (hasNonEmptyString(accountKey)) {
    return {
      source: 'ACCOUNT',
      encryptedKey: accountKey,
      label: '個別APIキーを使用',
    };
  }

  const globalKey =
    provider === 'TWITTER_APIS'
      ? user?.globalTwitterApisApiKey
      : user?.globalTwitterApiIoApiKey;

  if (hasNonEmptyString(globalKey)) {
    return {
      source: 'GLOBAL',
      encryptedKey: globalKey,
      label: '共通APIキーを使用',
    };
  }

  return {
    source: 'NONE',
    encryptedKey: null,
    label: 'APIキー未登録',
  };
}

/**
 * Resolves and decrypts the external API key using the exact same priority rule.
 * Never logs raw or encrypted keys.
 */
export function resolveDecryptedExternalApiKey(
  provider: ExternalApiProvider,
  account?: AccountExternalKeyHolder | null,
  user?: UserGlobalKeyHolder | null
): ResolvedDecryptedKey {
  const resolved = resolveExternalApiKey(provider, account, user);
  if (!resolved.encryptedKey) {
    return {
      source: 'NONE',
      apiKey: null,
      label: 'APIキー未登録',
    };
  }

  const decrypted = decryptSecret(resolved.encryptedKey);
  return {
    source: resolved.source,
    apiKey: decrypted,
    label: resolved.label,
  };
}

export interface AccountPostingReadiness {
  provider: PostingApiProvider;
  apiKeySource: 'OFFICIAL_BYOK' | ResolvedKeySource;
  apiKeyStatusLabel: string;
  writeAuthStatus: 'OFFICIAL_OAUTH_READY' | 'UNSUPPORTED_SESSION_ONLY' | 'MISSING_CREDENTIALS';
  writeAuthStatusLabel: string;
  canAutoPost: boolean;
  autoPostAvailabilityLabel: string;
}

/**
 * Evaluates 3-item posting readiness for an account across Official / TwitterAPIs / TwitterAPI.io.
 * External APIs require official sanctioned write auth (no cookies/passwords/proxies) to be enabled;
 * while neither provider supports official OAuth write auth, canAutoPost remains strictly false.
 */
export function evaluateAccountPostingReadiness(
  provider: PostingApiProvider,
  account?: (AccountExternalKeyHolder & {
    apiKey?: string | null;
    apiSecret?: string | null;
    accessToken?: string | null;
    accessSecret?: string | null;
  }) | null,
  user?: UserGlobalKeyHolder | null
): AccountPostingReadiness {
  if (provider === 'OFFICIAL') {
    const hasByok = Boolean(
      hasNonEmptyString(account?.apiKey) &&
        hasNonEmptyString(account?.apiSecret) &&
        hasNonEmptyString(account?.accessToken) &&
        hasNonEmptyString(account?.accessSecret)
    );
    return {
      provider: 'OFFICIAL',
      apiKeySource: hasByok ? 'OFFICIAL_BYOK' : 'NONE',
      apiKeyStatusLabel: hasByok ? '公式BYOK設定済み' : '公式BYOK未設定',
      writeAuthStatus: hasByok ? 'OFFICIAL_OAUTH_READY' : 'MISSING_CREDENTIALS',
      writeAuthStatusLabel: hasByok ? '公式OAuth（BYOK）認証済み' : '未設定（公式認証キー不足）',
      canAutoPost: hasByok,
      autoPostAvailabilityLabel: hasByok
        ? '✅ 自動投稿利用可能（X公式API）'
        : '⚠️ 自動投稿不可（公式BYOKキー未設定）',
    };
  }

  const resolved = resolveExternalApiKey(provider, account, user);
  const apiKeyStatusLabel =
    resolved.source === 'ACCOUNT'
      ? '個別APIキーを使用（登録済み）'
      : resolved.source === 'GLOBAL'
      ? '共通APIキーを使用（登録済み）'
      : 'APIキー未登録';

  const writeAuthStatusLabel =
    provider === 'TWITTER_APIS'
      ? '未認証（公式OAuth非対応・Cookieセッション方式のため実投稿ガード中）'
      : '未認証（公式OAuth非対応・Cookie＋プロキシ方式のため実投稿ガード中）';

  return {
    provider,
    apiKeySource: resolved.source,
    apiKeyStatusLabel,
    writeAuthStatus: 'UNSUPPORTED_SESSION_ONLY',
    writeAuthStatusLabel,
    canAutoPost: false,
    autoPostAvailabilityLabel: '🚫 投稿利用不可（Write Session未認証・安全ガード中）',
  };
}

/**
 * Executes a free, non-posting administrative endpoint check for TwitterAPIs or TwitterAPI.io.
 * Never persists any key to DB and never exposes the raw key in logs or return values.
 */
export async function verifyExternalApiKeyConnection(
  provider: ExternalApiProvider,
  rawApiKey: string,
  options?: {
    sourceNote?: string;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  }
): Promise<ExternalKeyVerificationResult> {
  const trimmedKey = typeof rawApiKey === 'string' ? rawApiKey.trim() : '';
  if (!trimmedKey) {
    return {
      success: false,
      valid: false,
      canPost: false,
      message: '⚠️ APIキーを入力してください。',
    };
  }

  const fetchFn = options?.fetchImpl || fetch;
  const timeoutMs = options?.timeoutMs ?? 6000;
  const sourcePrefix = options?.sourceNote ? `【${options.sourceNote}】` : '';

  const isTwitterApis = provider === 'TWITTER_APIS';
  const providerLabel = isTwitterApis ? 'TwitterAPIs' : 'TwitterAPI.io';
  const url = isTwitterApis
    ? 'https://api.twitterapis.com/account/me'
    : 'https://api.twitterapi.io/oapi/my/info';
  const headers: Record<string, string> = isTwitterApis
    ? {
        Authorization: `Bearer ${trimmedKey}`,
        'User-Agent': 'X-Driver/1.0',
      }
    : {
        'X-API-Key': trimmedKey,
        'User-Agent': 'X-Driver/1.0',
      };

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    const res = await fetchFn(url, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      let credits = '有効';
      if (isTwitterApis) {
        if (data?.credits !== undefined) {
          credits = `$${data.credits}`;
        } else if (data?.balance !== undefined) {
          credits = `$${data.balance}`;
        } else if (data?.data?.credits !== undefined) {
          credits = `$${data.data.credits}`;
        } else if (data?.data?.balance !== undefined) {
          credits = `$${data.data.balance}`;
        }
      } else {
        if (data?.recharge_credits !== undefined) {
          credits = `${data.recharge_credits} credits`;
        } else if (data?.credits !== undefined) {
          credits = `${data.credits} credits`;
        } else if (data?.data?.recharge_credits !== undefined) {
          credits = `${data.data.recharge_credits} credits`;
        } else if (data?.data?.credits !== undefined) {
          credits = `${data.data.credits} credits`;
        }
      }

      const guardDetail = isTwitterApis
        ? 'ただしXアカウントの投稿権限(Write Session)は未認証のため【投稿利用不可】です。'
        : 'ただしXアカウントの投稿権限(Write Session)は未設定のため【投稿利用不可】です。';

      return {
        success: true,
        valid: true,
        canPost: false,
        httpStatus: res.status,
        message: `✅ ${sourcePrefix}${providerLabel} APIキー疎通確認: 成功 (残高: ${credits})。${guardDetail}`,
      };
    }

    if (res.status === 401) {
      return {
        success: true,
        valid: false,
        canPost: false,
        httpStatus: 401,
        message: `❌ ${sourcePrefix}${providerLabel} APIキー認証エラー (401): APIキーが無効または失効しています。`,
      };
    }

    if (res.status === 403) {
      return {
        success: true,
        valid: false,
        canPost: false,
        httpStatus: 403,
        message: `❌ ${sourcePrefix}${providerLabel} アクセス拒否 (403): 権限がありません。APIキーの設定を確認してください。`,
      };
    }

    if (res.status === 404) {
      return {
        success: true,
        valid: false,
        canPost: false,
        httpStatus: 404,
        message: `❌ ${sourcePrefix}${providerLabel} エンドポイント未検出 (404): URLを確認してください。`,
      };
    }

    return {
      success: true,
      valid: false,
      canPost: false,
      httpStatus: res.status,
      message: `⚠️ ${sourcePrefix}${providerLabel} 応答エラー (HTTP ${res.status})`,
    };
  } catch (fetchErr: any) {
    if (fetchErr?.name === 'AbortError') {
      return {
        success: false,
        valid: false,
        canPost: false,
        message: `⚠️ ${sourcePrefix}${providerLabel} サーバーへの接続がタイムアウトしました。`,
      };
    }
    return {
      success: false,
      valid: false,
      canPost: false,
      message: `❌ ${sourcePrefix}${providerLabel} 接続失敗: ${fetchErr?.message || '通信エラー'}`,
    };
  }
}
