"use client";

export const CLIENT_MEDIA_LIMITS = {
  IMAGE_MAX_COUNT: 4,
  IMAGE_MAX_BYTES: 5 * 1024 * 1024, // 5MB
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
}

export function inferClientMimeType(file: File): string | null {
  const raw = (file.type || "").split(";")[0].trim().toLowerCase();
  if (raw === "image/jpg") return "image/jpeg";
  if (raw === "image/jpeg" || raw === "image/png" || raw === "image/webp" || raw === "video/mp4") {
    return raw;
  }
  const ext = file.name.includes(".") ? file.name.split(".").pop()!.toLowerCase() : "";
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
      };
    });
}

export function readVideoDurationSeconds(file: File): Promise<number> {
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
  file: File,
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
 * Validates and uploads a single image or video file directly to permanent storage,
 * then runs server-side binary verification (/api/upload/verify).
 * Preserves any typed post content on error (never resets form state).
 */
export async function uploadStockMediaFile(params: {
  accountId: string;
  file: File;
  expectedKind: "IMAGE" | "VIDEO";
  existingItems: UploadedStockMediaItem[];
  onProgress?: (percent: number) => void;
}): Promise<UploadedStockMediaItem> {
  const { accountId, file, expectedKind, existingItems, onProgress } = params;

  const mimeType = inferClientMimeType(file);
  if (!mimeType) {
    throw new Error(
      "対応していないファイル形式です。画像はJPEG/PNG/WebP、動画はMP4のみ添付できます（GIFは未対応）。"
    );
  }

  const actualKind: "IMAGE" | "VIDEO" = mimeType === "video/mp4" ? "VIDEO" : "IMAGE";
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
    if (file.size > CLIENT_MEDIA_LIMITS.IMAGE_MAX_BYTES) {
      throw new Error(
        `画像サイズは1枚5MB以下にしてください（選択ファイル: ${(file.size / 1024 / 1024).toFixed(2)}MB）。`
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

  let durationSeconds: number | undefined;
  if (actualKind === "VIDEO") {
    durationSeconds = await readVideoDurationSeconds(file);
    if (durationSeconds > CLIENT_MEDIA_LIMITS.VIDEO_MAX_DURATION_SECONDS) {
      throw new Error(
        `動画の長さは${CLIENT_MEDIA_LIMITS.VIDEO_MAX_DURATION_SECONDS}秒以下にしてください（現在: ${Math.ceil(durationSeconds)}秒）。`
      );
    }
  }

  // 1. Request direct upload presigned URL
  if (onProgress) onProgress(5);
  const presignRes = await fetch("/api/upload/presigned", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      xAccountId: accountId,
      contentType: mimeType,
      fileSize: file.size,
      durationSeconds: durationSeconds ?? null,
      existingMediaUrls: existingItems.map((m) => m.url),
    }),
  });

  const presignData = await presignRes.json().catch(() => ({}));
  if (!presignRes.ok || !presignData.uploadUrl || !presignData.publicUrl) {
    throw new Error(presignData.error || `アップロード準備に失敗しました (HTTP ${presignRes.status})`);
  }

  // 2. Direct browser PUT to permanent storage (bypasses Vercel 4.5MB body cap)
  await putFileWithProgress(
    presignData.uploadUrl,
    file,
    presignData.headers || { "Content-Type": mimeType },
    (pct) => {
      if (onProgress) onProgress(Math.max(10, Math.min(90, pct)));
    }
  );

  // 3. Server-side magic-byte & size verification
  if (onProgress) onProgress(95);
  const verifyRes = await fetch("/api/upload/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      xAccountId: accountId,
      publicUrl: presignData.publicUrl,
      contentType: mimeType,
    }),
  });

  const verifyData = await verifyRes.json().catch(() => ({}));
  if (!verifyRes.ok || !verifyData.success || !verifyData.url) {
    throw new Error(verifyData.error || "アップロードファイルの形式検証に失敗しました。");
  }

  if (onProgress) onProgress(100);
  return {
    url: verifyData.url,
    kind: actualKind,
    name: file.name,
    sizeBytes: file.size,
    durationSeconds,
  };
}
