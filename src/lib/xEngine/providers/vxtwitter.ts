/**
 * VxTwitter Provider Implementation (Ported verbatim from Auto-Threads / XKeep)
 * Fetches public X metadata via VxTwitter API (api.vxtwitter.com) — $0 API cost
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
  id: 'vxtwitter',
  name: 'VxTwitter Open Metadata API',
  enabled: true,
  priority: 2,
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

  const endpointUrl = `https://api.vxtwitter.com/status/${postId}`;

  try {
    const res = await fetchImpl(endpointUrl, {
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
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
        `VxTwitter APIがステータス ${res.status} を返しました。`,
        { provider: config.id, status: res.status }
      );
    }

    const data = await res.json();

    if (!data || !data.tweetID) {
      throw new XEngineError('POST_NOT_FOUND', '投稿データを取得できませんでした。', {
        provider: config.id,
      });
    }

    // Strict Post ID Matching Check
    if (String(data.tweetID) !== String(postId)) {
      throw new XEngineError(
        'POST_ID_MISMATCH',
        `取得した投稿ID (${data.tweetID}) が要求ID (${postId}) と一致しません。`,
        { provider: config.id }
      );
    }

    // Media Extraction
    const media: XPostMedia[] = [];
    if (data.media_extended && Array.isArray(data.media_extended)) {
      data.media_extended.forEach((item: any, idx: number) => {
        if (item.type === 'image' && item.url) {
          media.push({
            id: `img_${idx + 1}`,
            type: 'image',
            url: item.url,
            width: item.size?.w,
            height: item.size?.h,
            mimeType: 'image/jpeg',
          });
        } else if ((item.type === 'video' || item.type === 'gif') && item.url) {
          media.push({
            id: `${item.type}_${idx + 1}`,
            type: item.type === 'gif' ? 'gif' : 'video',
            url: item.url,
            previewUrl: item.thumbnail_url,
            durationMs: item.duration_millis,
            mimeType: 'video/mp4',
          });
        }
      });
    }

    const author = {
      username: data.user_screen_name || 'unknown',
      displayName: data.user_name,
      profileImageUrl: data.user_profile_image_url,
    };

    const metrics = {
      replies: data.replies,
      reposts: data.retweets,
      likes: data.likes,
    };

    const result: XPostResult = {
      platform: 'x',
      postId: String(data.tweetID),
      canonicalUrl: data.tweetURL || `https://x.com/${author.username}/status/${postId}`,
      author,
      text: data.text || '',
      createdAt: data.date,
      language: data.lang,
      metrics,
      media,
      replyTo: data.replyingTo ? { username: data.replyingTo } : undefined,
    };

    return result;
  } catch (err: any) {
    clearTimeout(timer);
    if (err.name === 'AbortError') {
      throw new XEngineError(
        'TIMEOUT',
        `VxTwitter API リクエストがタイムアウト (${timeout}ms) しました。`,
        { provider: config.id }
      );
    }
    if (err instanceof XEngineError) throw err;
    throw new XEngineError(
      'PROVIDER_FETCH_FAILED',
      `VxTwitter API 通信エラー: ${err.message}`,
      { provider: config.id, originalError: err.message }
    );
  }
}

export const vxtwitterProvider: ProviderModule = {
  config,
  fetchPost,
};
