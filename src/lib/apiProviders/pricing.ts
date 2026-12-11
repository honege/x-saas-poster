/**
 * API Provider Pricing & Capability Definitions
 * Phase 8-24: Unified pricing module for Official X API, TwitterAPIs, and TwitterAPI.io
 */

export type PostingApiProvider = 'OFFICIAL' | 'TWITTER_APIS' | 'TWITTERAPI_IO';

export interface ProviderPricing {
  provider: PostingApiProvider;
  displayName: string;
  vendorName: string;
  unitCostTextOnly: number; // USD
  unitCostWithUrl: number;  // USD
  unitCostSelfReply: number;// USD
  unitCostQuote: number;    // USD
  note: string;
  docsUrl: string;
  connectionCheckUrl: string;
  connectionCheckMethod: 'GET' | 'POST';
  connectionCheckCost: number; // USD
  writeCapabilities: {
    normalText: boolean;
    withUrl: boolean;
    selfReply: boolean;
    quoteTweet: boolean;
    requiresSessionCookie: boolean;
    isExecutionGuarded: boolean; // True until official sanctioned OAuth/permissions verified
  };
}

export const API_PROVIDERS_CONFIG: Record<PostingApiProvider, ProviderPricing> = {
  OFFICIAL: {
    provider: 'OFFICIAL',
    displayName: 'X公式API（標準・BYOK）',
    vendorName: 'X Corp.',
    unitCostTextOnly: 0.015,
    unitCostWithUrl: 0.200,
    unitCostSelfReply: 0.015,
    unitCostQuote: 0.015,
    note: '公式Xデベロッパー直接請求（従量制 / BYOK）',
    docsUrl: 'https://developer.x.com/en/docs',
    connectionCheckUrl: 'https://api.twitter.com/2/users/me',
    connectionCheckMethod: 'GET',
    connectionCheckCost: 0.0,
    writeCapabilities: {
      normalText: true,
      withUrl: true,
      selfReply: true,
      quoteTweet: true,
      requiresSessionCookie: false,
      isExecutionGuarded: false,
    },
  },
  TWITTER_APIS: {
    provider: 'TWITTER_APIS',
    displayName: 'TwitterAPIs（外部API・$0.0016/投稿）',
    vendorName: 'TwitterAPIs (twitterapis.com)',
    unitCostTextOnly: 0.0016,
    unitCostWithUrl: 0.0016,
    unitCostSelfReply: 0.0016,
    unitCostQuote: 0.0016,
    note: '公式資料: $0.0016 / 投稿 ($1.60 / 1,000 calls)',
    docsUrl: 'https://docs.twitterapis.com/docs',
    connectionCheckUrl: 'https://api.twitterapis.com/account/me',
    connectionCheckMethod: 'GET',
    connectionCheckCost: 0.0, // Free unmetered administrative endpoint
    writeCapabilities: {
      normalText: true,
      withUrl: true,
      selfReply: true,
      quoteTweet: true,
      requiresSessionCookie: true,
      isExecutionGuarded: true, // Guarded due to unofficial session cookie security/terms risk
    },
  },
  TWITTERAPI_IO: {
    provider: 'TWITTERAPI_IO',
    displayName: 'TwitterAPI.io（外部API・$0.0020/投稿）',
    vendorName: 'TwitterAPI.io',
    unitCostTextOnly: 0.0020,
    unitCostWithUrl: 0.0020,
    unitCostSelfReply: 0.0020,
    unitCostQuote: 0.0020,
    note: '詳細料金表基準: $0.0020 / 投稿 (create_tweet_v2: 60-200 credits, $1=100k credits)',
    docsUrl: 'https://twitterapi.io',
    connectionCheckUrl: 'https://api.twitterapi.io/oapi/my/info',
    connectionCheckMethod: 'GET',
    connectionCheckCost: 0.0, // Free unmetered credit balance check
    writeCapabilities: {
      normalText: true,
      withUrl: true,
      selfReply: true,
      quoteTweet: true,
      requiresSessionCookie: true,
      isExecutionGuarded: true, // Guarded due to unofficial session cookie security/terms risk
    },
  },
};

/**
 * Calculates estimated unit cost in USD for a specific post execution
 */
export function estimatePostCost(
  provider: PostingApiProvider,
  options: { hasUrl?: boolean; isQuote?: boolean; isReply?: boolean } = {}
): number {
  const config = API_PROVIDERS_CONFIG[provider] || API_PROVIDERS_CONFIG.OFFICIAL;
  if (provider === 'OFFICIAL') {
    if (options.hasUrl) return config.unitCostWithUrl;
    if (options.isQuote) return config.unitCostQuote;
    if (options.isReply) return config.unitCostSelfReply;
    return config.unitCostTextOnly;
  }
  return config.unitCostTextOnly;
}

/**
 * Formats estimated monthly cost string based on recorded logs
 */
export function formatMonthlyCost(
  provider: PostingApiProvider,
  successCount: number,
  recordedCostTotal?: number
): string {
  if (provider === 'OFFICIAL') {
    return '公式BYOK（X社直接請求）';
  }
  if (recordedCostTotal !== undefined && recordedCostTotal > 0) {
    return `$${recordedCostTotal.toFixed(4)} USD`;
  }
  const unit = (API_PROVIDERS_CONFIG[provider] || API_PROVIDERS_CONFIG.OFFICIAL).unitCostTextOnly;
  return `$${(successCount * unit).toFixed(4)} USD`;
}
