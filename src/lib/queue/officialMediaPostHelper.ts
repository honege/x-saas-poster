import {
  AllowedMediaMimeType,
  detectMediaFromMagicBytes,
  MEDIA_LIMITS,
  validateStorageUrlForWorkerFetch,
} from "../mediaStorage";
import {
  checkVideoProcessingStatusV2,
  createTweetV2,
  uploadImageToXV2,
  uploadVideoChunkedToXV2,
  XOAuth1Credentials,
  XMediaUploadDependencies,
} from "../xMediaUploadV2";
import { MediaUploadProgressState } from "./types";

export const MAX_VIDEO_STATUS_WAIT_CHECKS = 15;
export const MAX_VIDEO_REUPLOAD_ATTEMPTS = 2;

export interface OfficialMediaPostParams {
  xAccountId: string;
  userId?: string | null;
  sourceStockId?: string | null;
  credentials: XOAuth1Credentials;
  text: string;
  mediaUrls: string[];
  quoteTweetId?: string;
  replyToTweetId?: string;
  existingState?: MediaUploadProgressState;
  remainingWorkerBudgetMs?: number;
  env?: Record<string, string | undefined>;
  mediaFetchImpl?: typeof fetch;
  xV2Deps?: XMediaUploadDependencies;
}

export type OfficialMediaPostOutcome =
  | {
      status: "SUCCESS";
      tweetId: string;
      mediaIds: string[];
    }
  | {
      status: "PENDING_VIDEO_PROCESSING";
      mediaUploadState: MediaUploadProgressState;
      nextRetryAt: Date;
      message: string;
    }
  | {
      status: "INDETERMINATE";
      errorCode: string;
      errorMessage: string;
      mediaUploadState: MediaUploadProgressState;
    }
  | {
      status: "FAILED";
      errorCode: string;
      errorMessage: string;
      retryable: boolean;
      retryAfterSeconds?: number;
    };

async function fetchValidatedCanonicalMedia(params: {
  url: string;
  xAccountId: string;
  userId?: string | null;
  env?: Record<string, string | undefined>;
  mediaFetchImpl?: typeof fetch;
}): Promise<{
  ok: boolean;
  buffer?: Buffer;
  kind?: "IMAGE" | "VIDEO";
  mimeType?: AllowedMediaMimeType;
  errorCode?: string;
  errorMessage?: string;
  retryable?: boolean;
}> {
  const fetchImpl = params.mediaFetchImpl ?? fetch;

  // 1. Strict SSRF & cross-account ownership guard
  const ref = validateStorageUrlForWorkerFetch(
    params.url,
    params.xAccountId,
    params.userId,
    params.env
  );
  if (!ref.valid || !ref.kind || !ref.mimeType) {
    return {
      ok: false,
      errorCode: ref.errorCode || "UNTRUSTED_MEDIA_URL",
      errorMessage: ref.errorMessage || "許可されていないメディアURLのため取得を遮断しました。",
      retryable: false,
    };
  }

  // 2. Fetch media from canonical storage
  let res: Response;
  try {
    res = await fetchImpl(ref.url, { method: "GET" });
  } catch (err: any) {
    return {
      ok: false,
      errorCode: "MEDIA_FETCH_NETWORK_ERROR",
      errorMessage: `メディアファイルの取得通信に失敗しました: ${err?.message || "Network error"}`,
      retryable: true,
    };
  }

  if (!res.ok) {
    return {
      ok: false,
      errorCode: res.status === 404 || res.status === 410 ? "MEDIA_NOT_FOUND" : "MEDIA_FETCH_FAILED",
      errorMessage: `ストレージからのメディア取得に失敗しました (HTTP ${res.status})。`,
      retryable: res.status >= 500 || res.status === 429,
    };
  }

  const maxAllowed =
    ref.kind === "VIDEO" ? MEDIA_LIMITS.VIDEO_MAX_BYTES : MEDIA_LIMITS.IMAGE_MAX_BYTES;
  const contentLengthHeader = Number(res.headers.get("content-length") || 0);
  if (contentLengthHeader > maxAllowed) {
    return {
      ok: false,
      errorCode: ref.kind === "VIDEO" ? "VIDEO_SIZE_EXCEEDED" : "IMAGE_SIZE_EXCEEDED",
      errorMessage:
        ref.kind === "VIDEO"
          ? "取得対象の動画が100MB上限を超えています。"
          : "取得対象の画像が5MB上限を超えています。",
      retryable: false,
    };
  }

  const arrayBuffer = await res.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);

  if (buffer.length === 0 || buffer.length > maxAllowed) {
    return {
      ok: false,
      errorCode: ref.kind === "VIDEO" ? "VIDEO_SIZE_EXCEEDED" : "IMAGE_SIZE_EXCEEDED",
      errorMessage: "取得したメディアファイルのサイズが不正または上限超過です。",
      retryable: false,
    };
  }

  const detected = detectMediaFromMagicBytes(buffer);
  if (!detected.valid || !detected.mimeType || !detected.kind) {
    return {
      ok: false,
      errorCode: detected.errorCode || "INVALID_MEDIA_BINARY",
      errorMessage: detected.errorMessage || "取得したメディアファイルの実体形式が不正です。",
      retryable: false,
    };
  }

  if (detected.kind !== ref.kind) {
    return {
      ok: false,
      errorCode: "MEDIA_TYPE_MISMATCH",
      errorMessage: "メディア種別（画像/動画）とファイル実体が一致しません。",
      retryable: false,
    };
  }

  return {
    ok: true,
    buffer,
    kind: detected.kind,
    mimeType: detected.mimeType,
  };
}

/**
 * Executes the full X API v2 Official media upload + tweet creation pipeline:
 * - Images (1-4): POST /2/media/upload (tweet_image), fails closed if ANY image fails
 * - Video (1): POST /2/media/upload/initialize -> /{id}/append -> /{id}/finalize -> GET /2/media/upload?command=STATUS
 *   Supports resuming pending video transcoding across Worker ticks without re-uploading or re-picking stock.
 * - Tweet creation: POST /2/tweets with media: { media_ids }, strict numeric tweetId check, no blind resend on INDETERMINATE.
 */
export async function executeOfficialMediaPostV2(
  params: OfficialMediaPostParams
): Promise<OfficialMediaPostOutcome> {
  const nowMs = params.xV2Deps?.nowImpl ? params.xV2Deps.nowImpl() : Date.now();
  const urls = params.mediaUrls.map((u) => u.trim()).filter(Boolean);

  if (urls.length === 0) {
    return {
      status: "FAILED",
      errorCode: "NO_MEDIA_URLS",
      errorMessage: "添付メディアURLが指定されていません。",
      retryable: false,
    };
  }

  // Validate all URLs upfront (ownership, allowed storage, count, no mixing)
  const parsedRefs = urls.map((u) =>
    validateStorageUrlForWorkerFetch(u, params.xAccountId, params.userId, params.env)
  );
  const firstInvalid = parsedRefs.find((r) => !r.valid);
  if (firstInvalid) {
    return {
      status: "FAILED",
      errorCode: firstInvalid.errorCode || "UNTRUSTED_MEDIA_URL",
      errorMessage: firstInvalid.errorMessage || "不正または他アカウントのメディアURLが含まれています。",
      retryable: false,
    };
  }

  const hasImage = parsedRefs.some((r) => r.kind === "IMAGE");
  const hasVideo = parsedRefs.some((r) => r.kind === "VIDEO");
  if (hasImage && hasVideo) {
    return {
      status: "FAILED",
      errorCode: "MEDIA_MIX_NOT_ALLOWED",
      errorMessage: "画像と動画を混在して投稿することはできません。",
      retryable: false,
    };
  }
  if (hasImage && parsedRefs.length > MEDIA_LIMITS.IMAGE_MAX_COUNT) {
    return {
      status: "FAILED",
      errorCode: "IMAGE_COUNT_EXCEEDED",
      errorMessage: `画像は最大${MEDIA_LIMITS.IMAGE_MAX_COUNT}枚までです。`,
      retryable: false,
    };
  }
  if (hasVideo && parsedRefs.length > MEDIA_LIMITS.VIDEO_MAX_COUNT) {
    return {
      status: "FAILED",
      errorCode: "VIDEO_COUNT_EXCEEDED",
      errorMessage: `動画は最大${MEDIA_LIMITS.VIDEO_MAX_COUNT}本までです。`,
      retryable: false,
    };
  }

  // Guard: If previous tweet POST was submitted with unknown outcome, NEVER re-post!
  if (params.existingState?.stage === "POST_SUBMITTED_UNKNOWN") {
    return {
      status: "INDETERMINATE",
      errorCode: "RECONCILIATION_REQUIRED",
      errorMessage: "前回の投稿送信結果が不明のため二重送信を防止しました。",
      mediaUploadState: params.existingState,
    };
  }

  let readyMediaIds: string[] = [];

  // ========================================================
  // CASE A: VIDEO (1 MP4 file, chunked v2 upload + resumable STATUS polling)
  // ========================================================
  if (hasVideo) {
    const existing = params.existingState;
    const isResumingVideo =
      existing &&
      existing.mediaType === "VIDEO" &&
      existing.stage === "UPLOADED_PENDING_PROCESSING" &&
      Boolean(existing.mediaId);

    let mediaIdToResume: string | null = null;
    let uploadAttemptCount = existing?.uploadAttemptCount ?? 0;

    if (isResumingVideo && existing?.mediaId) {
      const expiresMs = existing.mediaExpiresAt ? Date.parse(existing.mediaExpiresAt) : NaN;
      const isExpired = Number.isFinite(expiresMs) && expiresMs <= nowMs + 30_000;
      if (!isExpired) {
        mediaIdToResume = existing.mediaId;
      } else if (uploadAttemptCount >= MAX_VIDEO_REUPLOAD_ATTEMPTS) {
        return {
          status: "FAILED",
          errorCode: "VIDEO_MEDIA_EXPIRED",
          errorMessage: "動画メディアIDの有効期限が切れ、再アップロード上限に達しました。",
          retryable: false,
        };
      }
    }

    if (mediaIdToResume) {
      // Resume status check WITHOUT re-uploading or re-picking stock
      const statusChecks = (existing?.statusCheckCount ?? 0) + 1;
      const statusRes = await checkVideoProcessingStatusV2(
        {
          credentials: params.credentials,
          mediaId: mediaIdToResume,
          expiresAt: existing?.mediaExpiresAt,
        },
        params.xV2Deps
      );

      if (statusRes.status === "READY" && statusRes.mediaId) {
        readyMediaIds = [statusRes.mediaId];
      } else if (statusRes.status === "PROCESSING_PENDING" && statusRes.mediaId) {
        if (statusChecks >= MAX_VIDEO_STATUS_WAIT_CHECKS) {
          return {
            status: "FAILED",
            errorCode: "VIDEO_PROCESSING_TIMEOUT",
            errorMessage: "X側の動画処理待機が上限回数に達したため投稿を中止しました（ストックは保持）。",
            retryable: false,
          };
        }
        const nextCheckAtIso =
          statusRes.nextCheckAt || new Date(nowMs + (statusRes.checkAfterSecs || 15) * 1000).toISOString();
        return {
          status: "PENDING_VIDEO_PROCESSING",
          nextRetryAt: new Date(nextCheckAtIso),
          message: `X側の動画処理待ち（${statusChecks}/${MAX_VIDEO_STATUS_WAIT_CHECKS}回目、次回確認: ${nextCheckAtIso}）`,
          mediaUploadState: {
            xAccountId: params.xAccountId,
            sourceStockId: params.sourceStockId || undefined,
            mediaType: "VIDEO",
            mediaUrls: urls,
            mediaId: statusRes.mediaId,
            stage: "UPLOADED_PENDING_PROCESSING",
            nextCheckAt: nextCheckAtIso,
            mediaExpiresAt: statusRes.expiresAt || existing?.mediaExpiresAt,
            statusCheckCount: statusChecks,
            uploadAttemptCount,
            updatedAt: new Date(nowMs).toISOString(),
          },
        };
      } else {
        return {
          status: "FAILED",
          errorCode: statusRes.error?.code || "VIDEO_PROCESSING_FAILED",
          errorMessage: statusRes.error?.message || "動画処理の確認に失敗しました。",
          retryable: Boolean(statusRes.error?.retryable),
          retryAfterSeconds: statusRes.error?.retryAfterSeconds,
        };
      }
    } else {
      // Fresh chunked upload (or bounded re-upload after expiry)
      uploadAttemptCount++;
      const fetched = await fetchValidatedCanonicalMedia({
        url: urls[0],
        xAccountId: params.xAccountId,
        userId: params.userId,
        env: params.env,
        mediaFetchImpl: params.mediaFetchImpl,
      });

      if (!fetched.ok || !fetched.buffer) {
        return {
          status: "FAILED",
          errorCode: fetched.errorCode || "MEDIA_FETCH_FAILED",
          errorMessage: fetched.errorMessage || "動画ファイルの取得に失敗しました。",
          retryable: Boolean(fetched.retryable),
        };
      }

      const uploadRes = await uploadVideoChunkedToXV2(
        {
          credentials: params.credentials,
          buffer: fetched.buffer,
          mimeType: "video/mp4",
          maxRemainingBudgetMs: Math.min(params.remainingWorkerBudgetMs ?? 20000, 20000),
        },
        params.xV2Deps
      );

      if (uploadRes.status === "READY" && uploadRes.mediaId) {
        readyMediaIds = [uploadRes.mediaId];
      } else if (uploadRes.status === "PROCESSING_PENDING" && uploadRes.mediaId) {
        const nextCheckAtIso =
          uploadRes.nextCheckAt || new Date(nowMs + (uploadRes.checkAfterSecs || 15) * 1000).toISOString();
        return {
          status: "PENDING_VIDEO_PROCESSING",
          nextRetryAt: new Date(nextCheckAtIso),
          message: `動画アップロード完了・X側の処理待ち（次回確認: ${nextCheckAtIso}）`,
          mediaUploadState: {
            xAccountId: params.xAccountId,
            sourceStockId: params.sourceStockId || undefined,
            mediaType: "VIDEO",
            mediaUrls: urls,
            mediaId: uploadRes.mediaId,
            stage: "UPLOADED_PENDING_PROCESSING",
            nextCheckAt: nextCheckAtIso,
            mediaExpiresAt: uploadRes.expiresAt,
            statusCheckCount: 1,
            uploadAttemptCount,
            updatedAt: new Date(nowMs).toISOString(),
          },
        };
      } else {
        return {
          status: "FAILED",
          errorCode: uploadRes.error?.code || "VIDEO_UPLOAD_FAILED",
          errorMessage: uploadRes.error?.message || "動画のXアップロードに失敗しました。",
          retryable: Boolean(uploadRes.error?.retryable),
          retryAfterSeconds: uploadRes.error?.retryAfterSeconds,
        };
      }
    }
  } else {
    // ========================================================
    // CASE B: IMAGES (1-4 files, fail-closed if ANY image fails!)
    // ========================================================
    const uploadedIds: string[] = [];
    for (let i = 0; i < urls.length; i++) {
      const fetched = await fetchValidatedCanonicalMedia({
        url: urls[i],
        xAccountId: params.xAccountId,
        userId: params.userId,
        env: params.env,
        mediaFetchImpl: params.mediaFetchImpl,
      });

      if (!fetched.ok || !fetched.buffer || !fetched.mimeType || fetched.kind !== "IMAGE") {
        // Fail closed: do NOT post tweet if ANY image fetch fails
        return {
          status: "FAILED",
          errorCode: fetched.errorCode || "IMAGE_FETCH_FAILED",
          errorMessage: `画像(${i + 1}/${urls.length}枚目)の取得に失敗したため投稿を中止しました: ${
            fetched.errorMessage || ""
          }`.trim(),
          retryable: Boolean(fetched.retryable),
        };
      }

      const uploadRes = await uploadImageToXV2(
        {
          credentials: params.credentials,
          buffer: fetched.buffer,
          mimeType: fetched.mimeType as "image/jpeg" | "image/png" | "image/webp",
          filename: `image_${i + 1}.${fetched.mimeType.split("/")[1]}`,
        },
        params.xV2Deps
      );

      if (!uploadRes.success || !uploadRes.mediaId) {
        // Fail closed: do NOT post tweet if ANY image upload fails!
        return {
          status: "FAILED",
          errorCode: uploadRes.error?.code || "IMAGE_UPLOAD_FAILED",
          errorMessage: `画像(${i + 1}/${urls.length}枚目)のXアップロードに失敗したため投稿を中止しました: ${
            uploadRes.error?.message || ""
          }`.trim(),
          retryable: Boolean(uploadRes.error?.retryable),
          retryAfterSeconds: uploadRes.error?.retryAfterSeconds,
        };
      }

      uploadedIds.push(uploadRes.mediaId);
    }

    readyMediaIds = uploadedIds;
  }

  // ========================================================
  // FINAL STEP: POST https://api.x.com/2/tweets with media_ids
  // ========================================================
  const tweetRes = await createTweetV2(
    {
      credentials: params.credentials,
      text: params.text,
      mediaIds: readyMediaIds,
      replyToTweetId: params.replyToTweetId,
      quoteTweetId: params.quoteTweetId,
    },
    params.xV2Deps
  );

  if (tweetRes.outcome === "SUCCESS" && tweetRes.tweetId) {
    return {
      status: "SUCCESS",
      tweetId: tweetRes.tweetId,
      mediaIds: readyMediaIds,
    };
  }

  if (tweetRes.outcome === "INDETERMINATE") {
    return {
      status: "INDETERMINATE",
      errorCode: "RECONCILIATION_REQUIRED",
      errorMessage:
        tweetRes.error?.message ||
        "投稿作成API送信後に通信結果が不明となりました。二重送信防止のため自動再送を停止しました。",
      mediaUploadState: {
        xAccountId: params.xAccountId,
        sourceStockId: params.sourceStockId || undefined,
        mediaType: hasVideo ? "VIDEO" : "IMAGE",
        mediaUrls: urls,
        mediaIds: readyMediaIds,
        mediaId: hasVideo ? readyMediaIds[0] : undefined,
        stage: "POST_SUBMITTED_UNKNOWN",
        updatedAt: new Date(nowMs).toISOString(),
      },
    };
  }

  return {
    status: "FAILED",
    errorCode: tweetRes.error?.code || "TWEET_CREATE_FAILED",
    errorMessage: tweetRes.error?.message || "メディア付き投稿の作成に失敗しました。",
    retryable: Boolean(tweetRes.error?.retryable),
    retryAfterSeconds: tweetRes.error?.retryAfterSeconds,
  };
}
