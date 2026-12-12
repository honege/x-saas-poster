/**
 * X Engine URL Normalizer & Post ID Extractor (Ported verbatim from Auto-Threads / XKeep)
 * Pure Node.js / Zero External Dependencies
 */

import { XEngineError } from "./types";

export interface NormalizedXUrl {
  originalUrl: string;
  canonicalUrl: string;
  postId: string;
  username: string;
}

/**
 * Normalizes input X/Twitter URL and extracts post ID
 */
export function normalizeXUrl(inputUrl: string): NormalizedXUrl {
  if (!inputUrl || typeof inputUrl !== 'string') {
    throw new XEngineError('INVALID_INPUT', 'URLが指定されていないか、文字列ではありません。');
  }

  let clean = inputUrl.trim();
  if (!clean.startsWith('http://') && !clean.startsWith('https://')) {
    clean = 'https://' + clean;
  }

  try {
    const parsed = new URL(clean);
    const host = parsed.hostname.toLowerCase();

    const allowedHosts = [
      'x.com',
      'www.x.com',
      'twitter.com',
      'www.twitter.com',
      'mobile.twitter.com',
      'mobile.x.com',
      'fixupx.com',
      'fxtwitter.com',
      'vxtwitter.com',
    ];

    const isAllowedHost = allowedHosts.some(h => host === h || host.endsWith('.' + h));
    if (!isAllowedHost) {
      throw new XEngineError('INVALID_DOMAIN', 'X (Twitter) の投稿URLを入力してください。');
    }

    // Match status ID pattern: /status/123456789... or /statuses/123456789...
    const statusMatch = parsed.pathname.match(/(?:\/status\/|\/statuses\/)(\d+)/i);
    if (!statusMatch) {
      throw new XEngineError('INVALID_POST_ID', 'URLからXの投稿ID (status ID) を抽出できませんでした。');
    }

    const postId = statusMatch[1];

    // Extract username if present (e.g. /jack/status/20 -> jack)
    const pathParts = parsed.pathname.split('/').filter(Boolean);
    let username = 'i'; // Default fallback path username
    if (pathParts.length >= 2 && (pathParts[1] === 'status' || pathParts[1] === 'statuses')) {
      username = pathParts[0];
    }

    const canonicalUrl = `https://x.com/${username}/status/${postId}`;

    return {
      originalUrl: inputUrl,
      canonicalUrl,
      postId,
      username,
    };
  } catch (err: any) {
    if (err instanceof XEngineError) throw err;
    throw new XEngineError('URL_PARSE_ERROR', `URLの解析に失敗しました: ${err.message}`);
  }
}
