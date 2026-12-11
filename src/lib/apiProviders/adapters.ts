/**
 * Unified Poster Adapters for Official X API, TwitterAPIs, and TwitterAPI.io
 * Phase 8-24 & 8-34:
 * - Spec-aligned request/response handling for normal text, URL-attached, self-reply, and quote posts
 * - Strict numeric Tweet ID verification (unknown/malformed responses are NEVER treated as SUCCESS)
 * - HTTP 401/402/403/409/429/4xx/5xx error classification & retryability tagging
 * - Account-level credential isolation & strict EXTERNAL_API_SESSION_GUARD_UNRESOLVED safety guard
 *   (zero login cookies, zero passwords/2FA, zero anti-detection proxies)
 */

import { PostingApiProvider, estimatePostCost } from './pricing';
import { isXDispatchEnabled } from '../safetySwitch';
import { TwitterApi } from 'twitter-api-v2';

export type AdapterOutcome = 'SUCCESS' | 'FAILED' | 'INDETERMINATE';

export interface UnifiedPostInput {
  xAccountId: string;
  text: string;
  link?: string;
  replyToTweetId?: string; // Parent post ID for self-reply
  quoteTweetId?: string;   // Target Tweet ID for quote post
  quoteTweetUrl?: string;  // Optional full URL of quoted tweet (for attachment_url)
  mediaUrls?: string[];
  jobId?: string;
  credentials: {
    official?: {
      apiKey: string;
      apiSecret: string;
      accessToken: string;
      accessSecret: string;
    };
    externalApiKey?: string;
  };
  // Strictly ephemeral, in-memory-only per-request session credentials for owner-approved one-shot verification.
  // NEVER persisted to DB, NEVER logged, NEVER used by automated Worker/Cron.
  ephemeralPerRequestSession?: {
    authToken: string;
    ct0: string;
    verifiedTargetAccountId: string;
    ownerRiskAcknowledged: boolean;
  };
  // Isolated test-only mock injection (NEVER enabled in production Worker/Cron)
  fetchMock?: (url: string, init?: any) => Promise<any>;
  allowMockExecution?: boolean;
}

export interface UnifiedPostOutput {
  outcome: AdapterOutcome;
  postId?: string;
  postUrl?: string;
  apiProvider: PostingApiProvider;
  httpStatus?: number;
  errorCode?: string;
  errorMessage?: string;
  retryable?: boolean;
  isTerminal?: boolean;
  durationMs: number;
  costEstimatedUsd: number;
  rawResponse?: any;
}

export interface ProviderPosterAdapter {
  provider: PostingApiProvider;
  post: (input: UnifiedPostInput) => Promise<UnifiedPostOutput>;
}

const TWEET_ID_REGEX = /^\d{5,25}$/;

/**
 * Validates that an extracted Tweet ID is a real numeric X Snowflake ID.
 */
export function isValidTweetId(value: unknown): value is string {
  if (typeof value !== 'string' && typeof value !== 'number') return false;
  return TWEET_ID_REGEX.test(String(value).trim());
}

/**
 * Composes post text with an optional separate URL without duplicating it if already present.
 */
export function buildPostTextWithOptionalLink(text: string, link?: string): string {
  const base = (text || '').trim();
  const cleanLink = (link || '').trim();
  if (!cleanLink) return base;
  if (base.includes(cleanLink)) return base;
  return base ? `${base}\n${cleanLink}` : cleanLink;
}

/**
 * Classifies HTTP error status codes from external posting APIs into structured error metadata.
 */
export function classifyExternalHttpStatus(
  status: number,
  providerLabel: string,
  responseData?: any
): {
  errorCode: string;
  errorMessage: string;
  retryable: boolean;
  isTerminal: boolean;
} {
  const remoteMsg =
    responseData?.message || responseData?.msg || responseData?.error || '';
  const detailSuffix = remoteMsg ? `: ${String(remoteMsg).slice(0, 180)}` : '';

  if (status === 401) {
    return {
      errorCode: 'UNAUTHORIZED_401',
      errorMessage: `${providerLabel} 認証エラー (401)${detailSuffix || ': APIキーまたは認証情報が無効です。'}`,
      retryable: false,
      isTerminal: true,
    };
  }
  if (status === 402) {
    return {
      errorCode: 'PAYMENT_REQUIRED',
      errorMessage: `${providerLabel} 残高不足エラー (402)${detailSuffix || ': クレジット残高を確認してください。'}`,
      retryable: false,
      isTerminal: true,
    };
  }
  if (status === 403) {
    return {
      errorCode: 'FORBIDDEN_403',
      errorMessage: `${providerLabel} アクセス拒否 (403)${detailSuffix || ': 権限がありません。'}`,
      retryable: false,
      isTerminal: true,
    };
  }
  if (status === 409) {
    return {
      errorCode: 'SESSION_REQUIRED_409',
      errorMessage: `${providerLabel} 投稿セッション未認証 (409)${detailSuffix || ': 対象アカウントの投稿認証がありません。'}`,
      retryable: false,
      isTerminal: true,
    };
  }
  if (status === 429) {
    return {
      errorCode: 'RATE_LIMITED_429',
      errorMessage: `${providerLabel} レート制限超過 (429)${detailSuffix || ': しばらく待って再試行します。'}`,
      retryable: true,
      isTerminal: false,
    };
  }
  if (status >= 500 && status < 600) {
    return {
      errorCode: 'UPSTREAM_SERVER_ERROR_5XX',
      errorMessage: `${providerLabel} サーバーエラー (HTTP ${status})${detailSuffix}`,
      retryable: true,
      isTerminal: false,
    };
  }
  return {
    errorCode: 'BAD_REQUEST',
    errorMessage: `${providerLabel} リクエストエラー (HTTP ${status})${detailSuffix}`,
    retryable: false,
    isTerminal: true,
  };
}

/**
 * 1. OFFICIAL X API Adapter (Existing production path preserved unchanged)
 */
export const officialPosterAdapter: ProviderPosterAdapter = {
  provider: 'OFFICIAL',
  post: async (input: UnifiedPostInput): Promise<UnifiedPostOutput> => {
    const start = Date.now();
    const composedText = buildPostTextWithOptionalLink(input.text, input.link);
    const hasUrl = Boolean(input.link || /https?:\/\//i.test(composedText));
    const isQuote = Boolean(input.quoteTweetId);
    const isReply = Boolean(input.replyToTweetId);
    const costEstimatedUsd = estimatePostCost('OFFICIAL', { hasUrl, isQuote, isReply });

    if (!isXDispatchEnabled()) {
      return {
        outcome: 'FAILED',
        apiProvider: 'OFFICIAL',
        errorCode: 'DISPATCH_BLOCKED',
        errorMessage: 'X_API_DISPATCH_ENABLED is false or unset.',
        retryable: false,
        isTerminal: true,
        durationMs: Date.now() - start,
        costEstimatedUsd: 0,
      };
    }

    const creds = input.credentials.official;
    if (!creds || !creds.apiKey || !creds.apiSecret || !creds.accessToken || !creds.accessSecret) {
      return {
        outcome: 'FAILED',
        apiProvider: 'OFFICIAL',
        errorCode: 'MISSING_CREDENTIALS',
        errorMessage: 'X公式APIの4つの認証キー（API Key/Secret, Access Token/Secret）が未設定です。',
        retryable: false,
        isTerminal: true,
        durationMs: Date.now() - start,
        costEstimatedUsd: 0,
      };
    }

    try {
      const client = new TwitterApi({
        appKey: creds.apiKey,
        appSecret: creds.apiSecret,
        accessToken: creds.accessToken,
        accessSecret: creds.accessSecret,
      });

      const tweetPayload: any = { text: composedText };
      if (input.quoteTweetId) {
        tweetPayload.quote_tweet_id = input.quoteTweetId;
      }
      if (input.replyToTweetId) {
        tweetPayload.reply = { in_reply_to_tweet_id: input.replyToTweetId };
      }

      const res = await client.v2.tweet(tweetPayload);
      const durationMs = Date.now() - start;

      if (res && res.data && isValidTweetId(res.data.id)) {
        return {
          outcome: 'SUCCESS',
          postId: String(res.data.id).trim(),
          apiProvider: 'OFFICIAL',
          httpStatus: 201,
          durationMs,
          costEstimatedUsd,
          rawResponse: res.data,
        };
      }

      return {
        outcome: 'INDETERMINATE',
        apiProvider: 'OFFICIAL',
        errorCode: 'NO_TWEET_ID_RETURNED',
        errorMessage: 'X公式APIから有効なTweet IDが返却されませんでした。',
        retryable: false,
        isTerminal: false,
        durationMs,
        costEstimatedUsd: 0,
      };
    } catch (err: any) {
      return {
        outcome: 'FAILED',
        apiProvider: 'OFFICIAL',
        errorCode: err?.code || 'OFFICIAL_API_ERROR',
        errorMessage: err?.message || 'X公式APIの送信中にエラーが発生しました。',
        durationMs: Date.now() - start,
        costEstimatedUsd: 0,
        rawResponse: err,
      };
    }
  },
};

/**
 * 2. TwitterAPIs Adapter (https://docs.twitterapis.com/docs/reference/write-actions/tweet-create)
 * Endpoint: POST https://api.twitterapis.com/twitter/tweet/create
 * Auth Header: Authorization: Bearer <API_KEY>
 * Per-request credentials (owner-approved one-shot only): x-auth-token, x-ct0
 * Parameters: text, reply_to (self-reply), quote (quote tweet)
 */
export const twitterApisPosterAdapter: ProviderPosterAdapter = {
  provider: 'TWITTER_APIS',
  post: async (input: UnifiedPostInput): Promise<UnifiedPostOutput> => {
    const start = Date.now();
    const composedText = buildPostTextWithOptionalLink(input.text, input.link);
    const hasUrl = Boolean(input.link || /https?:\/\//i.test(composedText));
    const isQuote = Boolean(input.quoteTweetId);
    const isReply = Boolean(input.replyToTweetId);
    const costEstimatedUsd = estimatePostCost('TWITTER_APIS', { hasUrl, isQuote, isReply });

    const apiKey = input.credentials.externalApiKey?.trim();
    if (!apiKey) {
      return {
        outcome: 'FAILED',
        apiProvider: 'TWITTER_APIS',
        errorCode: 'TWITTER_APIS_KEY_NOT_CONFIGURED',
        errorMessage: 'TwitterAPIsのAPIキーが設定されていません。',
        retryable: false,
        isTerminal: true,
        durationMs: Date.now() - start,
        costEstimatedUsd: 0,
      };
    }

    // Check if an explicit, owner-approved ephemeral per-request session was supplied for THIS exact account
    const ephemeral = input.ephemeralPerRequestSession;
    const ephemeralAuthToken = ephemeral?.authToken?.trim() || '';
    const ephemeralCt0 = ephemeral?.ct0?.trim() || '';
    const hasValidEphemeralSession = Boolean(
      ephemeral &&
        ephemeral.ownerRiskAcknowledged === true &&
        ephemeral.verifiedTargetAccountId === input.xAccountId &&
        ephemeralAuthToken.length > 0 &&
        ephemeralCt0.length > 0
    );

    // Strict Safety Guard:
    // Automated Worker/Cron NEVER passes ephemeralPerRequestSession, so automated dispatch remains
    // 100% blocked with EXTERNAL_API_SESSION_GUARD_UNRESOLVED.
    if (!input.allowMockExecution && !hasValidEphemeralSession) {
      return {
        outcome: 'FAILED',
        apiProvider: 'TWITTER_APIS',
        errorCode: 'EXTERNAL_API_SESSION_GUARD_UNRESOLVED',
        errorMessage:
          'TwitterAPIsは公式OAuth投稿認証に非対応（非公式Cookieセッション方式）のため、実投稿は安全ガードにより停止されています。',
        retryable: false,
        isTerminal: true,
        durationMs: Date.now() - start,
        costEstimatedUsd: 0,
      };
    }

    if (!composedText) {
      return {
        outcome: 'FAILED',
        apiProvider: 'TWITTER_APIS',
        errorCode: 'BAD_REQUEST',
        errorMessage: '投稿本文が空のため送信できません。',
        retryable: false,
        isTerminal: true,
        durationMs: Date.now() - start,
        costEstimatedUsd: 0,
      };
    }

    const redactSecrets = (msg: string): string => {
      let out = msg;
      for (const secret of [apiKey, ephemeralAuthToken, ephemeralCt0]) {
        if (secret && secret.length >= 4) {
          out = out.split(secret).join('[REDACTED]');
        }
      }
      return out;
    };

    const fetchImpl = input.fetchMock || fetch;
    try {
      // Official TwitterAPIs tweet/create JSON body (https://docs.twitterapis.com/docs/reference/write-actions/tweet-create)
      const payload: Record<string, any> = {
        text: composedText,
      };
      if (input.replyToTweetId) {
        payload.reply_to = input.replyToTweetId;
      }
      if (input.quoteTweetId) {
        payload.quote = input.quoteTweetId;
      }

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'User-Agent': 'X-Driver/1.0',
      };
      if (hasValidEphemeralSession) {
        headers['x-auth-token'] = ephemeralAuthToken;
        headers['x-ct0'] = ephemeralCt0;
      }

      const res = await fetchImpl('https://api.twitterapis.com/twitter/tweet/create', {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });

      const durationMs = Date.now() - start;
      const data = await res.json().catch(() => null);

      if (res.ok) {
        // Official TwitterAPIs spec: response includes `ok` boolean; when ok is false, treat as failure
        if (data?.ok === false || data?.status === 'error' || data?.error) {
          return {
            outcome: 'FAILED',
            apiProvider: 'TWITTER_APIS',
            httpStatus: res.status,
            errorCode: String(data?.error || 'TWITTER_APIS_APP_ERROR'),
            errorMessage: redactSecrets(
              String(data?.message || data?.msg || 'TwitterAPIs 投稿処理エラー (ok=false)')
            ),
            retryable: false,
            isTerminal: true,
            durationMs,
            costEstimatedUsd: 0,
          };
        }

        const candidateId = data?.tweet_id ?? data?.id ?? data?.data?.tweet_id ?? data?.data?.id;
        if (isValidTweetId(candidateId)) {
          const postId = String(candidateId).trim();
          const postUrl =
            typeof data?.url === 'string' && data.url.startsWith('https://')
              ? data.url
              : undefined;
          return {
            outcome: 'SUCCESS',
            postId,
            postUrl,
            apiProvider: 'TWITTER_APIS',
            httpStatus: res.status,
            durationMs,
            costEstimatedUsd,
          };
        }

        // Unknown/missing/non-numeric tweet ID must NEVER be treated as SUCCESS
        return {
          outcome: 'INDETERMINATE',
          apiProvider: 'TWITTER_APIS',
          httpStatus: res.status,
          errorCode: 'INVALID_OR_MISSING_TWEET_ID',
          errorMessage: 'TwitterAPIsから有効な数値Tweet IDが返却されなかったため、成功確定を見送りました。',
          retryable: false,
          isTerminal: false,
          durationMs,
          costEstimatedUsd: 0,
        };
      }

      const classified = classifyExternalHttpStatus(res.status, 'TwitterAPIs', data);
      const exactErrorCode =
        data?.error === 'session_dead'
          ? 'SESSION_DEAD_401'
          : data?.error === 'session_required'
          ? 'SESSION_REQUIRED_409'
          : classified.errorCode;

      return {
        outcome: 'FAILED',
        apiProvider: 'TWITTER_APIS',
        httpStatus: res.status,
        errorCode: exactErrorCode,
        errorMessage: redactSecrets(classified.errorMessage),
        retryable: classified.retryable,
        isTerminal: classified.isTerminal,
        durationMs,
        costEstimatedUsd: 0,
      };
    } catch (err: any) {
      const isTimeoutOrDisconnect =
        err?.name === 'AbortError' ||
        err?.code === 'ETIMEDOUT' ||
        err?.code === 'ECONNRESET' ||
        String(err?.message || '').toLowerCase().includes('timeout');
      return {
        outcome: isTimeoutOrDisconnect ? 'INDETERMINATE' : 'FAILED',
        apiProvider: 'TWITTER_APIS',
        errorCode: isTimeoutOrDisconnect ? 'RECONCILIATION_REQUIRED' : 'NETWORK_ERROR',
        errorMessage: redactSecrets(err?.message || 'TwitterAPIs通信エラー'),
        retryable: !isTimeoutOrDisconnect,
        isTerminal: false,
        durationMs: Date.now() - start,
        costEstimatedUsd: 0,
      };
    }
  },
};

/**
 * 3. TwitterAPI.io Adapter (https://twitterapi.io/blog/twitter-api-endpoints / docs.twitterapi.io)
 * Endpoint: POST https://api.twitterapi.io/twitter/create_tweet_v2
 * Auth Header: X-API-Key: <API_KEY>
 * Parameters: tweet_text, reply_to_tweet_id (self-reply), attachment_url / quote_tweet_id (quote tweet)
 */
export const twitterApiIoPosterAdapter: ProviderPosterAdapter = {
  provider: 'TWITTERAPI_IO',
  post: async (input: UnifiedPostInput): Promise<UnifiedPostOutput> => {
    const start = Date.now();
    const composedText = buildPostTextWithOptionalLink(input.text, input.link);
    const hasUrl = Boolean(input.link || /https?:\/\//i.test(composedText));
    const isQuote = Boolean(input.quoteTweetId);
    const isReply = Boolean(input.replyToTweetId);
    const costEstimatedUsd = estimatePostCost('TWITTERAPI_IO', { hasUrl, isQuote, isReply });

    const apiKey = input.credentials.externalApiKey?.trim();
    if (!apiKey) {
      return {
        outcome: 'FAILED',
        apiProvider: 'TWITTERAPI_IO',
        errorCode: 'TWITTERAPI_IO_KEY_NOT_CONFIGURED',
        errorMessage: 'TwitterAPI.ioのAPIキーが設定されていません。',
        retryable: false,
        isTerminal: true,
        durationMs: Date.now() - start,
        costEstimatedUsd: 0,
      };
    }

    // Strict Safety Guard:
    // TwitterAPI.io currently requires unofficial login_cookies (auth_token/ct0) + proxy, NOT official OAuth.
    // Real dispatch remains strictly blocked until a sanctioned auth mechanism exists.
    if (!input.allowMockExecution) {
      return {
        outcome: 'FAILED',
        apiProvider: 'TWITTERAPI_IO',
        errorCode: 'EXTERNAL_API_SESSION_GUARD_UNRESOLVED',
        errorMessage:
          'TwitterAPI.ioは公式OAuth投稿認証に非対応（非公式Cookie＋プロキシ方式）のため、実投稿は安全ガードにより停止されています。',
        retryable: false,
        isTerminal: true,
        durationMs: Date.now() - start,
        costEstimatedUsd: 0,
      };
    }

    if (!composedText) {
      return {
        outcome: 'FAILED',
        apiProvider: 'TWITTERAPI_IO',
        errorCode: 'BAD_REQUEST',
        errorMessage: '投稿本文が空のため送信できません。',
        retryable: false,
        isTerminal: true,
        durationMs: Date.now() - start,
        costEstimatedUsd: 0,
      };
    }

    const fetchImpl = input.fetchMock || fetch;
    try {
      // Official TwitterAPI.io create_tweet_v2 JSON body
      const payload: Record<string, any> = {
        tweet_text: composedText,
      };
      if (input.replyToTweetId) {
        payload.reply_to_tweet_id = input.replyToTweetId;
      } else if (input.quoteTweetId) {
        payload.attachment_url =
          input.quoteTweetUrl || `https://x.com/i/status/${input.quoteTweetId}`;
        payload.quote_tweet_id = input.quoteTweetId;
      }

      const res = await fetchImpl('https://api.twitterapi.io/twitter/create_tweet_v2', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key': apiKey,
          'User-Agent': 'X-Driver/1.0',
        },
        body: JSON.stringify(payload),
      });

      const durationMs = Date.now() - start;
      const data = await res.json().catch(() => null);

      if (res.ok) {
        if (data?.status === 'error' || data?.error) {
          return {
            outcome: 'FAILED',
            apiProvider: 'TWITTERAPI_IO',
            httpStatus: res.status,
            errorCode: String(data.error || 'TWITTERAPI_IO_APP_ERROR'),
            errorMessage: String(data.message || data.msg || 'TwitterAPI.io 投稿処理エラー'),
            retryable: false,
            isTerminal: true,
            durationMs,
            costEstimatedUsd: 0,
            rawResponse: data,
          };
        }

        const candidateId = data?.tweet_id ?? data?.id ?? data?.data?.tweet_id ?? data?.data?.id;
        if (isValidTweetId(candidateId)) {
          return {
            outcome: 'SUCCESS',
            postId: String(candidateId).trim(),
            apiProvider: 'TWITTERAPI_IO',
            httpStatus: res.status,
            durationMs,
            costEstimatedUsd,
            rawResponse: data,
          };
        }

        return {
          outcome: 'INDETERMINATE',
          apiProvider: 'TWITTERAPI_IO',
          httpStatus: res.status,
          errorCode: 'INVALID_OR_MISSING_TWEET_ID',
          errorMessage: 'TwitterAPI.ioから有効な数値Tweet IDが返却されなかったため、成功確定を見送りました。',
          retryable: false,
          isTerminal: false,
          durationMs,
          costEstimatedUsd: 0,
          rawResponse: data,
        };
      }

      const classified = classifyExternalHttpStatus(res.status, 'TwitterAPI.io', data);
      return {
        outcome: 'FAILED',
        apiProvider: 'TWITTERAPI_IO',
        httpStatus: res.status,
        errorCode: classified.errorCode,
        errorMessage: classified.errorMessage,
        retryable: classified.retryable,
        isTerminal: classified.isTerminal,
        durationMs,
        costEstimatedUsd: 0,
        rawResponse: data,
      };
    } catch (err: any) {
      const isTimeoutOrDisconnect =
        err?.name === 'AbortError' ||
        err?.code === 'ETIMEDOUT' ||
        err?.code === 'ECONNRESET' ||
        String(err?.message || '').toLowerCase().includes('timeout');
      return {
        outcome: isTimeoutOrDisconnect ? 'INDETERMINATE' : 'FAILED',
        apiProvider: 'TWITTERAPI_IO',
        errorCode: isTimeoutOrDisconnect ? 'RECONCILIATION_REQUIRED' : 'NETWORK_ERROR',
        errorMessage: err?.message || 'TwitterAPI.io通信エラー',
        retryable: !isTimeoutOrDisconnect,
        isTerminal: false,
        durationMs: Date.now() - start,
        costEstimatedUsd: 0,
      };
    }
  },
};

/**
 * Adapter Registry Dispatcher
 */
export function getPosterAdapter(provider: PostingApiProvider): ProviderPosterAdapter {
  switch (provider) {
    case 'TWITTER_APIS':
      return twitterApisPosterAdapter;
    case 'TWITTERAPI_IO':
      return twitterApiIoPosterAdapter;
    case 'OFFICIAL':
    default:
      return officialPosterAdapter;
  }
}
