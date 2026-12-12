/**
 * Pure DB-only helper to extract any already-stored post engagement metrics
 * from existing PostJob.payload JSON without making any paid X API calls.
 */
export interface StoredPostMetrics {
  impressions: number | null;
  likes: number | null;
  retweets: number | null;
  replies: number | null;
  hasAnyMetric: boolean;
}

function toOptionalCount(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    return parseInt(value.trim(), 10);
  }
  return null;
}

export function extractStoredPostMetrics(payload: unknown): StoredPostMetrics {
  const obj = payload && typeof payload === "object" ? (payload as Record<string, any>) : null;
  const src =
    (obj?.metrics && typeof obj.metrics === "object" ? obj.metrics : null) ||
    (obj?.public_metrics && typeof obj.public_metrics === "object" ? obj.public_metrics : null) ||
    (obj?.extra?.metrics && typeof obj.extra.metrics === "object" ? obj.extra.metrics : null) ||
    null;

  if (!src) {
    return {
      impressions: null,
      likes: null,
      retweets: null,
      replies: null,
      hasAnyMetric: false,
    };
  }

  const impressions = toOptionalCount(
    src.impressions ?? src.impression_count ?? src.views
  );
  const likes = toOptionalCount(src.likes ?? src.like_count);
  const retweets = toOptionalCount(
    src.retweets ?? src.reposts ?? src.retweet_count
  );
  const replies = toOptionalCount(src.replies ?? src.reply_count);

  return {
    impressions,
    likes,
    retweets,
    replies,
    hasAnyMetric:
      impressions !== null || likes !== null || retweets !== null || replies !== null,
  };
}
