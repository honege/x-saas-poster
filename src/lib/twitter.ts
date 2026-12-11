import { TwitterApi } from 'twitter-api-v2';
import { isXDispatchEnabled, DispatchBlockedError } from './safetySwitch';

export interface TargetTweet {
  id: string;
  text: string;
  authorHandle: string;
  likes: number;
}

/**
 * Xアカウント（ユーザーのAPIキー）を使って引用リポストを行う
 */
export async function postQuoteTweet(
  apiKey: string,
  apiSecret: string,
  accessToken: string,
  accessSecret: string,
  originalTweetId: string,
  text: string
) {
  if (!isXDispatchEnabled()) {
    throw new DispatchBlockedError("X_API", "postQuoteTweet blocked: X_API_DISPATCH_ENABLED is false or unset.");
  }

  const client = new TwitterApi({
    appKey: apiKey,
    appSecret: apiSecret,
    accessToken: accessToken,
    accessSecret: accessSecret,
  });

  const rwClient = client.readWrite;

  try {
    // 引用リポスト（QRT）の投稿
    const result = await rwClient.v2.tweet(text, {
      quote_tweet_id: originalTweetId
    });
    return result.data;
  } catch (error) {
    console.error('Twitter API Post Error:', error);
    throw error;
  }
}

/**
 * ターゲットアカウントの最新ポストを取得する（RapidAPI連携）
 */
export async function fetchTargetTweets(handle: string, minLikes: number): Promise<TargetTweet[]> {
  if (!isXDispatchEnabled()) {
    console.log(`[SAFETY_HALT] fetchTargetTweets blocked by safety switch for ${handle}. Returning empty array.`);
    return [];
  }

  const rapidApiKey = process.env.RAPIDAPI_KEY;
  const rapidApiHost = process.env.RAPIDAPI_HOST || 'twitter-api45.p.rapidapi.com';
  
  if (!rapidApiKey) {
    console.log(`[MOCK] RAPIDAPI_KEY is not set. Fetching mock tweets for ${handle} with minLikes ${minLikes}...`);
    return [
      {
        id: "1234567890123456789", 
        text: "これはダミーのバズポストです。AIは今後世界をどう変えるのか？AIの進化は止まらない！ #AI #テクノロジー",
        authorHandle: handle,
        likes: Math.max(minLikes + 100, 1500), 
      }
    ];
  }

  try {
    const cleanHandle = handle.replace('@', '');
    // エンドポイントは一例。利用するRapidAPIによって調整が必要
    const url = `https://${rapidApiHost}/timeline.php?screenname=${cleanHandle}`;
    
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        'x-rapidapi-key': rapidApiKey,
        'x-rapidapi-host': rapidApiHost
      }
    });

    if (!response.ok) {
      throw new Error(`RapidAPI Error: ${response.status} ${response.statusText}`);
    }

    const data = await response.json();
    
    // 一般的なAPIのレスポンス形式を想定（providerによって異なる）
    let tweets: any[] = [];
    if (data && data.timeline) {
      tweets = data.timeline;
    } else if (Array.isArray(data)) {
      tweets = data;
    } else if (data && data.data) {
      tweets = data.data; // Official API style
    }

    const filteredTweets = tweets
      .filter(t => {
        const likes = t.favorites || t.favorite_count || t.likes || t.public_metrics?.like_count || 0;
        return likes >= minLikes;
      })
      .map(t => ({
        id: t.tweet_id || t.id_str || String(t.id),
        text: t.text || t.full_text || "",
        authorHandle: handle,
        likes: t.favorites || t.favorite_count || t.likes || t.public_metrics?.like_count || 0,
      }));

    return filteredTweets;

  } catch (error) {
    console.error("Fetch Target Tweets Error:", error);
    return [];
  }
}

/**
 * Xアカウント（ユーザーのAPIキー）を使って通常ツイートを行う（画像・動画URLの添付に対応）
 */
export async function postNormalTweet(
  apiKey: string,
  apiSecret: string,
  accessToken: string,
  accessSecret: string,
  text: string,
  mediaUrlsStr?: string | null
) {
  if (!isXDispatchEnabled()) {
    throw new DispatchBlockedError("X_API", "postNormalTweet blocked: X_API_DISPATCH_ENABLED is false or unset.");
  }

  const client = new TwitterApi({
    appKey: apiKey,
    appSecret: apiSecret,
    accessToken: accessToken,
    accessSecret: accessSecret,
  });

  const rwClient = client.readWrite;

  try {
    const options: any = {};

    if (mediaUrlsStr && mediaUrlsStr.trim() !== '') {
      const urls = mediaUrlsStr.split(',').map(url => url.trim()).filter(url => url.length > 0);
      const mediaIds: string[] = [];

      for (const url of urls) {
        try {
          const res = await fetch(url);
          if (res.ok) {
            const arrayBuffer = await res.arrayBuffer();
            const buffer = Buffer.from(arrayBuffer);
            const contentType = res.headers.get('content-type') || 'image/jpeg';
            
            // Upload media to X (v1.1 API) - Specifying target: 'tweet' enables chunked upload for videos/large files
            const mediaId = await client.v1.uploadMedia(buffer, { mimeType: contentType, target: 'tweet' });
            mediaIds.push(mediaId);
          } else {
            console.warn(`Failed to fetch media from URL: ${url}`);
          }
        } catch (mediaErr) {
          console.error(`Failed to upload media from URL ${url}:`, mediaErr);
        }
      }

      if (mediaIds.length > 0) {
        options.media = { media_ids: mediaIds };
      }
    }

    const result = await rwClient.v2.tweet(text, options);
    return result.data;
  } catch (error) {
    console.error('Twitter API Post Normal Error:', error);
    throw error;
  }
}

/**
 * 自己リプライを投稿する（画像・動画URLの添付に対応）
 */
export async function postSelfReply(
  apiKey: string,
  apiSecret: string,
  accessToken: string,
  accessSecret: string,
  parentTweetId: string,
  text: string,
  mediaUrl?: string
) {
  if (!isXDispatchEnabled()) {
    throw new DispatchBlockedError("X_API", "postSelfReply blocked: X_API_DISPATCH_ENABLED is false or unset.");
  }

  const client = new TwitterApi({
    appKey: apiKey,
    appSecret: apiSecret,
    accessToken: accessToken,
    accessSecret: accessSecret,
  });

  const rwClient = client.readWrite;

  try {
    const options: any = {
      reply: { in_reply_to_tweet_id: parentTweetId }
    };

    // If media URL is specified, fetch and upload it first
    if (mediaUrl && mediaUrl.trim() !== '') {
      try {
        const res = await fetch(mediaUrl.trim());
        if (res.ok) {
          const arrayBuffer = await res.arrayBuffer();
          const buffer = Buffer.from(arrayBuffer);
          const contentType = res.headers.get('content-type') || 'image/jpeg';
          
          // Upload media to X (v1.1 API) - Specifying target: 'tweet' enables chunked upload for videos/large files
          const mediaId = await client.v1.uploadMedia(buffer, { mimeType: contentType, target: 'tweet' });
          options.media = { media_ids: [mediaId] };
        } else {
          console.warn(`Failed to fetch media from URL: ${mediaUrl}. Posting text only.`);
        }
      } catch (mediaErr) {
        console.error('Failed to upload media, falling back to text-only:', mediaErr);
      }
    }

    const result = await rwClient.v2.tweet(text, options);
    return result.data;
  } catch (error) {
    console.error('Twitter API postSelfReply Error:', error);
    throw error;
  }
}

export interface VerifyCredentialsParams {
  apiKey: string;
  apiSecret: string;
  accessToken: string;
  accessSecret: string;
  expectedHandle?: string;
}

export interface VerifyCredentialsResult {
  success: boolean;
  errorCode?: "INVALID_CREDENTIALS" | "HANDLE_MISMATCH" | "X_API_UNAVAILABLE" | "RATE_LIMITED" | "UNKNOWN_ERROR" | "DISPATCH_BLOCKED";
  errorMessage?: string;
  xUserId?: string;
  username?: string;
  name?: string;
}

/**
 * Validates X (Twitter) API OAuth 1.0a credentials using read-only API (v2.me()).
 * Absolutely NO write/tweet calls are performed.
 */
export async function verifyXCredentials(
  params: VerifyCredentialsParams,
  clientOverride?: any
): Promise<VerifyCredentialsResult> {
  const { apiKey, apiSecret, accessToken, accessSecret, expectedHandle } = params;

  if (!apiKey || !apiKey.trim() || !apiSecret || !apiSecret.trim() || !accessToken || !accessToken.trim() || !accessSecret || !accessSecret.trim()) {
    return {
      success: false,
      errorCode: "INVALID_CREDENTIALS",
      errorMessage: "4つのAPI認証キー（API Key, API Secret, Access Token, Access Secret）をすべて入力してください。",
    };
  }

  if (!clientOverride && !isXDispatchEnabled()) {
    console.log("[SAFETY_HALT] verifyXCredentials blocked by safety switch (X_API_DISPATCH_ENABLED !== true)");
    return {
      success: false,
      errorCode: "DISPATCH_BLOCKED",
      errorMessage: "安全キルスイッチが有効（X_API_DISPATCH_ENABLED !== true）のため、X API外部認証確認は安全にブロックされています。",
    };
  }

  const client = clientOverride || new TwitterApi({
    appKey: apiKey.trim(),
    appSecret: apiSecret.trim(),
    accessToken: accessToken.trim(),
    accessSecret: accessSecret.trim(),
  });

  try {
    const meResponse = await client.v2.me();
    if (!meResponse || !meResponse.data) {
      return {
        success: false,
        errorCode: "X_API_UNAVAILABLE",
        errorMessage: "X APIからの応答データを取得できませんでした。",
      };
    }

    const { id: xUserId, username, name } = meResponse.data;

    // Handle normalization & mismatch check
    if (expectedHandle && expectedHandle.trim().length > 0) {
      const cleanExpected = expectedHandle.trim().replace(/^@/, "").toLowerCase();
      const cleanUsername = username.trim().replace(/^@/, "").toLowerCase();

      if (cleanExpected !== cleanUsername) {
        return {
          success: false,
          errorCode: "HANDLE_MISMATCH",
          errorMessage: `入力されたユーザーID (@${expectedHandle.replace(/^@/, "")}) とAPIキーの所有者アカウント (@${username}) が一致しません。`,
          xUserId,
          username,
          name,
        };
      }
    }

    return {
      success: true,
      xUserId,
      username,
      name,
    };
  } catch (error: any) {
    const status = error?.status || error?.code || error?.response?.status;
    
    if (status === 401 || status === 403 || error?.message?.includes("401") || error?.message?.includes("403")) {
      return {
        success: false,
        errorCode: "INVALID_CREDENTIALS",
        errorMessage: "APIキーまたはアクセストークンが無効です。入力内容をご確認ください。",
      };
    }

    if (status === 429 || error?.message?.includes("429")) {
      return {
        success: false,
        errorCode: "RATE_LIMITED",
        errorMessage: "X APIのレートリミットに達しました。時間をおいて再試行してください。",
      };
    }

    if (status >= 500) {
      return {
        success: false,
        errorCode: "X_API_UNAVAILABLE",
        errorMessage: "X APIサーバーが一時的に利用できないかエラーを返しました。",
      };
    }

    return {
      success: false,
      errorCode: "UNKNOWN_ERROR",
      errorMessage: "X API接続確認中にエラーが発生しました。",
    };
  }
}

export interface PostTestTweetParams {
  apiKey: string;
  apiSecret: string;
  accessToken: string;
  accessSecret: string;
  text: string;
  quoteTweetId?: string;
}

export type PostTestTweetErrorCode =
  | "INVALID_CREDENTIALS"
  | "PAYMENT_REQUIRED"
  | "WRITE_PERMISSION_DENIED"
  | "BAD_REQUEST"
  | "RATE_LIMITED"
  | "X_API_UNAVAILABLE"
  | "NETWORK_ERROR"
  | "UNKNOWN_ERROR"
  | "DISPATCH_BLOCKED"
  | "INVALID_DISPATCH_CONTEXT"
  | "APPROVAL_VALIDATION_FAILED"
  | string;

export interface PostTestTweetResult {
  success: boolean;
  tweetId?: string;
  text?: string;
  isQuote?: boolean;
  outcomeStatus?: "SUCCESS" | "FAILED" | "UNKNOWN";
  errorCode?: PostTestTweetErrorCode;
  errorMessage?: string;
  httpStatus?: number;
  apiErrorCode?: number | string;
  errorDetail?: string;
}

/**
 * Executes a single manual test tweet using OAuth 1.0a credentials.
 * Used exclusively for verifying write permissions and posting capability.
 */
export async function postTestTweet(
  params: PostTestTweetParams,
  clientOverride?: any
): Promise<PostTestTweetResult> {
  const { apiKey, apiSecret, accessToken, accessSecret, text, quoteTweetId } = params;

  if (!apiKey?.trim() || !apiSecret?.trim() || !accessToken?.trim() || !accessSecret?.trim()) {
    return {
      success: false,
      outcomeStatus: "FAILED",
      errorCode: "INVALID_CREDENTIALS",
      errorMessage: "API認証キーが不足しています。アカウント設定をご確認ください。",
    };
  }

  if (!text?.trim()) {
    return {
      success: false,
      outcomeStatus: "FAILED",
      errorCode: "BAD_REQUEST",
      errorMessage: "投稿本文が空です。",
    };
  }

  const { isTestPostDispatchEnabled } = await import("./safetySwitch");
  if (!clientOverride && !isXDispatchEnabled() && !isTestPostDispatchEnabled()) {
    console.log("[SAFETY_HALT] postTestTweet blocked by safety switch (neither X_API_DISPATCH_ENABLED nor X_TEST_POST_ENABLED is true)");
    return {
      success: false,
      outcomeStatus: "FAILED",
      errorCode: "DISPATCH_BLOCKED",
      errorMessage: "安全キルスイッチが有効（X_API_DISPATCH_ENABLED !== true かつ X_TEST_POST_ENABLED !== true）のため、Xへの実投稿は安全にブロックされています。",
    };
  }

  const client = clientOverride || new TwitterApi({
    appKey: apiKey.trim(),
    appSecret: apiSecret.trim(),
    accessToken: accessToken.trim(),
    accessSecret: accessSecret.trim(),
  });

  const rwClient = client.readWrite;

  try {
    const tweetOptions: any = {};
    if (quoteTweetId?.trim()) {
      tweetOptions.quote_tweet_id = quoteTweetId.trim();
    }
    const result = await rwClient.v2.tweet(
      text.trim(),
      Object.keys(tweetOptions).length > 0 ? tweetOptions : undefined
    );
    return {
      success: true,
      outcomeStatus: "SUCCESS",
      tweetId: result.data.id,
      text: result.data.text || text.trim(),
      isQuote: !!quoteTweetId?.trim(),
    };
  } catch (error: any) {
    // 1. HTTPステータスの安全な抽出
    let httpStatus: number | undefined;
    if (typeof error?.code === "number") {
      httpStatus = error.code;
    } else if (typeof error?.status === "number") {
      httpStatus = error.status;
    } else if (typeof error?.response?.status === "number") {
      httpStatus = error.response.status;
    }

    const msg = typeof error?.message === "string" ? error.message : "";

    // 2. X API固有エラーコード・タイプの安全な抽出
    let apiErrorCode: number | string | undefined;
    if (Array.isArray(error?.data?.errors) && error.data.errors.length > 0) {
      apiErrorCode = error.data.errors[0]?.code ?? error.data.errors[0]?.type;
    } else if (error?.data?.type && typeof error.data.type === "string") {
      apiErrorCode = error.data.type;
    } else if (error?.data?.title && typeof error.data.title === "string") {
      apiErrorCode = error.data.title;
    }

    // 3. 安全なエラー概要の抽出（機密情報をマスキング）
    let errorDetail: string | undefined;
    if (typeof error?.data?.detail === "string" && error.data.detail.trim()) {
      errorDetail = error.data.detail.trim();
    } else if (typeof error?.data?.title === "string" && error.data.title.trim()) {
      errorDetail = error.data.title.trim();
    } else if (Array.isArray(error?.data?.errors) && typeof error.data.errors[0]?.message === "string") {
      errorDetail = error.data.errors[0].message.trim();
    } else if (msg) {
      errorDetail = msg.split("\n")[0].trim();
    }

    if (errorDetail) {
      errorDetail = errorDetail
        .replace(/(access_token|oauth_token|token|key|secret|password)=([^\s&"']+)/gi, "$1=***")
        .replace(/bearer\s+[a-zA-Z0-9_\-\.%]+/gi, "bearer ***")
        .replace(/oauth_[a-z_]+="[^"]*"/gi, "oauth_***")
        .slice(0, 200);
    }

    // 4. エラー種別・メッセージの判定
    let errorCode: PostTestTweetErrorCode = "UNKNOWN_ERROR";
    let errorMessage = "X APIテスト投稿中にエラーが発生しました。";

    // 401: 認証無効
    if (httpStatus === 401 || msg.includes("401")) {
      errorCode = "INVALID_CREDENTIALS";
      errorMessage = "APIキーまたはアクセストークンが無効です。入力内容をご確認ください。";
    }
    // 402: クレジット不足 / 支払情報未設定
    else if (
      httpStatus === 402 ||
      msg.includes("402") ||
      errorDetail?.toLowerCase().includes("payment required") ||
      errorDetail?.toLowerCase().includes("credits")
    ) {
      errorCode = "PAYMENT_REQUIRED";
      errorMessage =
        "X APIのクレジット残高が不足しているか、有料プラン/従量課金（Pay-Per-Use）の支払いが未設定です。X Developer PortalのBillingまたはCredits設定をご確認ください。";
    }
    // 403: 書き込み権限不足
    else if (httpStatus === 403 || msg.includes("403")) {
      errorCode = "WRITE_PERMISSION_DENIED";
      errorMessage =
        "X APIへの書き込み権限がありません。Developer Portalでアプリの権限が『Read and Write』になっているか、および権限変更後にAccess Tokenを再生成したかご確認ください。";
    }
    // 400: リクエスト不正 (Bad Request)
    else if (httpStatus === 400 || msg.includes("400")) {
      errorCode = "BAD_REQUEST";
      errorMessage = errorDetail
        ? `リクエスト内容がX APIに拒否されました（${errorDetail}）。`
        : "リクエスト内容がX APIに拒否されました（Bad Request）。投稿本文または形式をご確認ください。";
    }
    // 429: レート制限
    else if (httpStatus === 429 || msg.includes("429")) {
      errorCode = "RATE_LIMITED";
      errorMessage = "X APIのレートリミットに達しました。時間をおいて再試行してください。";
    }
    // 5xx: サーバー障害
    else if ((httpStatus && httpStatus >= 500) || /5\d{2}/.test(msg)) {
      errorCode = "X_API_UNAVAILABLE";
      errorMessage = "X APIサーバーが一時的に利用できないかエラーを返しました。しばらく待ってから再試行してください。";
    }
    // 通信例外
    else if (
      error?.name === "FetchError" ||
      error?.name === "ApiRequestError" ||
      error?.code === "ENOTFOUND" ||
      error?.code === "ETIMEDOUT" ||
      error?.code === "ECONNRESET" ||
      msg.toLowerCase().includes("network") ||
      msg.toLowerCase().includes("timeout") ||
      msg.toLowerCase().includes("econnrefused")
    ) {
      errorCode = "NETWORK_ERROR";
      errorMessage = "X APIサーバーとの通信に失敗しました（タイムアウトまたはネットワーク接続エラー）。";
    }
    // 詳細不明
    else {
      errorCode = "UNKNOWN_ERROR";
      errorMessage = httpStatus
        ? `X APIテスト投稿中に予期しないエラーが発生しました (HTTP ${httpStatus})。`
        : "X APIテスト投稿中に予期しないエラーが発生しました。詳細な原因は確定できません。";
    }

    // 5. 機密情報を含まない安全な構造化ログ出力（生JSON・トークン出力の禁止）
    console.error("[postTestTweet Exception]", {
      httpStatus: httpStatus ?? null,
      apiErrorCode: apiErrorCode ?? null,
      errorCode,
      safeDetail: errorDetail ?? null,
    });

    const outcomeStatus: "FAILED" | "UNKNOWN" =
      errorCode === "NETWORK_ERROR" ? "UNKNOWN" : "FAILED";

    return {
      success: false,
      outcomeStatus,
      errorCode,
      errorMessage,
      httpStatus,
      apiErrorCode,
      errorDetail,
    };
  }
}

export interface ScopedStockDispatchContext {
  xAccountId: string;
  stockId: string;
  jobId: string;
  approvalToken?: string | null;
  now?: Date;
}

export interface PostScopedStockTweetParams {
  apiKey: string;
  apiSecret: string;
  accessToken: string;
  accessSecret: string;
  text: string;
}

/**
 * Phase 6 dedicated single-stock auto-dispatch function.
 * Strictly isolated from normal post and manual test post routes.
 *
 * Requirements:
 * 1. Global kill switch: X_SCOPED_STOCK_DISPATCH_ENABLED must be "true".
 * 2. Dedicated execution context: context (xAccountId, stockId, jobId) is strictly required.
 * 3. Pre-flight approval re-validation: validateScopedStockApproval ensures token, slot, text hash, and 15-min TTL.
 * 4. Write API: at most 1 call (no media, no quote, no reply).
 */
export async function postScopedStockTweet(
  params: PostScopedStockTweetParams,
  context?: ScopedStockDispatchContext,
  clientOverride?: any
): Promise<PostTestTweetResult> {
  const { apiKey, apiSecret, accessToken, accessSecret, text } = params;

  // 1. Parameter Validation
  if (!apiKey?.trim() || !apiSecret?.trim() || !accessToken?.trim() || !accessSecret?.trim()) {
    return {
      success: false,
      outcomeStatus: "FAILED",
      errorCode: "INVALID_CREDENTIALS",
      errorMessage: "API認証キーが不足しています。アカウント設定をご確認ください。",
    };
  }

  if (!text?.trim()) {
    return {
      success: false,
      outcomeStatus: "FAILED",
      errorCode: "BAD_REQUEST",
      errorMessage: "投稿本文が空です。",
    };
  }

  // 2. Kill switch & Context validation (isolated to Phase 6 scoped stock dispatch)
  if (!clientOverride) {
    const { isScopedStockDispatchEnabled } = await import("./safetySwitch");
    if (!isScopedStockDispatchEnabled()) {
      console.log("[SAFETY_HALT] postScopedStockTweet blocked by safety switch (X_SCOPED_STOCK_DISPATCH_ENABLED !== true)");
      return {
        success: false,
        outcomeStatus: "FAILED",
        errorCode: "DISPATCH_BLOCKED",
        errorMessage: "安全キルスイッチが有効（X_SCOPED_STOCK_DISPATCH_ENABLED !== true）のため、Xへの実投稿は安全にブロックされています。",
      };
    }

    if (!context || !context.xAccountId?.trim() || !context.stockId?.trim() || !context.jobId?.trim()) {
      return {
        success: false,
        outcomeStatus: "FAILED",
        errorCode: "INVALID_DISPATCH_CONTEXT",
        errorMessage: "Phase 6専用実行コンテキスト（アカウントID・ストックID・Job ID）が不足しています。",
      };
    }

    // 3. Re-verify server approval immediately before X API invocation
    try {
      const { validateScopedStockApproval } = await import("./scopedStockApproval");
      validateScopedStockApproval({
        xAccountId: context.xAccountId,
        stockId: context.stockId,
        jobId: context.jobId,
        content: text,
        approvalToken: context.approvalToken,
        now: context.now,
      });
    } catch (approvalErr: any) {
      console.error("[SAFETY_HALT] Pre-dispatch approval validation failed in postScopedStockTweet:", approvalErr?.message);
      return {
        success: false,
        outcomeStatus: "FAILED",
        errorCode: approvalErr?.code || "APPROVAL_VALIDATION_FAILED",
        errorMessage: `送信直前承認検証に失敗しました: ${approvalErr?.message || "承認情報が無効です"}`,
      };
    }
  }

  // 4. Instantiation & Execution of X API Write Call
  const client = clientOverride || new TwitterApi({
    appKey: apiKey.trim(),
    appSecret: apiSecret.trim(),
    accessToken: accessToken.trim(),
    accessSecret: accessSecret.trim(),
  });

  const rwClient = client.readWrite;

  try {
    const result = await rwClient.v2.tweet(text.trim());
    return {
      success: true,
      outcomeStatus: "SUCCESS",
      tweetId: result.data.id,
      text: result.data.text || text.trim(),
      isQuote: false,
    };
  } catch (error: any) {
    let httpStatus: number | undefined;
    if (typeof error?.code === "number") {
      httpStatus = error.code;
    } else if (typeof error?.status === "number") {
      httpStatus = error.status;
    } else if (typeof error?.response?.status === "number") {
      httpStatus = error.response.status;
    }

    const msg = typeof error?.message === "string" ? error.message : "";
    const errorDetail =
      error?.data?.detail ||
      error?.data?.title ||
      error?.error?.detail ||
      error?.errors?.[0]?.message ||
      undefined;

    let apiErrorCode: number | string | undefined;
    if (typeof error?.data?.error_code === "number" || typeof error?.data?.error_code === "string") {
      apiErrorCode = error.data.error_code;
    } else if (Array.isArray(error?.data?.errors) && error.data.errors[0]?.code !== undefined) {
      apiErrorCode = error.data.errors[0].code;
    }

    let errorCode: PostTestTweetErrorCode = "UNKNOWN_ERROR";
    let errorMessage = "X API投稿中にエラーが発生しました。";

    if (httpStatus === 401 || msg.includes("401")) {
      errorCode = "INVALID_CREDENTIALS";
      errorMessage = "APIキーまたはアクセストークンが無効です。入力内容をご確認ください。";
    } else if (
      httpStatus === 402 ||
      msg.includes("402") ||
      errorDetail?.toLowerCase().includes("payment required") ||
      errorDetail?.toLowerCase().includes("credits")
    ) {
      errorCode = "PAYMENT_REQUIRED";
      errorMessage = "X APIのクレジット残高が不足しているか、有料プラン/従量課金の支払いが未設定です。";
    } else if (httpStatus === 403 || msg.includes("403")) {
      errorCode = "WRITE_PERMISSION_DENIED";
      errorMessage = "X APIへの書き込み権限がありません。";
    } else if (httpStatus === 400 || msg.includes("400")) {
      errorCode = "BAD_REQUEST";
      errorMessage = errorDetail
        ? `リクエスト内容がX APIに拒否されました（${errorDetail}）。`
        : "リクエスト内容がX APIに拒否されました。";
    } else if (httpStatus === 429 || msg.includes("429")) {
      errorCode = "RATE_LIMITED";
      errorMessage = "X APIのレートリミットに達しました。";
    } else if ((httpStatus && httpStatus >= 500) || /5\d{2}/.test(msg)) {
      errorCode = "X_API_UNAVAILABLE";
      errorMessage = "X APIサーバーが一時的に利用できないかエラーを返しました。";
    } else if (
      error?.name === "FetchError" ||
      error?.name === "ApiRequestError" ||
      error?.code === "ENOTFOUND" ||
      error?.code === "ETIMEDOUT" ||
      error?.code === "ECONNRESET" ||
      msg.toLowerCase().includes("network") ||
      msg.toLowerCase().includes("timeout") ||
      msg.toLowerCase().includes("econnrefused")
    ) {
      errorCode = "NETWORK_ERROR";
      errorMessage = "X APIサーバーとの通信に失敗しました（タイムアウトまたはネットワーク接続エラー）。";
    } else {
      errorCode = "UNKNOWN_ERROR";
      errorMessage = httpStatus
        ? `X API投稿中に予期しないエラーが発生しました (HTTP ${httpStatus})。`
        : "X API投稿中に予期しないエラーが発生しました。";
    }

    console.error("[postScopedStockTweet Exception]", {
      httpStatus: httpStatus ?? null,
      apiErrorCode: apiErrorCode ?? null,
      errorCode,
      safeDetail: errorDetail ?? null,
    });

    const outcomeStatus: "FAILED" | "UNKNOWN" =
      errorCode === "NETWORK_ERROR" ? "UNKNOWN" : "FAILED";

    return {
      success: false,
      outcomeStatus,
      errorCode,
      errorMessage,
      httpStatus,
      apiErrorCode,
      errorDetail,
    };
  }
}

export interface ScopedQuoteDispatchContext {
  xAccountId: string;
  targetTweetId: string;
  jobId: string;
  targetHandle?: string | null;
  approvalToken?: string | null;
  slotScope?: string | null;
  now?: Date;
}

/**
 * Dedicated isolated dispatch function for Phase 7 Scoped Single-Quote automated tests.
 * Requirements:
 * 1. Fail Closed: Unless X_SCOPED_QUOTE_DISPATCH_ENABLED === "true", real dispatch is blocked.
 * 2. Re-validates Phase 7 approval immediately before X API invocation.
 * 3. Never affects general dispatch or Phase 6 scoped stock dispatch.
 */
export async function postScopedQuoteTweet(
  credentials: {
    apiKey: string;
    apiSecret: string;
    accessToken: string;
    accessSecret: string;
    text: string;
    quoteTweetId: string;
  },
  context?: ScopedQuoteDispatchContext,
  clientOverride?: any
): Promise<PostTestTweetResult> {
  const { apiKey, apiSecret, accessToken, accessSecret, text, quoteTweetId } = credentials;

  // 1. Basic validation
  if (!apiKey?.trim() || !apiSecret?.trim() || !accessToken?.trim() || !accessSecret?.trim()) {
    return {
      success: false,
      outcomeStatus: "FAILED",
      errorCode: "INVALID_CREDENTIALS",
      errorMessage: "API認証情報が不足しています。",
    };
  }

  if (!text || !text.trim()) {
    return {
      success: false,
      outcomeStatus: "FAILED",
      errorCode: "BAD_REQUEST",
      errorMessage: "引用投稿本文が空です。",
    };
  }

  if (!quoteTweetId || !quoteTweetId.trim()) {
    return {
      success: false,
      outcomeStatus: "FAILED",
      errorCode: "BAD_REQUEST",
      errorMessage: "引用対象のTweet IDが未指定です。",
    };
  }

  // 2. Kill switch & Context validation (isolated to Phase 7 scoped quote dispatch)
  const { isScopedQuoteDispatchEnabled } = await import("./safetySwitch");
  if (!isScopedQuoteDispatchEnabled()) {
    console.log("[SAFETY_HALT] postScopedQuoteTweet blocked by safety switch (X_SCOPED_QUOTE_DISPATCH_ENABLED !== true)");
    return {
      success: false,
      outcomeStatus: "FAILED",
      errorCode: "DISPATCH_BLOCKED",
      errorMessage: "安全キルスイッチが有効（X_SCOPED_QUOTE_DISPATCH_ENABLED !== true）のため、Xへの実投稿は安全にブロックされています。",
    };
  }

    if (!context || !context.xAccountId?.trim() || !context.targetTweetId?.trim() || !context.jobId?.trim()) {
      return {
        success: false,
        outcomeStatus: "FAILED",
        errorCode: "INVALID_DISPATCH_CONTEXT",
        errorMessage: "Phase 7専用実行コンテキスト（アカウントID・引用対象Tweet ID・Job ID）が不足しています。",
      };
    }

    // 3. Re-verify server approval immediately before X API invocation
    try {
      const { validateScopedQuoteApproval } = await import("./scopedQuoteApproval");
      validateScopedQuoteApproval({
        xAccountId: context.xAccountId,
        targetTweetId: context.targetTweetId,
        jobId: context.jobId,
        targetHandle: context.targetHandle,
        content: text,
        approvalToken: context.approvalToken,
        now: context.now,
      });
    } catch (approvalErr: any) {
      console.error("[SAFETY_HALT] Pre-dispatch approval validation failed in postScopedQuoteTweet:", approvalErr?.message);
      return {
        success: false,
        outcomeStatus: "FAILED",
        errorCode: approvalErr?.code || "APPROVAL_VALIDATION_FAILED",
        errorMessage: `送信直前承認検証に失敗しました: ${approvalErr?.message || "承認情報が無効です"}`,
      };
    }

  // 4. Instantiation & Execution of X API Write Call
  const client = clientOverride || new TwitterApi({
    appKey: apiKey.trim(),
    appSecret: apiSecret.trim(),
    accessToken: accessToken.trim(),
    accessSecret: accessSecret.trim(),
  });

  const rwClient = client.readWrite;

  try {
    const result = await rwClient.v2.tweet(text.trim(), {
      quote_tweet_id: quoteTweetId.trim(),
    });
    return {
      success: true,
      outcomeStatus: "SUCCESS",
      tweetId: result.data.id,
      text: result.data.text || text.trim(),
      isQuote: true,
    };
  } catch (error: any) {
    let httpStatus: number | undefined;
    if (typeof error?.code === "number") {
      httpStatus = error.code;
    } else if (typeof error?.status === "number") {
      httpStatus = error.status;
    } else if (typeof error?.response?.status === "number") {
      httpStatus = error.response.status;
    }

    const msg = typeof error?.message === "string" ? error.message : "";
    const errorDetail =
      error?.data?.detail ||
      error?.data?.title ||
      error?.error?.detail ||
      error?.errors?.[0]?.message ||
      undefined;

    let apiErrorCode: number | string | undefined;
    if (typeof error?.data?.error_code === "number" || typeof error?.data?.error_code === "string") {
      apiErrorCode = error.data.error_code;
    } else if (Array.isArray(error?.data?.errors) && error.data.errors[0]?.code !== undefined) {
      apiErrorCode = error.data.errors[0].code;
    }

    let errorCode: PostTestTweetErrorCode = "UNKNOWN_ERROR";
    let errorMessage = "X API引用投稿中にエラーが発生しました。";

    if (httpStatus === 401 || msg.includes("401")) {
      errorCode = "INVALID_CREDENTIALS";
      errorMessage = "APIキーまたはアクセストークンが無効です。入力内容をご確認ください。";
    } else if (
      httpStatus === 402 ||
      msg.includes("402") ||
      errorDetail?.toLowerCase().includes("payment required") ||
      errorDetail?.toLowerCase().includes("credits")
    ) {
      errorCode = "PAYMENT_REQUIRED";
      errorMessage = "X APIのクレジット残高が不足しているか、有料プラン/従量課金の支払いが未設定です。";
    } else if (httpStatus === 403 || msg.includes("403")) {
      errorCode = "WRITE_PERMISSION_DENIED";
      errorMessage = "X APIへの書き込み権限がありません。";
    } else if (httpStatus === 400 || msg.includes("400")) {
      errorCode = "BAD_REQUEST";
      errorMessage = errorDetail
        ? `リクエスト内容がX APIに拒否されました（${errorDetail}）。`
        : "リクエスト内容がX APIに拒否されました。";
    } else if (httpStatus === 429 || msg.includes("429")) {
      errorCode = "RATE_LIMITED";
      errorMessage = "X APIのレートリミットに達しました。";
    } else if ((httpStatus && httpStatus >= 500) || /5\d{2}/.test(msg)) {
      errorCode = "X_API_UNAVAILABLE";
      errorMessage = "X APIサーバーが一時的に利用できないかエラーを返しました。";
    } else if (
      error?.name === "FetchError" ||
      error?.name === "ApiRequestError" ||
      error?.code === "ENOTFOUND" ||
      error?.code === "ETIMEDOUT" ||
      error?.code === "ECONNRESET" ||
      msg.toLowerCase().includes("network") ||
      msg.toLowerCase().includes("timeout") ||
      msg.toLowerCase().includes("econnrefused")
    ) {
      errorCode = "NETWORK_ERROR";
      errorMessage = "X APIサーバーとの通信に失敗しました（タイムアウトまたはネットワーク接続エラー）。";
    } else {
      errorCode = "UNKNOWN_ERROR";
      errorMessage = httpStatus
        ? `X API引用投稿中に予期しないエラーが発生しました (HTTP ${httpStatus})。`
        : "X API引用投稿中に予期しないエラーが発生しました。";
    }

    console.error("[postScopedQuoteTweet Exception]", {
      httpStatus: httpStatus ?? null,
      apiErrorCode: apiErrorCode ?? null,
      errorCode,
      safeDetail: errorDetail ?? null,
    });

    const outcomeStatus: "FAILED" | "UNKNOWN" =
      errorCode === "NETWORK_ERROR" ? "UNKNOWN" : "FAILED";

    return {
      success: false,
      outcomeStatus,
      errorCode,
      errorMessage,
      httpStatus,
      apiErrorCode,
      errorDetail,
    };
  }
}



