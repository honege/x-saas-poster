import crypto from "crypto";
import { AllowedMediaMimeType, MEDIA_LIMITS } from "./mediaStorage";

export const X_API_V2_BASE = "https://api.x.com/2";
export const X_VIDEO_CHUNK_SIZE_BYTES = 4 * 1024 * 1024; // 4MB chunks (< 5MB X v2 chunk cap)
export const MAX_MEDIA_UPLOAD_RETRIES = 2;
export const MAX_VIDEO_STATUS_POLLS_IN_TICK = 2;
export const MAX_INLINE_STATUS_WAIT_SECS = 8;

export interface XOAuth1Credentials {
  apiKey: string;
  apiSecret: string;
  accessToken: string;
  accessSecret: string;
}

export interface XMediaUploadDependencies {
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  nowImpl?: () => number;
}

export interface XMediaUploadError {
  code: string;
  httpStatus?: number;
  message: string;
  retryable: boolean;
  retryAfterSeconds?: number;
  needsReauth?: boolean;
}

export interface XImageUploadResult {
  success: boolean;
  mediaId?: string;
  expiresAt?: string;
  error?: XMediaUploadError;
}

export type XVideoUploadStatus = "READY" | "PROCESSING_PENDING" | "FAILED";

export interface XVideoUploadResult {
  status: XVideoUploadStatus;
  mediaId?: string;
  checkAfterSecs?: number;
  nextCheckAt?: string;
  expiresAt?: string;
  progressPercent?: number;
  error?: XMediaUploadError;
}

export interface XCreateTweetV2Result {
  outcome: "SUCCESS" | "FAILED" | "INDETERMINATE";
  tweetId?: string;
  error?: XMediaUploadError;
}

/**
 * RFC 3986 percent-encoding required for OAuth 1.0a signature base strings.
 */
function percentEncode(str: string): string {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

/**
 * Builds an RFC 5849 OAuth 1.0a Authorization header (HMAC-SHA1).
 * Properly includes URL query parameters in the signature base string (needed for GET /2/media/upload?command=STATUS&media_id=...).
 * Never logs or exposes secrets.
 */
export function buildOAuth1Header(params: {
  method: string;
  url: string;
  credentials: XOAuth1Credentials;
  timestamp?: number;
  nonce?: string;
}): string {
  const method = params.method.toUpperCase();
  const parsedUrl = new URL(params.url);
  const baseUrl = `${parsedUrl.origin}${parsedUrl.pathname}`;

  const oauthParams: Record<string, string> = {
    oauth_consumer_key: params.credentials.apiKey.trim(),
    oauth_nonce: params.nonce || crypto.randomBytes(16).toString("hex"),
    oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: String(params.timestamp ?? Math.floor(Date.now() / 1000)),
    oauth_token: params.credentials.accessToken.trim(),
    oauth_version: "1.0",
  };

  // Collect OAuth params + query params (multipart/JSON bodies are excluded per RFC 5849)
  const sigPairs: Array<[string, string]> = [];
  for (const [k, v] of Object.entries(oauthParams)) {
    sigPairs.push([percentEncode(k), percentEncode(v)]);
  }
  parsedUrl.searchParams.forEach((v, k) => {
    sigPairs.push([percentEncode(k), percentEncode(v)]);
  });

  sigPairs.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
  const paramString = sigPairs.map(([k, v]) => `${k}=${v}`).join("&");
  const signatureBaseString = `${method}&${percentEncode(baseUrl)}&${percentEncode(paramString)}`;
  const signingKey = `${percentEncode(params.credentials.apiSecret.trim())}&${percentEncode(
    params.credentials.accessSecret.trim()
  )}`;

  const signature = crypto
    .createHmac("sha1", signingKey)
    .update(signatureBaseString)
    .digest("base64");

  const headerParams: Record<string, string> = {
    ...oauthParams,
    oauth_signature: signature,
  };

  const headerValue = Object.keys(headerParams)
    .sort()
    .map((k) => `${percentEncode(k)}="${percentEncode(headerParams[k])}"`)
    .join(", ");

  return `OAuth ${headerValue}`;
}

/**
 * Validates that a tweet ID or media ID is strictly a non-empty numeric string.
 */
export function isValidNumericXId(id: unknown): id is string {
  return typeof id === "string" && /^\d+$/.test(id.trim());
}

/**
 * Parses Retry-After or x-rate-limit-reset headers from X API 429 responses.
 */
export function parseRateLimitWaitSeconds(headers: Headers | null | undefined, nowMs: number): number {
  if (!headers) return 60;
  const retryAfter = headers.get("retry-after");
  if (retryAfter && /^\d+$/.test(retryAfter.trim())) {
    return Math.max(5, Math.min(900, parseInt(retryAfter.trim(), 10)));
  }
  const resetEpoch = headers.get("x-rate-limit-reset");
  if (resetEpoch && /^\d+$/.test(resetEpoch.trim())) {
    const waitSecs = Math.ceil(parseInt(resetEpoch.trim(), 10) - nowMs / 1000);
    if (waitSecs > 0) {
      return Math.max(5, Math.min(900, waitSecs));
    }
  }
  return 60;
}

function classifyXHttpError(
  status: number,
  bodyText: string,
  headers: Headers | null | undefined,
  nowMs: number,
  contextLabel: string
): XMediaUploadError {
  const safeSnippet = bodyText.slice(0, 300).replace(/(oauth_signature|Bearer\s+\S+)/gi, "[REDACTED]");
  if (status === 401) {
    return {
      code: "INVALID_CREDENTIALS",
      httpStatus: 401,
      message: `${contextLabel}: X認証エラー (HTTP 401)。対象アカウントの再認証・キー確認が必要です。`,
      retryable: false,
      needsReauth: true,
    };
  }
  if (status === 403) {
    const scopeHint =
      /media\.write|scope|permission|not permitted/i.test(safeSnippet)
        ? "（media.write / 書き込み権限が不足しています。対象アカウントの再認証が必要です）"
        : "";
    return {
      code: "WRITE_PERMISSION_DENIED",
      httpStatus: 403,
      message: `${contextLabel}: X APIアクセス拒否 (HTTP 403)${scopeHint}`,
      retryable: false,
      needsReauth: true,
    };
  }
  if (status === 402) {
    return {
      code: "PAYMENT_REQUIRED",
      httpStatus: 402,
      message: `${contextLabel}: X APIクレジット不足 (HTTP 402)。`,
      retryable: false,
    };
  }
  if (status === 429) {
    const waitSecs = parseRateLimitWaitSeconds(headers, nowMs);
    return {
      code: "RATE_LIMIT_EXCEEDED",
      httpStatus: 429,
      message: `${contextLabel}: X APIレート制限到達 (HTTP 429)。${waitSecs}秒後に再試行可能です。`,
      retryable: true,
      retryAfterSeconds: waitSecs,
    };
  }
  if (status >= 500) {
    return {
      code: "X_SERVER_ERROR",
      httpStatus: status,
      message: `${contextLabel}: Xサーバー一時エラー (HTTP ${status})`,
      retryable: true,
    };
  }
  return {
    code: "MEDIA_UPLOAD_BAD_REQUEST",
    httpStatus: status,
    message: `${contextLabel}: HTTP ${status} ${safeSnippet}`.trim(),
    retryable: false,
  };
}

function extractMediaId(json: any): string | null {
  const candidate = json?.data?.id ?? json?.media_id_string ?? (json?.media_id ? String(json.media_id) : null);
  return isValidNumericXId(candidate) ? candidate.trim() : null;
}

function computeExpiresAtIso(expiresAfterSecs: unknown, nowMs: number): string {
  const secs =
    typeof expiresAfterSecs === "number" && expiresAfterSecs > 0
      ? expiresAfterSecs
      : 86400; // X default media_id lifetime = 24h
  return new Date(nowMs + secs * 1000).toISOString();
}

/**
 * Uploads a single image (JPEG/PNG/WebP, <= 5MB) using X API v2:
 * POST https://api.x.com/2/media/upload (media_category: tweet_image)
 */
export async function uploadImageToXV2(
  params: {
    credentials: XOAuth1Credentials;
    buffer: Buffer;
    mimeType: Extract<AllowedMediaMimeType, "image/jpeg" | "image/png" | "image/webp">;
    filename?: string;
  },
  deps?: XMediaUploadDependencies
): Promise<XImageUploadResult> {
  const fetchImpl = deps?.fetchImpl ?? fetch;
  const sleepImpl = deps?.sleepImpl ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const nowImpl = deps?.nowImpl ?? Date.now;

  if (params.buffer.length === 0 || params.buffer.length > MEDIA_LIMITS.IMAGE_MAX_BYTES) {
    return {
      success: false,
      error: {
        code: "IMAGE_SIZE_EXCEEDED",
        message: "画像サイズがX API上限（5MB）を超えているか空です。",
        retryable: false,
      },
    };
  }

  const endpoint = `${X_API_V2_BASE}/media/upload`;

  for (let attempt = 0; attempt <= MAX_MEDIA_UPLOAD_RETRIES; attempt++) {
    try {
      const form = new FormData();
      const blob = new Blob([new Uint8Array(params.buffer)], { type: params.mimeType });
      const ext = params.mimeType === "image/png" ? "png" : params.mimeType === "image/webp" ? "webp" : "jpg";
      form.append("media", blob, params.filename || `image.${ext}`);
      form.append("media_category", "tweet_image");
      form.append("media_type", params.mimeType);

      const authHeader = buildOAuth1Header({
        method: "POST",
        url: endpoint,
        credentials: params.credentials,
      });

      const res = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          Authorization: authHeader,
        },
        body: form,
      });

      const text = await res.text();
      if (!res.ok) {
        const err = classifyXHttpError(res.status, text, res.headers, nowImpl(), "画像アップロード");
        if (err.retryable && err.httpStatus !== 429 && attempt < MAX_MEDIA_UPLOAD_RETRIES) {
          await sleepImpl(500 * (attempt + 1));
          continue;
        }
        return { success: false, error: err };
      }

      const json = JSON.parse(text);
      const mediaId = extractMediaId(json);
      if (!mediaId) {
        return {
          success: false,
          error: {
            code: "INVALID_MEDIA_ID_RESPONSE",
            message: "X API v2 画像アップロードレスポンスから有効なメディアIDを取得できませんでした。",
            retryable: false,
          },
        };
      }

      const expiresAfterSecs = json?.data?.expires_after_secs ?? json?.expires_after_secs;
      return {
        success: true,
        mediaId,
        expiresAt: computeExpiresAtIso(expiresAfterSecs, nowImpl()),
      };
    } catch (err: any) {
      const isLast = attempt >= MAX_MEDIA_UPLOAD_RETRIES;
      if (!isLast) {
        await sleepImpl(500 * (attempt + 1));
        continue;
      }
      return {
        success: false,
        error: {
          code: "MEDIA_UPLOAD_NETWORK_ERROR",
          message: `画像アップロード通信エラー: ${err?.message || "Network error"}`,
          retryable: true,
        },
      };
    }
  }

  return {
    success: false,
    error: {
      code: "MEDIA_UPLOAD_RETRY_EXHAUSTED",
      message: "画像アップロードの再試行上限に達しました。",
      retryable: false,
    },
  };
}

/**
 * Checks X API v2 video processing status:
 * GET https://api.x.com/2/media/upload?command=STATUS&media_id={id}
 */
export async function checkVideoProcessingStatusV2(
  params: {
    credentials: XOAuth1Credentials;
    mediaId: string;
    expiresAt?: string;
  },
  deps?: XMediaUploadDependencies
): Promise<XVideoUploadResult> {
  const fetchImpl = deps?.fetchImpl ?? fetch;
  const nowImpl = deps?.nowImpl ?? Date.now;

  const url = `${X_API_V2_BASE}/media/upload?command=STATUS&media_id=${encodeURIComponent(
    params.mediaId
  )}`;
  const authHeader = buildOAuth1Header({
    method: "GET",
    url,
    credentials: params.credentials,
  });

  try {
    const res = await fetchImpl(url, {
      method: "GET",
      headers: { Authorization: authHeader },
    });
    const text = await res.text();
    if (!res.ok) {
      return {
        status: "FAILED",
        mediaId: params.mediaId,
        error: classifyXHttpError(res.status, text, res.headers, nowImpl(), "動画処理状態確認"),
      };
    }

    const json = JSON.parse(text);
    const processingInfo = json?.data?.processing_info ?? json?.processing_info;
    const expiresAfterSecs = json?.data?.expires_after_secs ?? json?.expires_after_secs;
    const expiresAt = expiresAfterSecs
      ? computeExpiresAtIso(expiresAfterSecs, nowImpl())
      : params.expiresAt;

    if (!processingInfo || processingInfo.state === "succeeded") {
      return {
        status: "READY",
        mediaId: params.mediaId,
        expiresAt,
        progressPercent: 100,
      };
    }

    if (processingInfo.state === "failed") {
      const errDetail = processingInfo?.error?.message || processingInfo?.error?.name || "Video transcode failed";
      return {
        status: "FAILED",
        mediaId: params.mediaId,
        error: {
          code: "VIDEO_PROCESSING_FAILED",
          message: `X側の動画処理に失敗しました: ${errDetail}`,
          retryable: false,
        },
      };
    }

    // pending or in_progress
    const checkAfterSecs = Math.max(
      1,
      Math.min(120, Number(processingInfo.check_after_secs || 10))
    );
    return {
      status: "PROCESSING_PENDING",
      mediaId: params.mediaId,
      checkAfterSecs,
      nextCheckAt: new Date(nowImpl() + checkAfterSecs * 1000).toISOString(),
      expiresAt,
      progressPercent:
        typeof processingInfo.progress_percent === "number"
          ? processingInfo.progress_percent
          : undefined,
    };
  } catch (err: any) {
    return {
      status: "FAILED",
      mediaId: params.mediaId,
      error: {
        code: "VIDEO_STATUS_NETWORK_ERROR",
        message: `動画処理状態確認の通信エラー: ${err?.message || "Network error"}`,
        retryable: true,
      },
    };
  }
}

/**
 * Uploads a single MP4 video using X API v2 chunked endpoints:
 * 1. POST /2/media/upload/initialize (JSON, NO legacy command=INIT)
 * 2. POST /2/media/upload/{id}/append (4MB chunks, ordered segment_index)
 * 3. POST /2/media/upload/{id}/finalize
 * 4. GET /2/media/upload?command=STATUS&media_id={id} (returns PROCESSING_PENDING if long wait)
 */
export async function uploadVideoChunkedToXV2(
  params: {
    credentials: XOAuth1Credentials;
    buffer: Buffer;
    mimeType?: "video/mp4";
    chunkSizeBytes?: number;
    maxRemainingBudgetMs?: number;
  },
  deps?: XMediaUploadDependencies
): Promise<XVideoUploadResult> {
  const fetchImpl = deps?.fetchImpl ?? fetch;
  const sleepImpl = deps?.sleepImpl ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const nowImpl = deps?.nowImpl ?? Date.now;
  const startTime = nowImpl();

  const mimeType = params.mimeType || "video/mp4";
  const totalBytes = params.buffer.length;
  if (totalBytes <= 0 || totalBytes > MEDIA_LIMITS.VIDEO_MAX_BYTES) {
    return {
      status: "FAILED",
      error: {
        code: "VIDEO_SIZE_EXCEEDED",
        message: "動画サイズが上限（100MB）を超えているか空です。",
        retryable: false,
      },
    };
  }

  // Step 1: POST /2/media/upload/initialize (v2 JSON format — NEVER sends legacy command=INIT)
  const initUrl = `${X_API_V2_BASE}/media/upload/initialize`;
  let mediaId: string | null = null;
  let expiresAt: string | undefined;

  for (let attempt = 0; attempt <= MAX_MEDIA_UPLOAD_RETRIES; attempt++) {
    try {
      const res = await fetchImpl(initUrl, {
        method: "POST",
        headers: {
          Authorization: buildOAuth1Header({
            method: "POST",
            url: initUrl,
            credentials: params.credentials,
          }),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          media_type: mimeType,
          total_bytes: totalBytes,
          media_category: "tweet_video",
        }),
      });
      const text = await res.text();
      if (!res.ok) {
        const err = classifyXHttpError(res.status, text, res.headers, nowImpl(), "動画アップロード初期化");
        if (err.retryable && err.httpStatus !== 429 && attempt < MAX_MEDIA_UPLOAD_RETRIES) {
          await sleepImpl(500 * (attempt + 1));
          continue;
        }
        return { status: "FAILED", error: err };
      }

      const json = JSON.parse(text);
      mediaId = extractMediaId(json);
      if (!mediaId) {
        return {
          status: "FAILED",
          error: {
            code: "VIDEO_INIT_INVALID_MEDIA_ID",
            message: "動画初期化レスポンスから有効なメディアIDを取得できませんでした。",
            retryable: false,
          },
        };
      }
      expiresAt = computeExpiresAtIso(
        json?.data?.expires_after_secs ?? json?.expires_after_secs,
        nowImpl()
      );
      break;
    } catch (err: any) {
      if (attempt >= MAX_MEDIA_UPLOAD_RETRIES) {
        return {
          status: "FAILED",
          error: {
            code: "VIDEO_INIT_NETWORK_ERROR",
            message: `動画初期化の通信エラー: ${err?.message || "Network error"}`,
            retryable: true,
          },
        };
      }
      await sleepImpl(500 * (attempt + 1));
    }
  }

  if (!mediaId) {
    return {
      status: "FAILED",
      error: {
        code: "VIDEO_INIT_FAILED",
        message: "動画アップロード初期化に失敗しました。",
        retryable: true,
      },
    };
  }

  // Step 2: POST /2/media/upload/{id}/append (ordered chunks, verifying every segment_index)
  const chunkSize = Math.min(
    params.chunkSizeBytes || X_VIDEO_CHUNK_SIZE_BYTES,
    5 * 1024 * 1024
  );
  const totalChunks = Math.ceil(totalBytes / chunkSize);
  const appendUrl = `${X_API_V2_BASE}/media/upload/${encodeURIComponent(mediaId)}/append`;

  for (let segmentIndex = 0; segmentIndex < totalChunks; segmentIndex++) {
    const start = segmentIndex * chunkSize;
    const end = Math.min(start + chunkSize, totalBytes);
    const chunkBuf = params.buffer.subarray(start, end);

    let chunkUploaded = false;
    for (let attempt = 0; attempt <= MAX_MEDIA_UPLOAD_RETRIES; attempt++) {
      try {
        const form = new FormData();
        form.append("segment_index", String(segmentIndex));
        form.append("media", new Blob([new Uint8Array(chunkBuf)], { type: mimeType }), `chunk_${segmentIndex}.mp4`);

        const res = await fetchImpl(appendUrl, {
          method: "POST",
          headers: {
            Authorization: buildOAuth1Header({
              method: "POST",
              url: appendUrl,
              credentials: params.credentials,
            }),
          },
          body: form,
        });

        if (res.ok) {
          chunkUploaded = true;
          break;
        }

        const text = await res.text();
        const err = classifyXHttpError(
          res.status,
          text,
          res.headers,
          nowImpl(),
          `動画チャンク送信(${segmentIndex + 1}/${totalChunks})`
        );
        if (err.retryable && err.httpStatus !== 429 && attempt < MAX_MEDIA_UPLOAD_RETRIES) {
          await sleepImpl(500 * (attempt + 1));
          continue;
        }
        return { status: "FAILED", mediaId, error: err };
      } catch (err: any) {
        if (attempt >= MAX_MEDIA_UPLOAD_RETRIES) {
          return {
            status: "FAILED",
            mediaId,
            error: {
              code: "VIDEO_APPEND_NETWORK_ERROR",
              message: `動画チャンク送信(${segmentIndex + 1}/${totalChunks})の通信エラー: ${err?.message || "Network error"}`,
              retryable: true,
            },
          };
        }
        await sleepImpl(500 * (attempt + 1));
      }
    }

    if (!chunkUploaded) {
      return {
        status: "FAILED",
        mediaId,
        error: {
          code: "VIDEO_CHUNK_MISSING",
          message: `動画チャンク(${segmentIndex})の送信を完了できませんでした。`,
          retryable: true,
        },
      };
    }
  }

  // Step 3: POST /2/media/upload/{id}/finalize
  const finalizeUrl = `${X_API_V2_BASE}/media/upload/${encodeURIComponent(mediaId)}/finalize`;
  let finalizeJson: any = null;

  for (let attempt = 0; attempt <= MAX_MEDIA_UPLOAD_RETRIES; attempt++) {
    try {
      const res = await fetchImpl(finalizeUrl, {
        method: "POST",
        headers: {
          Authorization: buildOAuth1Header({
            method: "POST",
            url: finalizeUrl,
            credentials: params.credentials,
          }),
        },
      });
      const text = await res.text();
      if (!res.ok) {
        const err = classifyXHttpError(res.status, text, res.headers, nowImpl(), "動画アップロード完了通知");
        if (err.retryable && err.httpStatus !== 429 && attempt < MAX_MEDIA_UPLOAD_RETRIES) {
          await sleepImpl(500 * (attempt + 1));
          continue;
        }
        return { status: "FAILED", mediaId, error: err };
      }
      finalizeJson = text ? JSON.parse(text) : {};
      break;
    } catch (err: any) {
      if (attempt >= MAX_MEDIA_UPLOAD_RETRIES) {
        return {
          status: "FAILED",
          mediaId,
          error: {
            code: "VIDEO_FINALIZE_NETWORK_ERROR",
            message: `動画完了通知の通信エラー: ${err?.message || "Network error"}`,
            retryable: true,
          },
        };
      }
      await sleepImpl(500 * (attempt + 1));
    }
  }

  const processingInfo = finalizeJson?.data?.processing_info ?? finalizeJson?.processing_info;
  const finalExpires = finalizeJson?.data?.expires_after_secs ?? finalizeJson?.expires_after_secs;
  if (finalExpires) {
    expiresAt = computeExpiresAtIso(finalExpires, nowImpl());
  }

  // No processing_info or already succeeded -> READY immediately
  if (!processingInfo || processingInfo.state === "succeeded") {
    return { status: "READY", mediaId, expiresAt, progressPercent: 100 };
  }

  if (processingInfo.state === "failed") {
    const errDetail = processingInfo?.error?.message || processingInfo?.error?.name || "Video transcode failed";
    return {
      status: "FAILED",
      mediaId,
      error: {
        code: "VIDEO_PROCESSING_FAILED",
        message: `X側の動画処理に失敗しました: ${errDetail}`,
        retryable: false,
      },
    };
  }

  // Step 4: Bounded short status poll if quick, otherwise yield PROCESSING_PENDING for next Worker tick
  let checkAfterSecs = Math.max(1, Math.min(120, Number(processingInfo.check_after_secs || 10)));
  const budgetMs = params.maxRemainingBudgetMs ?? 15000;

  for (let poll = 0; poll < MAX_VIDEO_STATUS_POLLS_IN_TICK; poll++) {
    const elapsed = nowImpl() - startTime;
    const waitMs = checkAfterSecs * 1000;
    if (checkAfterSecs > MAX_INLINE_STATUS_WAIT_SECS || elapsed + waitMs + 3000 > budgetMs) {
      return {
        status: "PROCESSING_PENDING",
        mediaId,
        checkAfterSecs,
        nextCheckAt: new Date(nowImpl() + checkAfterSecs * 1000).toISOString(),
        expiresAt,
      };
    }

    await sleepImpl(waitMs);
    const statusRes = await checkVideoProcessingStatusV2(
      { credentials: params.credentials, mediaId, expiresAt },
      deps
    );
    if (statusRes.status === "READY" || statusRes.status === "FAILED") {
      return statusRes;
    }
    checkAfterSecs = statusRes.checkAfterSecs || 10;
  }

  return {
    status: "PROCESSING_PENDING",
    mediaId,
    checkAfterSecs,
    nextCheckAt: new Date(nowImpl() + checkAfterSecs * 1000).toISOString(),
    expiresAt,
  };
}

/**
 * Creates a Tweet using X API v2 POST https://api.x.com/2/tweets with optional media_ids.
 * - Returns SUCCESS ONLY when response data.id is a valid numeric string (/^\d+$/)
 * - Returns INDETERMINATE on network timeout / socket reset so callers NEVER blind-resend
 */
export async function createTweetV2(
  params: {
    credentials: XOAuth1Credentials;
    text: string;
    mediaIds?: string[];
    replyToTweetId?: string;
    quoteTweetId?: string;
  },
  deps?: XMediaUploadDependencies
): Promise<XCreateTweetV2Result> {
  const fetchImpl = deps?.fetchImpl ?? fetch;
  const nowImpl = deps?.nowImpl ?? Date.now;
  const endpoint = `${X_API_V2_BASE}/tweets`;

  const bodyObj: Record<string, any> = {
    text: params.text.trim(),
  };
  if (params.mediaIds && params.mediaIds.length > 0) {
    bodyObj.media = { media_ids: params.mediaIds };
  }
  if (params.replyToTweetId?.trim()) {
    bodyObj.reply = { in_reply_to_tweet_id: params.replyToTweetId.trim() };
  }
  if (params.quoteTweetId?.trim()) {
    bodyObj.quote_tweet_id = params.quoteTweetId.trim();
  }

  try {
    const res = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        Authorization: buildOAuth1Header({
          method: "POST",
          url: endpoint,
          credentials: params.credentials,
        }),
        "Content-Type": "application/json",
      },
      body: JSON.stringify(bodyObj),
    });

    const text = await res.text();
    if (!res.ok) {
      return {
        outcome: "FAILED",
        error: classifyXHttpError(res.status, text, res.headers, nowImpl(), "投稿作成"),
      };
    }

    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      return {
        outcome: "INDETERMINATE",
        error: {
          code: "RECONCILIATION_REQUIRED",
          message: "投稿作成レスポンスの解析に失敗しました（結果不明のため自動再送を停止）。",
          retryable: false,
        },
      };
    }

    const tweetId = json?.data?.id;
    if (isValidNumericXId(tweetId)) {
      return { outcome: "SUCCESS", tweetId: tweetId.trim() };
    }

    return {
      outcome: "FAILED",
      error: {
        code: "INVALID_TWEET_ID_RETURNED",
        message: "X API投稿レスポンスから有効な数値Post IDを取得できませんでした。",
        retryable: false,
      },
    };
  } catch (err: any) {
    const msg = String(err?.message || err || "Network error");
    return {
      outcome: "INDETERMINATE",
      error: {
        code: "NETWORK_TIMEOUT",
        message: `投稿送信後の通信結果不明 (${msg})`,
        retryable: false,
      },
    };
  }
}
