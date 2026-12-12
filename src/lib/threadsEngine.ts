/**
 * ThreadKeep Engine - High Performance Pure Node.js Threads Acquisition Engine
 * Ported verbatim from Auto-Threads (Zero Python, Zero Playwright, Zero Paid API)
 */

const USER_AGENT_MOBILE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4.1 Mobile/15E148 Safari/604.1';

export type ThreadsMediaItem = {
  type: 'image' | 'video';
  url: string;
  order: number;
};

export type ExtractedThreadsPost = {
  canonicalUrl: string;
  originalUrl: string;
  shortcode: string;
  username: string;
  text: string;
  mediaItems: ThreadsMediaItem[];
  mediaCount: number;
  processingTimeMs: number;
  fetchedAt: string;
};

export interface ThreadsEngineDeps {
  fetchImpl?: typeof fetch;
}

/**
 * Normalizes input Threads URL to standard canonical format
 */
export async function normalizeThreadsUrl(
  inputUrl: string,
  deps?: ThreadsEngineDeps
): Promise<{
  originalUrl: string;
  canonicalUrl: string;
  shortcode: string;
  username: string;
}> {
  const fetchImpl = deps?.fetchImpl ?? fetch;

  if (!inputUrl || typeof inputUrl !== 'string') {
    throw new Error('URL_INVALID: URLが指定されていないか、文字列ではありません。');
  }

  let clean = inputUrl.trim();
  if (!clean.startsWith('http://') && !clean.startsWith('https://')) {
    clean = 'https://' + clean;
  }

  clean = clean
    .replace('https://threads.com/', 'https://www.threads.net/')
    .replace('https://www.threads.com/', 'https://www.threads.net/');

  try {
    const parsed = new URL(clean);
    const host = parsed.hostname.toLowerCase();
    const isThreadsHost =
      host === 'threads.net' ||
      host.endsWith('.threads.net') ||
      host === 'threads.com' ||
      host.endsWith('.threads.com');
    if (!isThreadsHost) {
      throw new Error('URL_INVALID: ThreadsのURLではありません。');
    }

    if (parsed.pathname.includes('/share/')) {
      const res = await fetchImpl(clean, {
        method: 'GET',
        headers: { 'User-Agent': USER_AGENT_MOBILE },
        redirect: 'follow',
      });
      clean = res.url || clean;
    }

    const urlObj = new URL(clean);
    const pathParts = urlObj.pathname.split('/').filter(Boolean);

    let shortcode = '';
    let username = '';

    for (let i = 0; i < pathParts.length; i++) {
      if (pathParts[i].startsWith('@')) {
        username = pathParts[i];
      }
      if (pathParts[i] === 'post' || pathParts[i] === 't') {
        if (i + 1 < pathParts.length) {
          shortcode = pathParts[i + 1];
        }
      }
    }

    if (!shortcode && pathParts.length > 0) {
      const lastPart = pathParts[pathParts.length - 1];
      if (lastPart !== 'share') {
        shortcode = lastPart;
      }
    }

    if (!shortcode) {
      throw new Error('URL_INVALID: Threadsの投稿ID (shortcode) を抽出できませんでした。');
    }

    const canonicalUrl = username
      ? `https://www.threads.net/${username}/post/${shortcode}`
      : `https://www.threads.net/t/${shortcode}`;

    return {
      originalUrl: inputUrl,
      canonicalUrl,
      shortcode,
      username: username || 'Unknown',
    };
  } catch (err: any) {
    if (err.message?.startsWith('URL_INVALID')) throw err;
    throw new Error(`URL_INVALID: URLの解析に失敗しました (${err.message})`);
  }
}

/**
 * Clean HTML & unicode entities & escaped unicode
 */
export function decodeHtmlEntities(str: string): string {
  if (!str) return '';
  return str
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\u0026/g, '&')
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, code) => String.fromCharCode(parseInt(code, 16)))
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\')
    .replace(/\\/g, '')
    .trim();
}

/**
 * Extract Threads post details from HTML & embedded JSON
 */
export async function fetchThreadsPost(
  inputUrl: string,
  deps?: ThreadsEngineDeps
): Promise<{
  success: boolean;
  data: ExtractedThreadsPost;
}> {
  const fetchImpl = deps?.fetchImpl ?? fetch;
  const startTime = Date.now();
  const normalized = await normalizeThreadsUrl(inputUrl, deps);

  const res = await fetchImpl(normalized.canonicalUrl, {
    headers: {
      'User-Agent': USER_AGENT_MOBILE,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'ja-JP,ja;q=0.9,en-US;q=0.8,en;q=0.7',
    },
    redirect: 'follow',
  });

  if (!res.ok) {
    throw new Error(`FETCH_FAILED: サーバーがステータスコード ${res.status} を返しました。`);
  }

  const html = await res.text();
  const finalUrl = res.url || normalized.canonicalUrl;

  if (
    finalUrl.includes('error=invalid_post') ||
    html.includes('Page Not Found') ||
    html.includes('このページはご利用いただけません')
  ) {
    throw new Error('POST_NOT_FOUND: 投稿が存在しないか、削除されたか、非公開です。');
  }

  let username = normalized.username;
  if (username === 'Unknown') {
    const userMatch = finalUrl.match(/@([a-zA-Z0-9._]+)/) || html.match(/"username"\s*:\s*"([^"]+)"/);
    if (userMatch) {
      username = userMatch[1].startsWith('@') ? userMatch[1] : `@${userMatch[1]}`;
    }
  }

  let text = '';
  const ogDescMatch =
    html.match(/<meta\s+property="og:description"\s+content="([^"]*)"/i) ||
    html.match(/<meta\s+name="description"\s+content="([^"]*)"/i);
  if (ogDescMatch) {
    text = decodeHtmlEntities(ogDescMatch[1]);
  }

  const jsonLdMatch = html.match(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/i);
  if (jsonLdMatch) {
    try {
      const jsonLd = JSON.parse(jsonLdMatch[1]);
      if (jsonLd.articleBody && jsonLd.articleBody.length > text.length) {
        text = jsonLd.articleBody;
      }
      if (jsonLd.author && jsonLd.author.name && username === 'Unknown') {
        username = `@${jsonLd.author.name}`;
      }
    } catch {
      // Ignore malformed JSON-LD
    }
  }

  const mediaItems: ThreadsMediaItem[] = [];

  // SCOPED EXTRACTION STEP 1: Search JSON scripts for post node matching target shortcode
  function findTargetPostObject(obj: any, targetShortcode: string): any {
    if (!obj || typeof obj !== 'object') return null;

    if (Array.isArray(obj)) {
      for (const item of obj) {
        const found = findTargetPostObject(item, targetShortcode);
        if (found) return found;
      }
      return null;
    }

    const isMatchingCode = obj.code === targetShortcode || obj.shortcode === targetShortcode;
    if (
      isMatchingCode &&
      (obj.video_versions ||
        obj.carousel_media ||
        obj.image_versions2 ||
        obj.caption ||
        obj.user ||
        obj.media_type)
    ) {
      return obj;
    }

    if (obj.post && (obj.post.code === targetShortcode || obj.post.shortcode === targetShortcode)) {
      return obj.post;
    }
    if (obj.media && (obj.media.code === targetShortcode || obj.media.shortcode === targetShortcode)) {
      return obj.media;
    }

    for (const key of Object.keys(obj)) {
      if (
        key === 'related_posts' ||
        key === 'recommended_posts' ||
        key === 'recs' ||
        key === 'top_threads'
      ) {
        continue;
      }
      const found = findTargetPostObject(obj[key], targetShortcode);
      if (found) return found;
    }

    return null;
  }

  function isValidPostMediaUrl(url: string): boolean {
    if (!url || typeof url !== 'string') return false;
    if (url.includes('t51.2885-19')) return false; // Profile Avatar CDN path
    if (
      url.includes('s150x150') ||
      url.includes('s320x320') ||
      url.includes('p100x100') ||
      url.includes('p150x150') ||
      url.includes('p320x320')
    ) {
      return false;
    }
    if (url.includes('rsrc.php') || url.includes('static.cdninstagram.com')) return false;
    return true;
  }

  function findVideoVersionsInScope(node: any): any[] | null {
    if (!node || typeof node !== 'object') return null;

    if (node.video_versions && Array.isArray(node.video_versions) && node.video_versions.length > 0) {
      return node.video_versions;
    }

    const subNodes = [
      node.text_post_app_info?.linked_inline_media,
      node.text_post_app_info?.share_info?.quoted_attachment_post,
      node.text_post_app_info?.share_info?.quoted_post,
      node.text_post_app_info?.share_info?.reposted_post,
      node.quoted_post,
      node.reposted_post,
      node.media,
      node.post,
    ];

    for (const sub of subNodes) {
      if (sub && sub.video_versions && Array.isArray(sub.video_versions) && sub.video_versions.length > 0) {
        return sub.video_versions;
      }
    }

    return null;
  }

  function extractMediaFromTargetNode(targetNode: any): ThreadsMediaItem[] {
    const items: ThreadsMediaItem[] = [];
    if (!targetNode) return items;

    const processSingleMediaNode = (node: any, orderIdx = 0): boolean => {
      // 1. Check video_versions (direct or in attached sub-node)
      const videoVersions = findVideoVersionsInScope(node);
      if (videoVersions) {
        const sorted = [...videoVersions].sort((a: any, b: any) => {
          const scoreA = (a.width || 0) + (a.url?.includes('xpv_progressive') ? 10000 : 0);
          const scoreB = (b.width || 0) + (b.url?.includes('xpv_progressive') ? 10000 : 0);
          return scoreB - scoreA;
        });
        if (sorted[0]?.url) {
          items.push({
            type: 'video',
            url: sorted[0].url,
            order: orderIdx,
          });
          return true;
        }
      }

      // 2. Check video_url property
      const videoUrl =
        node.video_url ||
        node.text_post_app_info?.linked_inline_media?.video_url ||
        node.text_post_app_info?.share_info?.quoted_attachment_post?.video_url ||
        node.text_post_app_info?.share_info?.quoted_post?.video_url ||
        node.quoted_post?.video_url;
      if (videoUrl && typeof videoUrl === 'string' && videoUrl.startsWith('http')) {
        items.push({
          type: 'video',
          url: videoUrl,
          order: orderIdx,
        });
        return true;
      }

      // 3. Check image_versions2 (direct or in attached sub-node)
      let imageCandidates = node.image_versions2?.candidates;
      if (!imageCandidates && node.text_post_app_info?.linked_inline_media?.image_versions2?.candidates) {
        imageCandidates = node.text_post_app_info.linked_inline_media.image_versions2.candidates;
      }
      if (!imageCandidates && node.text_post_app_info?.share_info?.quoted_attachment_post?.image_versions2?.candidates) {
        imageCandidates = node.text_post_app_info.share_info.quoted_attachment_post.image_versions2.candidates;
      }
      if (!imageCandidates && node.text_post_app_info?.share_info?.quoted_post?.image_versions2?.candidates) {
        imageCandidates = node.text_post_app_info.share_info.quoted_post.image_versions2.candidates;
      }
      if (!imageCandidates && node.quoted_post?.image_versions2?.candidates) {
        imageCandidates = node.quoted_post.image_versions2.candidates;
      }

      if (imageCandidates && Array.isArray(imageCandidates) && imageCandidates.length > 0) {
        const validCandidates = imageCandidates.filter((c: any) => c.url && isValidPostMediaUrl(c.url));
        if (validCandidates.length > 0) {
          const sorted = [...validCandidates].sort((a: any, b: any) => (b.width || 0) - (a.width || 0));
          items.push({
            type: 'image',
            url: sorted[0].url,
            order: orderIdx,
          });
          return true;
        }
      }

      return false;
    };

    const carouselMedia =
      targetNode.carousel_media ||
      targetNode.text_post_app_info?.linked_inline_media?.carousel_media ||
      targetNode.text_post_app_info?.share_info?.quoted_attachment_post?.carousel_media ||
      targetNode.text_post_app_info?.share_info?.quoted_post?.carousel_media ||
      targetNode.quoted_post?.carousel_media;

    if (carouselMedia && Array.isArray(carouselMedia) && carouselMedia.length > 0) {
      carouselMedia.forEach((item: any, idx: number) => {
        processSingleMediaNode(item, idx);
      });
    } else {
      processSingleMediaNode(targetNode, 0);
    }

    return items;
  }

  const scriptRegex = /<script type="application\/json"[^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  let targetPostObj: any = null;

  while ((match = scriptRegex.exec(html)) !== null) {
    const content = match[1];
    if (content.includes(normalized.shortcode)) {
      try {
        const json = JSON.parse(content);
        const found = findTargetPostObject(json, normalized.shortcode);
        if (found) {
          targetPostObj = found;
          break;
        }
      } catch {
        // Ignore non-JSON script blocks
      }
    }
  }

  if (targetPostObj) {
    if (targetPostObj.caption?.text && targetPostObj.caption.text.length > text.length) {
      text = targetPostObj.caption.text;
    }
    if (targetPostObj.user?.username && username === 'Unknown') {
      username = `@${targetPostObj.user.username}`;
    }

    const extracted = extractMediaFromTargetNode(targetPostObj);
    mediaItems.push(...extracted);
  }

  // SCOPED EXTRACTION STEP 2: Fallback to head OpenGraph tags ONLY if JSON extraction yielded no items
  // AND the post is NOT a known video post type where video URL extraction failed
  if (mediaItems.length === 0) {
    const isKnownVideoType =
      targetPostObj &&
      (targetPostObj.media_type === 2 ||
        targetPostObj.media_type === 19 ||
        targetPostObj.video_versions ||
        targetPostObj.clips_metadata ||
        targetPostObj.text_post_app_info?.linked_inline_media?.video_versions ||
        targetPostObj.text_post_app_info?.share_info?.quoted_attachment_post?.video_versions);

    if (!isKnownVideoType) {
      const ogVideoMatch = html.match(/<meta\s+property="og:video"\s+content="([^"]*)"/i);
      if (ogVideoMatch) {
        const vUrl = decodeHtmlEntities(ogVideoMatch[1]);
        if (vUrl.startsWith('http')) {
          mediaItems.push({ type: 'video', url: vUrl, order: 0 });
        }
      } else {
        const ogImgMatch = html.match(/<meta\s+property="og:image"\s+content="([^"]*)"/i);
        if (ogImgMatch) {
          const iUrl = decodeHtmlEntities(ogImgMatch[1]);
          if (isValidPostMediaUrl(iUrl)) {
            mediaItems.push({ type: 'image', url: iUrl, order: 0 });
          }
        }
      }
    }
  }

  // Deduplicate media items by URL
  const uniqueMediaItems: ThreadsMediaItem[] = [];
  const seenUrls = new Set<string>();
  mediaItems.forEach(item => {
    if (item.url && !seenUrls.has(item.url)) {
      seenUrls.add(item.url);
      uniqueMediaItems.push({
        ...item,
        order: uniqueMediaItems.length,
      });
    }
  });

  const durationMs = Date.now() - startTime;

  return {
    success: true,
    data: {
      canonicalUrl: normalized.canonicalUrl,
      originalUrl: inputUrl,
      shortcode: normalized.shortcode,
      username,
      text,
      mediaItems: uniqueMediaItems,
      mediaCount: uniqueMediaItems.length,
      processingTimeMs: durationMs,
      fetchedAt: new Date().toISOString(),
    },
  };
}
