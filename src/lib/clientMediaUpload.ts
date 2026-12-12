"use client";

import {
  compressImageForUpload,
  IMAGE_COMPRESSION_CONFIG,
} from "./clientImageCompression";

export const CLIENT_MEDIA_LIMITS = {
  IMAGE_MAX_COUNT: 4,
  IMAGE_MAX_BYTES: 5 * 1024 * 1024, // 5MB (final upload cap after auto-compression)
  IMAGE_MAX_INPUT_BYTES: IMAGE_COMPRESSION_CONFIG.MAX_INPUT_BYTES, // 30MB pre-compression input cap
  VIDEO_MAX_COUNT: 1,
  VIDEO_MAX_BYTES: 100 * 1024 * 1024, // 100MB
  VIDEO_MAX_DURATION_SECONDS: 140, // 140s
} as const;

export interface UploadedStockMediaItem {
  url: string;
  kind: "IMAGE" | "VIDEO";
  name: string;
  sizeBytes?: number;
  durationSeconds?: number;
  compressionSummary?: string;
  isNewlyUploaded?: boolean;
}

export function inferClientMimeType(
  file: File | Blob,
  filenameOverride?: string
): "image/jpeg" | "image/png" | "image/webp" | "video/mp4" | null {
  const raw = (file.type || "").split(";")[0].trim().toLowerCase();
  if (raw === "image/jpg") return "image/jpeg";
  if (raw === "image/jpeg" || raw === "image/png" || raw === "image/webp" || raw === "video/mp4") {
    return raw;
  }
  const name = filenameOverride || (file instanceof File ? file.name : "");
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "png") return "image/png";
  if (ext === "webp") return "image/webp";
  if (ext === "mp4") return "video/mp4";
  return null;
}

export function isVideoUrl(url: string): boolean {
  const clean = String(url || "").split("?")[0].trim().toLowerCase();
  return clean.endsWith(".mp4");
}

export function parseStockMediaItems(mediaUrls: string | null | undefined): UploadedStockMediaItem[] {
  if (!mediaUrls || !mediaUrls.trim()) return [];
  return mediaUrls
    .split(",")
    .map((u) => u.trim())
    .filter(Boolean)
    .map((url) => {
      const filePart = url.split("/").pop()?.split("?")[0] || "media";
      return {
        url,
        kind: isVideoUrl(url) ? "VIDEO" : "IMAGE",
        name: filePart,
        isNewlyUploaded: false,
      };
    });
}

export function readVideoDurationSeconds(file: File | Blob): Promise<number> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.preload = "metadata";

    const cleanup = () => {
      URL.revokeObjectURL(objectUrl);
      video.removeAttribute("src");
      video.load();
    };

    video.onloadedmetadata = () => {
      const duration = video.duration;
      cleanup();
      if (!Number.isFinite(duration) || duration <= 0) {
        reject(new Error("動画の再生時間を取得できませんでした。MP4形式の正常な動画ファイルを選択してください。"));
      } else {
        resolve(duration);
      }
    };

    video.onerror = () => {
      cleanup();
      reject(new Error("動画ファイルを読み込めませんでした。MP4形式（H.264/AAC等）の動画を選択してください。"));
    };

    video.src = objectUrl;
  });
}

function putFileWithProgress(
  uploadUrl: string,
  file: File | Blob,
  headers: Record<string, string>,
  onProgress?: (percent: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", uploadUrl, true);
    for (const [k, v] of Object.entries(headers)) {
      xhr.setRequestHeader(k, v);
    }

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && onProgress) {
        const pct = Math.min(99, Math.round((ev.loaded / ev.total) * 100));
        onProgress(pct);
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        if (onProgress) onProgress(100);
        resolve();
      } else {
        reject(new Error(`ストレージへの直接アップロードに失敗しました (HTTP ${xhr.status})`));
      }
    };

    xhr.onerror = () => {
      reject(
        new Error(
          "ストレージへの直接アップロード通信に失敗しました（ネットワークまたはCORS設定を確認してください）。"
        )
      );
    };

    xhr.send(file);
  });
}

/**
 * Cleans up a newly uploaded, unsaved attachment from R2 if unreferenced by any stock/job.
 */
export async function cleanupUnreferencedUploadedMedia(
  accountId: string,
  url: string
): Promise<void> {
  try {
    await fetch("/api/upload", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ xAccountId: accountId, url }),
    });
  } catch {
    // Non-blocking best-effort cleanup
  }
}

/**
 * Validates, auto-compresses images (BEFORE 5MB check), uploads directly to R2 via presigned PUT,
 * and runs server-side binary verification (/api/upload/verify).
 * Videos pass through intact (no image compression applied).
 * Preserves any typed post content on error.
 */
export async function uploadStockMediaFile(params: {
  accountId: string;
  file: File;
  expectedKind: "IMAGE" | "VIDEO";
  existingItems: UploadedStockMediaItem[];
  onProgress?: (percent: number) => void;
  onStageChange?: (stageLabel: string) => void;
}): Promise<UploadedStockMediaItem> {
  const { accountId, file, expectedKind, existingItems, onProgress, onStageChange } = params;

  const initialMime = inferClientMimeType(file);
  if (!initialMime) {
    throw new Error(
      "対応していないファイル形式です。画像はJPEG/PNG/WebP、動画はMP4のみ添付できます（GIFは未対応）。"
    );
  }

  const actualKind: "IMAGE" | "VIDEO" = initialMime === "video/mp4" ? "VIDEO" : "IMAGE";
  if (actualKind !== expectedKind) {
    throw new Error(
      expectedKind === "IMAGE"
        ? "画像追加からはJPEG / PNG / WebPの画像ファイルを選択してください。"
        : "動画追加からはMP4形式の動画ファイルを選択してください。"
    );
  }

  const hasExistingImages = existingItems.some((m) => m.kind === "IMAGE");
  const hasExistingVideos = existingItems.some((m) => m.kind === "VIDEO");

  if (actualKind === "IMAGE") {
    if (hasExistingVideos) {
      throw new Error("動画が添付されているため画像を追加できません（画像と動画の混在不可）。");
    }
    if (existingItems.length >= CLIENT_MEDIA_LIMITS.IMAGE_MAX_COUNT) {
      throw new Error(`画像は最大${CLIENT_MEDIA_LIMITS.IMAGE_MAX_COUNT}枚まで添付できます。`);
    }
    if (file.size > CLIENT_MEDIA_LIMITS.IMAGE_MAX_INPUT_BYTES) {
      throw new Error(
        `元画像サイズが上限（30MB）を超えています（選択: ${(file.size / 1024 / 1024).toFixed(1)}MB）。`
      );
    }
  } else {
    if (hasExistingImages) {
      throw new Error("画像が添付されているため動画を追加できません（画像と動画の混在不可）。");
    }
    if (hasExistingVideos) {
      throw new Error("動画は最大1本まで添付できます。");
    }
    if (file.size > CLIENT_MEDIA_LIMITS.VIDEO_MAX_BYTES) {
      throw new Error(
        `動画サイズは100MB以下にしてください（選択ファイル: ${(file.size / 1024 / 1024).toFixed(1)}MB）。`
      );
    }
  }

  // Phase 8-42: Browser-side image auto-compression BEFORE 5MB upload cap check
  let uploadBlob: File | Blob = file;
  let finalMime: "image/jpeg" | "image/png" | "image/webp" | "video/mp4" = initialMime;
  let finalFilename = file.name;
  let compressionSummary: string | undefined;

  if (actualKind === "IMAGE") {
    onStageChange?.("画像を最適化しています...");
    onProgress?.(3);
    const compRes = await compressImageForUpload(file, {
      filename: file.name,
      mimeType: initialMime,
    });
    uploadBlob = compRes.file;
    finalMime = compRes.contentType;
    finalFilename = compRes.filename;
    compressionSummary = compRes.summaryText;

    // Final 5MB cap check AFTER compression
    if (uploadBlob.size > CLIENT_MEDIA_LIMITS.IMAGE_MAX_BYTES) {
      throw new Error(
        `最適化後の画像サイズが5MB以下になりませんでした（${(uploadBlob.size / 1024 / 1024).toFixed(2)}MB）。`
      );
    }
  }

  let durationSeconds: number | undefined;
  if (actualKind === "VIDEO") {
    onStageChange?.("動画を確認しています...");
    durationSeconds = await readVideoDurationSeconds(file);
    if (durationSeconds > CLIENT_MEDIA_LIMITS.VIDEO_MAX_DURATION_SECONDS) {
      throw new Error(
        `動画の長さは${CLIENT_MEDIA_LIMITS.VIDEO_MAX_DURATION_SECONDS}秒以下にしてください（現在: ${Math.ceil(durationSeconds)}秒）。`
      );
    }
  }

  // 1. Request direct upload presigned URL (with post-compression MIME & size)
  onStageChange?.(`${actualKind === "IMAGE" ? "画像" : "動画"}アップロード中: ${finalFilename}`);
  onProgress?.(8);
  const presignRes = await fetch("/api/upload/presigned", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      xAccountId: accountId,
      contentType: finalMime,
      fileSize: uploadBlob.size,
      durationSeconds: durationSeconds ?? null,
      existingMediaUrls: existingItems.map((m) => m.url),
    }),
  });

  const presignData = await presignRes.json().catch(() => ({}));
  if (!presignRes.ok || !presignData.uploadUrl || !presignData.publicUrl) {
    throw new Error(presignData.error || `アップロード準備に失敗しました (HTTP ${presignRes.status})`);
  }

  // 2. Direct browser PUT to permanent R2 storage (only compressed file uploaded!)
  await putFileWithProgress(
    presignData.uploadUrl,
    uploadBlob,
    presignData.headers || { "Content-Type": finalMime },
    (pct) => {
      onProgress?.(Math.max(12, Math.min(90, pct)));
    }
  );

  // 3. Server-side magic-byte & size verification
  onStageChange?.("ファイル形式を検証しています...");
  onProgress?.(95);
  const verifyRes = await fetch("/api/upload/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      xAccountId: accountId,
      publicUrl: presignData.publicUrl,
      contentType: finalMime,
    }),
  });

  const verifyData = await verifyRes.json().catch(() => ({}));
  if (!verifyRes.ok || !verifyData.success || !verifyData.url) {
    throw new Error(verifyData.error || "アップロードファイルの形式検証に失敗しました。");
  }

  onProgress?.(100);
  return {
    url: verifyData.url,
    kind: actualKind,
    name: finalFilename,
    sizeBytes: uploadBlob.size,
    durationSeconds,
    compressionSummary,
    isNewlyUploaded: true,
  };
}
