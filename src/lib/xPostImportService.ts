import {
  buildOAuth1Header,
  isValidNumericXId,
  XOAuth1Credentials,
} from "./xMediaUploadV2";
import {
  AllowedMediaMimeType,
  detectMediaFromMagicBytes,
  MEDIA_LIMITS,
  uploadValidatedBufferToStorage,
} from "./mediaStorage";
import { X_API_PRICING } from "./xApiPricing";
import { fetchXPost } from "./xEngine";
import { fetchThreadsPost } from "./threadsEngine";

export const ALLOWED_X_POST_HOSTS = new Set([
  "x.com",
  "www.x.com",
  "mobile.x.com",
  "twitter.com",
  "www.twitter.com",
  "mobile.twitter.com",
]);

export const ALLOWED_X_MEDIA_HOSTS = new Set([
  "pbs.twimg.com",
  "video.twimg.com",
]);

const ALLOWED_THREADS_MEDIA_HOST_SUFFIXES = [
  ".cdninstagram.com",
  ".fbcdn.net",
];

const BLOCKED_EXTERNAL_MEDIA_HOSTS = new Set([
  "static.cdninstagram.com",
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
]);

const USER_AGENT_MOBILE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4.1 Mobile/15E148 Safari/604.1";

export const PROXY_MEDIA_MAX_BYTES = 4 * 1024 * 1024; // 4MB safe serverless relay ceiling

export interface ParsedXPostUrl {
  valid: boolean;
  postId?: string;
  authorHandleFromUrl?: string;
  canonicalUrl?: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface ImportedXMediaCandidate {
  mediaKey: string;
  type: "IMAGE" | "VIDEO";
  url: string;
  previewUrl?: string;
  contentType: string;
  durationSeconds?: number;
}

export interface FetchedXPostPreview {
  success: boolean;
  apiProvider: "OFFICIAL" | "AUTOTHREADS_X_ENGINE" | "AUTOTHREADS_THREADS_ENGINE";
  platform?: "x" | "threads";
  providerUsed?: string;
  estimatedCostUsd: number;
  postId?: string;
  canonicalUrl?: string;
  authorHandle?: string;
  text?: string;
  createdAt?: string;
  media?: ImportedXMediaCandidate[];
  unsupportedMediaNotes?: string[];
  errorCode?: string;
  errorMessage?: string;
}

/**
 * Detects whether an input URL is an X (Twitter) post or a Threads post.
 */
export function detectImportPlatform(rawUrl: string): "x" | "threads" | null {
  let clean = String(rawUrl || "").trim();
  if (!clean) return null;
  if (!clean.startsWith("http://") && !clean.startsWith("https://")) {
    clean = "https://" + clean;
  }
  try {
    const host = new URL(clean).hostname.toLowerCase();
    if (
      host === "threads.net" ||
      host.endsWith(".threads.net") ||
      host === "threads.com" ||
      host.endsWith(".threads.com")
    ) {
      return "threads";
    }
    const xHosts = [
      "x.com",
      "twitter.com",
      "fixupx.com",
      "fxtwitter.com",
      "vxtwitter.com",
    ];
    if (xHosts.some((h) => host === h || host.endsWith("." + h))) {
      return "x";
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Strictly parses an official X / Twitter post URL.
 * Allows ONLY x.com / twitter.com (+ www/mobile subdomains) with numeric `/status/<id>`.
 */
export function parseOfficialXPostUrl(rawUrl: string): ParsedXPostUrl {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) {
    return {
      valid: false,
      errorCode: "EMPTY_URL",
      errorMessage: "X投稿URLを入力してください。",
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      errorCode: "INVALID_URL",
      errorMessage: "有効なURL形式ではありません。",
    };
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return {
      valid: false,
      errorCode: "INVALID_PROTOCOL",
      errorMessage: "http/https のX投稿URLを入力してください。",
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_X_POST_HOSTS.has(host)) {
    return {
      valid: false,
      errorCode: "UNSUPPORTED_HOST",
      errorMessage:
        "x.com または twitter.com の投稿URLのみ指定できます（他ドメインの取得は不可）。",
    };
  }

  const match = parsed.pathname.match(
    /^\/(?:([A-Za-z0-9_]{1,15})|i(?:\/web)?)\/status(?:es)?\/(\d+)(?:\/.*)?$/i
  );
  if (!match) {
    return {
      valid: false,
      errorCode: "INVALID_STATUS_PATH",
      errorMessage: "Xの投稿URL（.../status/数字ID）を指定してください。",
    };
  }

  const author = match[1] ? match[1] : undefined;
  const postId = match[2];
  if (!isValidNumericXId(postId)) {
    return {
      valid: false,
      errorCode: "INVALID_POST_ID",
      errorMessage: "投稿IDが有効な数値文字列ではありません。",
    };
  }

  const canonicalUrl = author
    ? `https://x.com/${author}/status/${postId}`
    : `https://x.com/i/web/status/${postId}`;

  return {
    valid: true,
    postId,
    authorHandleFromUrl: author ? `@${author}` : undefined,
    canonicalUrl,
  };
}

/**
 * SSRF guard: strictly allows ONLY official X media CDN hosts (pbs.twimg.com / video.twimg.com) over HTTPS.
 */
export function validateOfficialXMediaDownloadUrl(rawUrl: string): {
  valid: boolean;
  url?: string;
  errorCode?: string;
  errorMessage?: string;
} {
  let parsed: URL;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    return {
      valid: false,
      errorCode: "INVALID_MEDIA_URL",
      errorMessage: "不正なメディアURLです。",
    };
  }

  if (parsed.protocol !== "https:") {
    return {
      valid: false,
      errorCode: "HTTPS_REQUIRED",
      errorMessage: "HTTPSのX公式メディアURLのみ取得できます。",
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_X_MEDIA_HOSTS.has(host)) {
    return {
      valid: false,
      errorCode: "UNTRUSTED_EXTERNAL_MEDIA_HOST",
      errorMessage:
        "X公式メディアホスト（pbs.twimg.com / video.twimg.com）以外の取得は遮断されます。",
    };
  }

  return { valid: true, url: parsed.toString() };
}

/**
 * SSRF guard for ported Auto-Threads X + Threads post copy ingestion.
 * Strictly allows ONLY HTTPS URLs on X media CDNs (`pbs.twimg.com`, `video.twimg.com`)
 * and Threads/Meta media CDNs (`*.cdninstagram.com`, `*.fbcdn.net`).
 * Blocks HTTP, IP literals, localhost, credentials in URL, and untrusted domains.
 */
export function validateExternalMediaDownloadUrl(rawUrl: string): {
  valid: boolean;
  url?: string;
  errorCode?: string;
  errorMessage?: string;
} {
  let parsed: URL;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    return {
      valid: false,
      errorCode: "INVALID_MEDIA_URL",
      errorMessage: "不正なメディアURLです。",
    };
  }

  if (parsed.protocol !== "https:") {
    return {
      valid: false,
      errorCode: "HTTPS_REQUIRED",
      errorMessage: "HTTPSのメディアURLのみ取り込めます。",
    };
  }

  if (parsed.username || parsed.password || parsed.port) {
    return {
      valid: false,
      errorCode: "UNTRUSTED_EXTERNAL_MEDIA_HOST",
      errorMessage: "不正なポートまたは認証情報付きURLは遮断されます。",
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (
    BLOCKED_EXTERNAL_MEDIA_HOSTS.has(host) ||
    /^\d+\.\d+\.\d+\.\d+$/.test(host) ||
    host.includes(":")
  ) {
    return {
      valid: false,
      errorCode: "UNTRUSTED_EXTERNAL_MEDIA_HOST",
      errorMessage: "許可されていないメディアホストへのアクセスは遮断されます。",
    };
  }

  if (ALLOWED_X_MEDIA_HOSTS.has(host)) {
    return { valid: true, url: parsed.toString() };
  }

  const isAllowedThreadsCdn = ALLOWED_THREADS_MEDIA_HOST_SUFFIXES.some(
    (suffix) => host.endsWith(suffix) && host.length > suffix.length
  );
  if (isAllowedThreadsCdn) {
    return { valid: true, url: parsed.toString() };
  }

  return {
    valid: false,
    errorCode: "UNTRUSTED_EXTERNAL_MEDIA_HOST",
    errorMessage:
      "許可されたX / Threads公式CDNホスト以外のメディア取得は遮断されます。",
  };
}

/**
 * Standard Phase 8-44 Post Fetch (Ported Auto-Threads engines).
 * - X posts: `fetchXPost` (FixTweet -> VxTwitter) — $0 API cost
 * - Threads posts: `fetchThreadsPost` (public web HTML/JSON extraction) — $0 API cost
 * NEVER falls back to paid X Official API v2.
 */
export async function fetchImportedPostFree(
  params: {
    url: string;
    platform?: "x" | "threads" | "auto";
  },
  deps?: {
    fetchImpl?: typeof fetch;
  }
): Promise<FetchedXPostPreview> {
  const detected =
    params.platform && params.platform !== "auto"
      ? params.platform
      : detectImportPlatform(params.url);

  if (!detected) {
    return {
      success: false,
      apiProvider: "AUTOTHREADS_X_ENGINE",
      estimatedCostUsd: 0,
      errorCode: "UNSUPPORTED_URL",
      errorMessage:
        "X (x.com / twitter.com) または Threads (threads.net / threads.com) の投稿URLを入力してください。",
    };
  }

  if (detected === "threads") {
    try {
      const res = await fetchThreadsPost(params.url, { fetchImpl: deps?.fetchImpl });
      const data = res.data;
      const media: ImportedXMediaCandidate[] = (data.mediaItems || []).map((m, idx) => ({
        mediaKey: `threads_${m.type}_${idx + 1}`,
        type: m.type === "video" ? "VIDEO" : "IMAGE",
        url: m.url,
        previewUrl: m.type === "image" ? m.url : undefined,
        contentType: m.type === "video" ? "video/mp4" : "image/jpeg",
      }));
      return {
        success: true,
        apiProvider: "AUTOTHREADS_THREADS_ENGINE",
        platform: "threads",
        providerUsed: "threadsEngine",
        estimatedCostUsd: 0,
        postId: data.shortcode,
        canonicalUrl: data.canonicalUrl,
        authorHandle: data.username.startsWith("@") ? data.username : `@${data.username}`,
        text: data.text || "",
        createdAt: data.fetchedAt,
        media,
      };
    } catch (err: any) {
      return {
        success: false,
        apiProvider: "AUTOTHREADS_THREADS_ENGINE",
        platform: "threads",
        estimatedCostUsd: 0,
        errorCode: "THREADS_FETCH_FAILED",
        errorMessage: err?.message || "Threads投稿の取得に失敗しました。",
      };
    }
  }

  // X post via ported Auto-Threads xEngine (ZERO paid X API fallback)
  try {
    const res = await fetchXPost(params.url, { fetchImpl: deps?.fetchImpl });
    const data = res.data;
    const media: ImportedXMediaCandidate[] = [];
    const unsupportedMediaNotes: string[] = [];

    for (let idx = 0; idx < (data.media || []).length; idx++) {
      const m = data.media[idx];
      if (m.type === "gif") {
        unsupportedMediaNotes.push(
          "アニメーションGIFはX-Driver自動投稿の初期制限により対象外です（画像・MP4動画のみ対応）。"
        );
        continue;
      }
      const durationSeconds =
        typeof m.durationMs === "number" ? Math.ceil(m.durationMs / 1000) : undefined;
      if (
        m.type === "video" &&
        durationSeconds &&
        durationSeconds > MEDIA_LIMITS.VIDEO_MAX_DURATION_SECONDS
      ) {
        unsupportedMediaNotes.push(
          `動画（${durationSeconds}秒）は上限（${MEDIA_LIMITS.VIDEO_MAX_DURATION_SECONDS}秒）を超えているため取り込み対象外です。`
        );
        continue;
      }
      media.push({
        mediaKey: m.id || `x_${m.type}_${idx + 1}`,
        type: m.type === "video" ? "VIDEO" : "IMAGE",
        url: m.url,
        previewUrl: m.previewUrl || (m.type === "image" ? m.url : undefined),
        contentType: m.mimeType || (m.type === "video" ? "video/mp4" : "image/jpeg"),
        durationSeconds,
      });
    }

    return {
      success: true,
      apiProvider: "AUTOTHREADS_X_ENGINE",
      platform: "x",
      providerUsed: res.providerUsed,
      estimatedCostUsd: 0,
      postId: data.postId,
      canonicalUrl: data.canonicalUrl,
      authorHandle: data.author?.username
        ? `@${data.author.username.replace(/^@/, "")}`
        : "",
      text: data.text || "",
      createdAt: data.createdAt,
      media,
      unsupportedMediaNotes:
        unsupportedMediaNotes.length > 0 ? unsupportedMediaNotes : undefined,
    };
  } catch (err: any) {
    return {
      success: false,
      apiProvider: "AUTOTHREADS_X_ENGINE",
      platform: "x",
      estimatedCostUsd: 0,
      errorCode: err?.code || "X_FETCH_FAILED",
      errorMessage: err?.message || "X投稿の取得に失敗しました。",
    };
  }
}

/**
 * Legacy helper retained only for isolated unit test compatibility.
 * Phase 8-44 strictly does NOT use this as the standard post copy method or automatic fallback.
 */
export async function fetchOfficialXPostByUrl(
  params: {
    url: string;
    credentials: XOAuth1Credentials;
  },
  deps?: {
    fetchImpl?: typeof fetch;
  }
): Promise<FetchedXPostPreview> {
  const fetchImpl = deps?.fetchImpl ?? fetch;
  const parsedUrl = parseOfficialXPostUrl(params.url);
  if (!parsedUrl.valid || !parsedUrl.postId) {
    return {
      success: false,
      apiProvider: "OFFICIAL",
      estimatedCostUsd: 0,
      errorCode: parsedUrl.errorCode || "INVALID_URL",
      errorMessage: parsedUrl.errorMessage || "無効なX投稿URLです。",
    };
  }

  const apiUrl =
    `https://api.x.com/2/tweets/${encodeURIComponent(parsedUrl.postId)}` +
    `?tweet.fields=created_at,attachments,author_id` +
    `&expansions=attachments.media_keys,author_id` +
    `&media.fields=type,url,preview_image_url,variants,duration_ms` +
    `&user.fields=username`;

  try {
    const authHeader = buildOAuth1Header({
      method: "GET",
      url: apiUrl,
      credentials: params.credentials,
    });

    const res = await fetchImpl(apiUrl, {
      method: "GET",
      headers: { Authorization: authHeader },
    });

    const rawText = await res.text();
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        return {
          success: false,
          apiProvider: "OFFICIAL",
          estimatedCostUsd: 0,
          errorCode: "X_API_AUTH_OR_PERMISSION_ERROR",
          errorMessage: `X公式APIの認証・権限エラー (HTTP ${res.status})。`,
        };
      }
      if (res.status === 402) {
        return {
          success: false,
          apiProvider: "OFFICIAL",
          estimatedCostUsd: 0,
          errorCode: "PAYMENT_REQUIRED",
          errorMessage: "X公式APIのクレジット残高不足 (HTTP 402)。",
        };
      }
      if (res.status === 429) {
        return {
          success: false,
          apiProvider: "OFFICIAL",
          estimatedCostUsd: 0,
          errorCode: "RATE_LIMIT_EXCEEDED",
          errorMessage: "X公式APIのレート制限に達しました (HTTP 429)。",
        };
      }
      return {
        success: false,
        apiProvider: "OFFICIAL",
        estimatedCostUsd: 0,
        errorCode: "X_API_FETCH_FAILED",
        errorMessage: `投稿の取得に失敗しました (HTTP ${res.status})。`,
      };
    }

    const json: any = JSON.parse(rawText);
    if (!json?.data || !json.data.id) {
      return {
        success: false,
        apiProvider: "OFFICIAL",
        estimatedCostUsd: 0,
        errorCode: "POST_NOT_ACCESSIBLE",
        errorMessage: "投稿を取得できませんでした（非公開・削除済み、またはアクセス制限）。",
      };
    }

    const authorUser = Array.isArray(json?.includes?.users)
      ? json.includes.users.find((u: any) => u.id === json.data.author_id) || json.includes.users[0]
      : null;
    const authorHandle = authorUser?.username
      ? `@${String(authorUser.username).replace(/^@/, "")}`
      : parsedUrl.authorHandleFromUrl || "";

    const mediaList: ImportedXMediaCandidate[] = [];
    const unsupportedMediaNotes: string[] = [];
    const includesMedia: any[] = Array.isArray(json?.includes?.media) ? json.includes.media : [];
    const mediaMap = new Map<string, any>();
    for (const m of includesMedia) {
      if (m?.media_key) mediaMap.set(m.media_key, m);
    }

    const mediaKeys: string[] = Array.isArray(json?.data?.attachments?.media_keys)
      ? json.data.attachments.media_keys
      : [];

    for (const key of mediaKeys) {
      const m = mediaMap.get(key);
      if (!m) continue;

      if (m.type === "photo" && typeof m.url === "string") {
        const hostCheck = validateOfficialXMediaDownloadUrl(m.url);
        if (hostCheck.valid && hostCheck.url) {
          mediaList.push({
            mediaKey: key,
            type: "IMAGE",
            url: hostCheck.url,
            previewUrl: hostCheck.url,
            contentType: "image/jpeg",
          });
        }
      } else if (m.type === "video") {
        const variants: any[] = Array.isArray(m.variants) ? m.variants : [];
        const mp4Variants = variants
          .filter(
            (v) =>
              v?.content_type === "video/mp4" &&
              typeof v?.url === "string" &&
              validateOfficialXMediaDownloadUrl(v.url).valid
          )
          .sort((a, b) => Number(b.bit_rate || 0) - Number(a.bit_rate || 0));

        const durationSeconds =
          typeof m.duration_ms === "number" ? Math.ceil(m.duration_ms / 1000) : undefined;

        if (mp4Variants.length > 0) {
          if (durationSeconds && durationSeconds > MEDIA_LIMITS.VIDEO_MAX_DURATION_SECONDS) {
            unsupportedMediaNotes.push(
              `動画（${durationSeconds}秒）は上限（${MEDIA_LIMITS.VIDEO_MAX_DURATION_SECONDS}秒）を超えているため取り込み対象外です。`
            );
          } else {
            mediaList.push({
              mediaKey: key,
              type: "VIDEO",
              url: mp4Variants[0].url,
              previewUrl: typeof m.preview_image_url === "string" ? m.preview_image_url : undefined,
              contentType: "video/mp4",
              durationSeconds,
            });
          }
        }
      } else if (m.type === "animated_gif") {
        unsupportedMediaNotes.push("アニメーションGIFは未対応のため取り込み対象外です。");
      }
    }

    return {
      success: true,
      apiProvider: "OFFICIAL",
      platform: "x",
      estimatedCostUsd: X_API_PRICING.TWEET_READ_PER_ITEM_USD,
      postId: String(json.data.id),
      canonicalUrl: authorHandle
        ? `https://x.com/${authorHandle.replace(/^@/, "")}/status/${json.data.id}`
        : parsedUrl.canonicalUrl,
      authorHandle,
      text: String(json.data.text || ""),
      createdAt: json.data.created_at,
      media: mediaList,
      unsupportedMediaNotes: unsupportedMediaNotes.length > 0 ? unsupportedMediaNotes : undefined,
    };
  } catch (err: any) {
    return {
      success: false,
      apiProvider: "OFFICIAL",
      estimatedCostUsd: 0,
      errorCode: "X_API_NETWORK_ERROR",
      errorMessage: `投稿取得通信エラー: ${err?.message || "Network error"}`,
    };
  }
}

/**
 * Downloads and magic-byte validates an external media buffer from allowlisted X/Threads CDN hosts.
 */
export async function fetchValidatedExternalMediaBuffer(
  params: {
    mediaUrl: string;
    expectedKind?: "IMAGE" | "VIDEO";
    maxBytes?: number;
    validator?: typeof validateExternalMediaDownloadUrl;
  },
  deps?: {
    fetchImpl?: typeof fetch;
  }
): Promise<{
  success: boolean;
  buffer?: Buffer;
  kind?: "IMAGE" | "VIDEO";
  mimeType?: AllowedMediaMimeType;
  errorCode?: string;
  errorMessage?: string;
}> {
  const fetchImpl = deps?.fetchImpl ?? fetch;
  const validator = params.validator ?? validateExternalMediaDownloadUrl;

  const urlCheck = validator(params.mediaUrl);
  if (!urlCheck.valid || !urlCheck.url) {
    return {
      success: false,
      errorCode: urlCheck.errorCode,
      errorMessage: urlCheck.errorMessage,
    };
  }

  // Manual redirect handling (max 3 hops) so EVERY redirect target is also allowlist-validated!
  let currentUrl = urlCheck.url;
  let res: Response | null = null;
  for (let hop = 0; hop < 4; hop++) {
    res = await fetchImpl(currentUrl, {
      method: "GET",
      redirect: "manual",
      headers: {
        "User-Agent": USER_AGENT_MOBILE,
        Accept: "*/*",
      },
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) {
        return {
          success: false,
          errorCode: "INVALID_REDIRECT",
          errorMessage: "メディア取得時のリダイレクト先が不正です。",
        };
      }
      const nextResolved = new URL(loc, currentUrl).toString();
      const nextCheck = validator(nextResolved);
      if (!nextCheck.valid || !nextCheck.url) {
        return {
          success: false,
          errorCode: "UNTRUSTED_REDIRECT_HOST",
          errorMessage: "許可されていないリダイレクト先ホストへのアクセスを遮断しました。",
        };
      }
      currentUrl = nextCheck.url;
      continue;
    }
    break;
  }

  if (!res || !res.ok) {
    return {
      success: false,
      errorCode: "EXTERNAL_MEDIA_FETCH_FAILED",
      errorMessage: `メディアファイルの取得に失敗しました (HTTP ${res?.status ?? 0})。`,
    };
  }

  const maxBytes =
    params.maxBytes ??
    (params.expectedKind === "VIDEO"
      ? MEDIA_LIMITS.VIDEO_MAX_BYTES
      : MEDIA_LIMITS.IMAGE_MAX_BYTES);
  const headerLen = Number(res.headers.get("content-length") || 0);
  if (headerLen > maxBytes) {
    return {
      success: false,
      errorCode: params.expectedKind === "VIDEO" ? "VIDEO_SIZE_EXCEEDED" : "IMAGE_SIZE_EXCEEDED",
      errorMessage:
        params.expectedKind === "VIDEO"
          ? "動画容量が上限を超えています。"
          : "画像容量が5MB上限を超えています。",
    };
  }

  const arrayBuffer = await res.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);
  if (buffer.length === 0 || buffer.length > maxBytes) {
    return {
      success: false,
      errorCode: params.expectedKind === "VIDEO" ? "VIDEO_SIZE_EXCEEDED" : "IMAGE_SIZE_EXCEEDED",
      errorMessage: "取得したメディアのサイズが不正または上限超過です。",
    };
  }

  const detected = detectMediaFromMagicBytes(buffer);
  if (!detected.valid || !detected.mimeType || !detected.kind) {
    return {
      success: false,
      errorCode: detected.errorCode || "INVALID_MEDIA_BINARY",
      errorMessage: detected.errorMessage || "取得したファイルが対応形式ではありません。",
    };
  }

  if (params.expectedKind && detected.kind !== params.expectedKind) {
    return {
      success: false,
      errorCode: "MEDIA_KIND_MISMATCH",
      errorMessage: "取得したメディア種別（画像/動画）が期待値と一致しません。",
    };
  }

  return {
    success: true,
    buffer,
    kind: detected.kind,
    mimeType: detected.mimeType,
  };
}

/**
 * SSRF-safe ingestion of allowlisted X or Threads CDN media URL
 * into X-Driver's isolated R2 path: `x-driver/{userId}/{xAccountId}/{UUID}.{ext}`.
 */
export async function ingestExternalMediaToStorage(
  params: {
    mediaUrl: string;
    expectedKind: "IMAGE" | "VIDEO";
    userId: string;
    xAccountId: string;
  },
  deps?: {
    fetchImpl?: typeof fetch;
    env?: Record<string, string | undefined>;
    uploadBufferImpl?: typeof uploadValidatedBufferToStorage;
  }
): Promise<{
  success: boolean;
  url?: string;
  kind?: "IMAGE" | "VIDEO";
  mimeType?: string;
  sizeBytes?: number;
  errorCode?: string;
  errorMessage?: string;
}> {
  const fetchImpl = deps?.fetchImpl ?? fetch;
  const uploadImpl = deps?.uploadBufferImpl ?? uploadValidatedBufferToStorage;

  const dl = await fetchValidatedExternalMediaBuffer(
    {
      mediaUrl: params.mediaUrl,
      expectedKind: params.expectedKind,
      validator: validateExternalMediaDownloadUrl,
    },
    { fetchImpl }
  );

  if (!dl.success || !dl.buffer || !dl.mimeType || !dl.kind) {
    return {
      success: false,
      errorCode: dl.errorCode,
      errorMessage: dl.errorMessage,
    };
  }

  const saved = await uploadImpl(
    {
      userId: params.userId,
      xAccountId: params.xAccountId,
      buffer: dl.buffer,
      mimeType: dl.mimeType,
    },
    { env: deps?.env, fetchImpl }
  );

  if (!saved.success || !saved.publicUrl) {
    return {
      success: false,
      errorCode: saved.errorCode || "STORAGE_SAVE_FAILED",
      errorMessage: saved.errorMessage || "R2ストレージへの保存に失敗しました。",
    };
  }

  return {
    success: true,
    url: saved.publicUrl,
    kind: dl.kind,
    mimeType: dl.mimeType,
    sizeBytes: dl.buffer.length,
  };
}

/**
 * Strict X-only wrapper preserved for backward compatibility with Phase 8-43 tests.
 */
export async function ingestOfficialXMediaToStorage(
  params: {
    mediaUrl: string;
    expectedKind: "IMAGE" | "VIDEO";
    userId: string;
    xAccountId: string;
  },
  deps?: {
    fetchImpl?: typeof fetch;
    env?: Record<string, string | undefined>;
    uploadBufferImpl?: typeof uploadValidatedBufferToStorage;
  }
) {
  const check = validateOfficialXMediaDownloadUrl(params.mediaUrl);
  if (!check.valid) {
    return {
      success: false,
      errorCode: check.errorCode,
      errorMessage: check.errorMessage,
    };
  }
  return ingestExternalMediaToStorage(params, deps);
}
