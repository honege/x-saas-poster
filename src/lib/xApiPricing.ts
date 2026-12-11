/**
 * Official X API v2 (Pay-Per-Use) Pricing Constants & Cost Estimators
 * Source: Official X Developer Platform Pay-Per-Use Rate Card
 */

export const X_API_PRICING = {
  // Post Creation
  POST_CREATE_NORMAL_USD: 0.015,       // 通常投稿作成（テキスト・画像・動画）: $0.015 / 回
  POST_CREATE_WITH_URL_USD: 0.200,     // URL付き投稿作成（リンク・アフィリ含む）: $0.200 / 回
  
  // Read Operations
  TWEET_READ_PER_ITEM_USD: 0.005,       // 他者投稿取得（Other Reads / タイムライン取得）: $0.005 / 取得投稿
  OWNED_TWEET_READ_PER_ITEM_USD: 0.001, // 自アカウント投稿取得優遇単価（Owned Reads）: $0.001 / 取得投稿
                                        // 適用条件: 認証アカウント自身が所有するツイートの読み取り（自アカウントTimeline/自ツイートメトリクス）。
                                        // 適用が公式仕様で確認できない・不確実な環境では通常単価 $0.005 をフォールバックとして使用する。
  USER_READ_PER_ITEM_USD: 0.010,        // ユーザー情報取得（GET /2/users/by/username）: $0.010 / 取得ユーザー
  
  // Buzz Monitoring (Batch tweet metrics lookup)
  BUZZ_BATCH_MAX_ITEMS: 20,
  BUZZ_BATCH_MAX_COST_USD: 0.100,       // 通常単価フォールバック時（20 × $0.005 = $0.100）
  BUZZ_BATCH_MAX_COST_OWNED_USD: 0.020, // Owned Reads優遇単価適用時（20 × $0.001 = $0.020）
  
  // Native Quote Tweet Pricing Status
  // Note: ネイティブ引用投稿（quote_tweet_id指定）の実課金単価はX公式で未確定（通常投稿同等$0.015かURL付き同等$0.200か要実測）
  QUOTE_TWEET_PRICING_STATUS: "UNCONFIRMED_PROVISIONAL",
} as const;

/**
 * Calculates estimated API read cost for fetching target tweets.
 */
export function estimateTweetReadCost(postCount: number): { estimatedUsd: number; isEstimate: true } {
  return {
    estimatedUsd: Number((postCount * X_API_PRICING.TWEET_READ_PER_ITEM_USD).toFixed(4)),
    isEstimate: true,
  };
}

/**
 * Calculates estimated user lookup cost.
 */
export function estimateUserReadCost(userCount: number = 1): { estimatedUsd: number; isEstimate: true } {
  return {
    estimatedUsd: Number((userCount * X_API_PRICING.USER_READ_PER_ITEM_USD).toFixed(4)),
    isEstimate: true,
  };
}

/**
 * Calculates estimated cost for post creation based on content.
 */
export function estimatePostCreateCost(hasUrlOrLink: boolean): { estimatedUsd: number; postTypeCategory: "NORMAL" | "WITH_URL" } {
  return hasUrlOrLink
    ? { estimatedUsd: X_API_PRICING.POST_CREATE_WITH_URL_USD, postTypeCategory: "WITH_URL" }
    : { estimatedUsd: X_API_PRICING.POST_CREATE_NORMAL_USD, postTypeCategory: "NORMAL" };
}

/**
 * Calculates estimated API cost for buzz monitoring.
 * Applies Owned Reads ($0.001) if confirmed owned, or Standard Reads ($0.005) as fallback.
 */
export function estimateBuzzMonitoringCost(
  postCount: number,
  useOwnedRate: boolean = false
): {
  estimatedUsd: number;
  rateUsed: number;
  rateType: "OWNED" | "STANDARD";
} {
  const rate = useOwnedRate
    ? X_API_PRICING.OWNED_TWEET_READ_PER_ITEM_USD
    : X_API_PRICING.TWEET_READ_PER_ITEM_USD;
  return {
    estimatedUsd: Number((postCount * rate).toFixed(4)),
    rateUsed: rate,
    rateType: useOwnedRate ? "OWNED" : "STANDARD",
  };
}

/**
 * Separately estimates Quote Post API costs:
 * 1. Read cost: fetching candidate tweets from target account (max 5 items = $0.025)
 * 2. Write cost: creating quote tweet ($0.015 normal / $0.200 with URL)
 */
export function estimateQuotePostCost(
  candidateCount: number = 5,
  isWithUrl: boolean = false
): {
  readCostUsd: number;
  writeCostUsd: number;
  totalCostUsd: number;
} {
  const readCostUsd = Number((candidateCount * X_API_PRICING.TWEET_READ_PER_ITEM_USD).toFixed(4));
  const writeCostUsd = isWithUrl
    ? X_API_PRICING.POST_CREATE_WITH_URL_USD
    : X_API_PRICING.POST_CREATE_NORMAL_USD;
  return {
    readCostUsd,
    writeCostUsd,
    totalCostUsd: Number((readCostUsd + writeCostUsd).toFixed(4)),
  };
}
