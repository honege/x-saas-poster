import { TwitterApi } from "twitter-api-v2";

export interface TargetTweetItem {
  id: string;
  text: string;
  authorHandle: string;
  authorId?: string;
  createdAt: string;
  likeCount: number;
  hasMedia?: boolean;
  mediaTypes?: string[];
}

import { X_API_PRICING, estimateTweetReadCost } from "./xApiPricing";
import { isXDispatchEnabled, isTestReadDispatchEnabled } from "./safetySwitch";
import { normalizeTwitterHandle } from "./twitterHandle";
import {
  ScopedQuoteReadContext,
  validateScopedQuoteReadApproval,
  ScopedQuoteApprovalError,
} from "./scopedQuoteApproval";

export interface TwitterTargetFetcherAdapter {
  fetchTargetTweets: (params: {
    handle: string;
    apiKey: string;
    apiSecret: string;
    accessToken: string;
    accessSecret: string;
    maxResults?: number;
    minLikes?: number;
    targetUserIdOverride?: string;
    scopedQuoteContext?: ScopedQuoteReadContext;
  }) => Promise<TargetTweetItem[]>;
}

// Global memory cache for target user IDs to prevent repeated $0.010 userByUsername calls
const targetUserIdCache = new Map<string, string>();

/**
 * Calculates estimated API read cost ($0.005 per retrieved tweet in X API v2 Pay-Per-Use).
 * Note: Estimated only; actual charges depend on X API rate card.
 */
export function estimateReadCost(postCount: number): { estimatedUsd: number; isEstimate: true } {
  return estimateTweetReadCost(postCount);
}

/**
 * Official X API v2 implementation of target tweet fetcher.
 * Uses GET /2/users/by/username/:username ($0.010/user) and GET /2/users/:id/tweets ($0.005/post read).
 * NO RapidAPI dependency!
 */
export class OfficialXApiTargetFetcher implements TwitterTargetFetcherAdapter {
  async fetchTargetTweets(params: {
    handle: string;
    apiKey: string;
    apiSecret: string;
    accessToken: string;
    accessSecret: string;
    maxResults?: number;
    minLikes?: number;
    targetUserIdOverride?: string;
    scopedQuoteContext?: ScopedQuoteReadContext;
  }): Promise<TargetTweetItem[]> {
    const {
      handle,
      apiKey,
      apiSecret,
      accessToken,
      accessSecret,
      maxResults = 5,
      minLikes = 0,
      targetUserIdOverride,
      scopedQuoteContext,
    } = params;

    const cleanHandle = normalizeTwitterHandle(handle);
    if (!cleanHandle) {
      console.warn(`[OfficialXApiTargetFetcher] Invalid handle format: "${handle}". Returning empty array.`);
      return [];
    }

    // Safety Authorization Check:
    // 1. General dispatch (X_API_DISPATCH_ENABLED) or test read (X_TEST_READ_ENABLED)
    // 2. OR Scoped Quote Test Read with cryptographically validated execution context
    // DO NOT allow simple boolean environment variable OR addition!
    const isGeneralReadAllowed = isXDispatchEnabled() || isTestReadDispatchEnabled();
    let isScopedReadAuthorized = false;

    if (!isGeneralReadAllowed) {
      if (!scopedQuoteContext) {
        console.warn(`[SAFETY_HALT] OfficialXApiTargetFetcher blocked: general read switches are disabled and no scopedQuoteContext was provided.`);
        throw new ScopedQuoteApprovalError(
          "DISPATCH_BLOCKED",
          `外部X API Readは安全スイッチにより遮断されています。専用承認コンテキストも指定されていません。`
        );
      }

      // Cryptographically validate context against server environment
      validateScopedQuoteReadApproval(scopedQuoteContext, cleanHandle);
      isScopedReadAuthorized = true;
    }

    const client = new TwitterApi({
      appKey: apiKey,
      appSecret: apiSecret,
      accessToken: accessToken,
      accessSecret: accessSecret,
    });

    try {
      // 1. Resolve user ID (use cache or provided override to save $0.010 user lookup)
      let targetUserId = targetUserIdOverride || targetUserIdCache.get(cleanHandle);
      if (!targetUserId) {
        if (isScopedReadAuthorized && scopedQuoteContext) {
          if ((scopedQuoteContext.lookupCount ?? 0) >= 1) {
            throw new ScopedQuoteApprovalError(
              "USER_LOOKUP_LIMIT_EXCEEDED",
              "専用JobにおけるUser Lookupの最大実行可能回数（1回）を超過しています。"
            );
          }
          // Re-validate immediately before external call
          validateScopedQuoteReadApproval(scopedQuoteContext, cleanHandle);
          scopedQuoteContext.lookupCount = (scopedQuoteContext.lookupCount ?? 0) + 1;
        }

        const userRes = await client.v2.userByUsername(cleanHandle);
        if (!userRes.data || !userRes.data.id) {
          return [];
        }
        targetUserId = userRes.data.id;
        targetUserIdCache.set(cleanHandle, targetUserId);
      }

      // 2. Fetch recent tweets with single minimal request (budget guard: 1 to 5 max = $0.025 max)
      const clampedMax = Math.min(Math.max(maxResults, 1), 5);

      if (isScopedReadAuthorized && scopedQuoteContext) {
        if ((scopedQuoteContext.readCount ?? 0) >= 1) {
          throw new ScopedQuoteApprovalError(
            "TWEET_READ_LIMIT_EXCEEDED",
            "専用JobにおけるTweet Readの最大実行可能回数（1回）を超過しています。"
          );
        }
        // Re-validate immediately before external call
        validateScopedQuoteReadApproval(scopedQuoteContext, cleanHandle);
        scopedQuoteContext.readCount = (scopedQuoteContext.readCount ?? 0) + 1;
      }

      const timelineRes = await client.v2.userTimeline(targetUserId, {
        max_results: clampedMax,
        exclude: ["retweets", "replies"],
        "tweet.fields": ["created_at", "public_metrics", "attachments", "entities"],
        expansions: ["attachments.media_keys"],
        "media.fields": ["type", "url", "preview_image_url"],
      });

      const tweets = timelineRes.tweets || [];
      const mediaMap = new Map<string, string>();
      if (timelineRes.includes?.media) {
        for (const m of timelineRes.includes.media) {
          mediaMap.set(m.media_key, m.type);
        }
      }

      return tweets
        .filter((t) => {
          const likes = t.public_metrics?.like_count ?? 0;
          return likes >= minLikes;
        })
        .map((t) => {
          const mediaKeys = t.attachments?.media_keys || [];
          const hasMedia = mediaKeys.length > 0;
          const mediaTypes = mediaKeys.map((k) => mediaMap.get(k) || "unknown");

          return {
            id: t.id,
            text: t.text,
            authorHandle: `@${cleanHandle}`,
            authorId: targetUserId,
            createdAt: t.created_at || new Date().toISOString(),
            likeCount: t.public_metrics?.like_count ?? 0,
            hasMedia,
            mediaTypes,
          };
        });
    } catch (error) {
      console.error(`[OfficialXApiTargetFetcher] Failed to fetch tweets for ${cleanHandle}:`, error);
      throw error;
    }
  }
}

/**
 * In-memory Mock Target Fetcher for local non-billed development and unit tests.
 */
export class MockTwitterTargetFetcher implements TwitterTargetFetcherAdapter {
  private mockStore: Map<string, TargetTweetItem[]> = new Map();
  public requireContextValidation: boolean = false;
  public lookupCallsCount = 0;
  public tweetReadCallsCount = 0;

  setMockTweets(handle: string, tweets: TargetTweetItem[]) {
    this.mockStore.set(handle.replace(/^@/, "").toLowerCase(), tweets);
  }

  async fetchTargetTweets(params: {
    handle: string;
    minLikes?: number;
    apiKey?: string;
    apiSecret?: string;
    accessToken?: string;
    accessSecret?: string;
    maxResults?: number;
    targetUserIdOverride?: string;
    scopedQuoteContext?: ScopedQuoteReadContext;
  }): Promise<TargetTweetItem[]> {
    const clean = params.handle.replace(/^@/, "").toLowerCase();

    if (this.requireContextValidation) {
      const isGeneral = isXDispatchEnabled() || isTestReadDispatchEnabled();
      if (!isGeneral) {
        if (!params.scopedQuoteContext) {
          throw new ScopedQuoteApprovalError(
            "DISPATCH_BLOCKED",
            "MockTwitterTargetFetcher: Read blocked by safety switch (no scopedQuoteContext)."
          );
        }
        validateScopedQuoteReadApproval(params.scopedQuoteContext, clean);
      }
    }

    if (!params.targetUserIdOverride) {
      this.lookupCallsCount++;
      if (params.scopedQuoteContext) {
        params.scopedQuoteContext.lookupCount = (params.scopedQuoteContext.lookupCount ?? 0) + 1;
      }
    }

    this.tweetReadCallsCount++;
    if (params.scopedQuoteContext) {
      params.scopedQuoteContext.readCount = (params.scopedQuoteContext.readCount ?? 0) + 1;
    }

    const stored = this.mockStore.get(clean) || [
      {
        id: "mock_tweet_newest_101",
        text: "Newest tweet content #viral",
        authorHandle: `@${params.handle.replace(/^@/, "")}`,
        createdAt: "2026-10-13T10:00:00Z",
        likeCount: 1500,
        hasMedia: false,
      },
      {
        id: "mock_tweet_mid_102",
        text: "Middle tweet content #tech",
        authorHandle: `@${params.handle.replace(/^@/, "")}`,
        createdAt: "2026-10-10T10:00:00Z",
        likeCount: 2000,
        hasMedia: false,
      },
      {
        id: "mock_tweet_oldest_103",
        text: "Oldest tweet content #deep",
        authorHandle: `@${params.handle.replace(/^@/, "")}`,
        createdAt: "2026-10-01T10:00:00Z",
        likeCount: 3000,
        hasMedia: false,
      },
    ];

    const minLikes = params.minLikes ?? 0;
    return stored.filter((t) => t.likeCount >= minLikes);
  }
}
