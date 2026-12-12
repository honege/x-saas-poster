/**
 * FixTweet Provider Implementation (Ported verbatim from Auto-Threads / XKeep)
 * Fetches public X metadata via FixTweet API (api.fxtwitter.com) — $0 API cost
 * Pure Node.js / Zero UI / Zero DB Dependencies
 */

import {
  ProviderConfig,
  ProviderFetchOptions,
  ProviderModule,
  XEngineError,
  XPostMedia,
  XPostResult,
} from "../types";

export const config: ProviderConfig = {
  id: 'fxtwitter',
  name: 'FixTweet Open Metadata API',
  enabled: true,
  priority: 1,
  timeoutMs: 8000,
  maxRetries: 1,
};

export async function fetchPost(
  postId: string,
  options: ProviderFetchOptions = {}
): Promise<XPostResult> {
  const timeout = options.timeoutMs || config.timeoutMs;
  const fetchImpl = options.fetchImpl ?? fetch;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);

  const endpointUrl = `https://api.fxtwitter.com/status/${postId}`;

  try {
    const res = await fetchImpl(endpointUrl, {
      method: 'GET',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
        Accept: 'application/json',
      },
      signal: controller.signal,
    });

    clearTimeout(timer);

    if (!res.ok) {
      if (res.status === 404) {
        throw new XEngineError(
          'POST_NOT_FOUND',
          '投稿が存在しないか、削除されたか、非公開アカウントです。',
          { provider: config.id, status: res.status }
        );
      }
      throw new XEngineError(
        'PROVIDER_HTTP_ERROR',
        `FixTweet APIがステータス ${res.status} を返しました。`,
        { provider: config.id, status: res.status }
      );
    }

    const data = await res.json();

    if (data.code !== 200 || !data.tweet) {
      throw new XEngineError(
        'POST_NOT_FOUND',
        data.message || '投稿データを取得できませんでした。',
        { provider: config.id }
      );
    }

    const tweet = data.tweet;

    // Strict Post ID Matching Check
    if (String(tweet.id) !== String(postId)) {
      throw new XEngineError(
        'POST_ID_MISMATCH',
        `取得した投稿ID (${tweet.id}) が要求ID (${postId}) と一致しません。`,
        { provider: config.id }
      );
    }

    // Media Extraction
    const media: XPostMedia[] = [];

    if (tweet.media && tweet.media.all && Array.isArray(tweet.media.all)) {
      tweet.media.all.forEach((item: any, idx: number) => {
        if (item.type === 'photo' && item.url) {
          media.push({
            id: `img_${idx + 1}`,
            type: 'image',
            url: item.url,
            width: item.width,
            height: item.height,
            mimeType: 'image/jpeg',
          });
        } else if ((item.type === 'video' || item.type === 'gif') && item.url) {
          media.push({
            id: `${item.type}_${idx + 1}`,
            type: item.type === 'gif' ? 'gif' : 'video',
            url: item.url,
            previewUrl: item.thumbnail_url,
            width: item.width,
            height: item.height,
            durationMs: item.duration ? Math.round(item.duration * 1000) : undefined,
            mimeType: 'video/mp4',
          });
        }
      });
    }

    // Author
    const author = {
      id: tweet.author?.id,
      username: tweet.author?.screen_name || 'unknown',
      displayName: tweet.author?.name,
      profileImageUrl: tweet.author?.avatar_url,
    };

    // Metrics
    const metrics = {
      replies: tweet.replies,
      reposts: tweet.retweets,
      likes: tweet.likes,
      quotes: tweet.quotes,
      views: tweet.views,
    };

    // Handle Quoted Post separately
    let quotedPost: XPostResult | undefined = undefined;
    if (tweet.quote) {
      const q = tweet.quote;
      const qMedia: XPostMedia[] = [];
      if (q.media && q.media.all) {
        q.media.all.forEach((item: any, idx: number) => {
          qMedia.push({
            id: `q_media_${idx + 1}`,
            type: item.type === 'photo' ? 'image' : item.type === 'gif' ? 'gif' : 'video',
            url: item.url,
            previewUrl: item.thumbnail_url,
          });
        });
      }
      quotedPost = {
        platform: 'x',
        postId: String(q.id),
        canonicalUrl: q.url || `https://x.com/${q.author?.screen_name || 'i'}/status/${q.id}`,
        author: {
          username: q.author?.screen_name || 'unknown',
          displayName: q.author?.name,
          profileImageUrl: q.author?.avatar_url,
        },
        text: q.text || '',
        createdAt: q.created_at,
        media: qMedia,
      };
    }

    // Handle Reply info
    let replyTo: { postId?: string; username?: string } | undefined = undefined;
    if (tweet.replying_to) {
      replyTo = {
        postId: tweet.replying_to_status || undefined,
        username: tweet.replying_to,
      };
    }

    const result: XPostResult = {
      platform: 'x',
      postId: String(tweet.id),
      canonicalUrl: tweet.url || `https://x.com/${author.username}/status/${postId}`,
      author,
      text: tweet.text || '',
      createdAt: tweet.created_at,
      language: tweet.lang,
      metrics,
      media,
      replyTo,
      quotedPost,
    };

    return result;
  } catch (err: any) {
    clearTimeout(timer);
    if (err.name === 'AbortError') {
      throw new XEngineError(
        'TIMEOUT',
        `FixTweet API リクエストがタイムアウト (${timeout}ms) しました。`,
        { provider: config.id }
      );
    }
    if (err instanceof XEngineError) throw err;
    throw new XEngineError(
      'PROVIDER_FETCH_FAILED',
      `FixTweet API 通信エラー: ${err.message}`,
      { provider: config.id, originalError: err.message }
    );
  }
}

export const fxtwitterProvider: ProviderModule = {
  config,
  fetchPost,
};
