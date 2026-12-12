/**
 * Client-Side Image Auto-Compression for X-Driver (Phase 8-42)
 * Adapted from Auto-Threads `src/lib/clientImageCompressor.ts`
 * (`hasTransparentPixels`, `fixFilenameExtension`, reverse-compression guard, video bypass)
 * and extended for X-Driver's 5MB upload limit, 2048px max dimension, EXIF orientation,
 * 30MB / 40MP input safety bounds, transparent WebP option, and stepped JPEG quality (0.85 -> 0.70).
 */

export const IMAGE_COMPRESSION_CONFIG = {
  MAX_INPUT_BYTES: 30 * 1024 * 1024, // 30MB safety cap
  MAX_INPUT_PIXELS: 40_000_000, // 40MP safety cap
  SKIP_IF_UNDER_BYTES: 1 * 1024 * 1024, // <= 1MB AND <= 2048px -> skip recompression
  MAX_LONG_EDGE_PX: 2048,
  TARGET_BYTES: 950 * 1024, // Aim 500KB-1MB (best effort, never over-degrade)
  JPEG_INITIAL_QUALITY: 0.85,
  JPEG_QUALITY_STEPS: [0.85, 0.78, 0.7] as const, // Minimum 0.70
  FINAL_MAX_UPLOAD_BYTES: 5 * 1024 * 1024, // 5MB X API hard cap
} as const;

export interface ImageCompressionResult {
  file: File | Blob;
  contentType: "image/jpeg" | "image/png" | "image/webp" | "video/mp4";
  filename: string;
  isCompressed: boolean;
  wasSkipped: boolean;
  originalBytes: number;
  finalBytes: number;
  originalWidth?: number;
  originalHeight?: number;
  finalWidth?: number;
  finalHeight?: number;
  summaryText?: string;
}

export function formatReadableSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0KB";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
  return `${Math.max(1, Math.round(bytes / 1024))}KB`;
}

/**
 * Reused from Auto-Threads `clientImageCompressor.ts`:
 * Updates filename extension to match output MIME type.
 */
export function fixFilenameExtension(originalName: string, newExt: string): string {
  const baseName = originalName.includes(".")
    ? originalName.substring(0, originalName.lastIndexOf("."))
    : originalName;
  const cleanExt = newExt.replace(/^\.+/, "");
  return `${baseName}.${cleanExt}`;
}

/**
 * Reused from Auto-Threads `clientImageCompressor.ts`:
 * Checks if rendered canvas pixels contain any alpha < 255 (transparent / semi-transparent).
 */
export function hasTransparentPixels(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number
): boolean {
  try {
    const step = Math.max(1, Math.floor((width * height) / 100000));
    const imgData = ctx.getImageData(0, 0, width, height);
    const data = imgData.data;
    for (let i = 3; i < data.length; i += 4 * step) {
      if (data[i] < 255) {
        return true;
      }
    }
  } catch {
    // Fail safe: assume transparent so PNG alpha is never silently lost
    return true;
  }
  return false;
}

/**
 * Pure dimension calculation helper (testable in Node without DOM).
 * Preserves aspect ratio while capping long edge to `maxLongEdge`.
 */
export function calculateResizedDimensions(
  width: number,
  height: number,
  maxLongEdge: number = IMAGE_COMPRESSION_CONFIG.MAX_LONG_EDGE_PX
): { width: number; height: number; resized: boolean } {
  if (width <= 0 || height <= 0) {
    return { width, height, resized: false };
  }
  const longEdge = Math.max(width, height);
  if (longEdge <= maxLongEdge) {
    return { width, height, resized: false };
  }
  const scale = maxLongEdge / longEdge;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    resized: true,
  };
}

/**
 * Pure input guard helper (testable in Node without DOM).
 */
export function validateImageInputSafety(params: {
  sizeBytes: number;
  width?: number;
  height?: number;
}): { valid: boolean; errorMessage?: string } {
  if (params.sizeBytes > IMAGE_COMPRESSION_CONFIG.MAX_INPUT_BYTES) {
    return {
      valid: false,
      errorMessage: `元画像の容量が大きすぎます（上限30MB・選択: ${formatReadableSize(
        params.sizeBytes
      )}）。より小さい画像を選択してください。`,
    };
  }
  if (
    params.width &&
    params.height &&
    params.width * params.height > IMAGE_COMPRESSION_CONFIG.MAX_INPUT_PIXELS
  ) {
    return {
      valid: false,
      errorMessage: `画像の画素数が上限（4000万画素）を超えています（${params.width}x${params.height}）。解像度を下げて再試行してください。`,
    };
  }
  return { valid: true };
}

/**
 * Pure decision helper (testable in Node): determines whether an already-small image should skip recompression.
 */
export function shouldSkipRecompression(params: {
  sizeBytes: number;
  width: number;
  height: number;
}): boolean {
  return (
    params.sizeBytes <= IMAGE_COMPRESSION_CONFIG.SKIP_IF_UNDER_BYTES &&
    Math.max(params.width, params.height) <= IMAGE_COMPRESSION_CONFIG.MAX_LONG_EDGE_PX
  );
}

function canvasToBlobAsync(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality?: number
): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((b) => resolve(b), mimeType, quality);
    } catch {
      resolve(null);
    }
  });
}

async function decodeImageWithExifOrientation(
  fileOrBlob: File | Blob
): Promise<{
  source: ImageBitmap | HTMLImageElement;
  width: number;
  height: number;
  cleanup: () => void;
}> {
  // Prefer createImageBitmap with imageOrientation: 'from-image' for accurate EXIF rotation
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(fileOrBlob, {
        imageOrientation: "from-image",
      });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => {
          try {
            bitmap.close();
          } catch {}
        },
      };
    } catch {
      // Fall back to HTMLImageElement below
    }
  }

  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(fileOrBlob);
    const img = new Image();
    img.onload = () => {
      resolve({
        source: img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        cleanup: () => URL.revokeObjectURL(objectUrl),
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("画像の読み込みに失敗しました。破損していないJPEG/PNG/WebPを選択してください。"));
    };
    img.src = objectUrl;
  });
}

/**
 * Browser-side image optimizer called BEFORE the 5MB final upload cap check.
 * - Never touches videos
 * - Skips images <= 1MB & <= 2048px
 * - Preserves aspect ratio, EXIF orientation, and PNG transparency (never flattens transparent PNG to JPEG)
 * - Uses reverse-compression guard (keeps original if output is larger and original <= 5MB)
 * - Rejects cleanly if input > 30MB / > 40MP or final output still > 5MB
 */
export async function compressImageForUpload(
  fileOrBlob: File | Blob,
  options: {
    filename?: string;
    mimeType: "image/jpeg" | "image/png" | "image/webp" | "video/mp4";
  }
): Promise<ImageCompressionResult> {
  const filename =
    options.filename || (fileOrBlob instanceof File ? fileOrBlob.name : "upload.jpg");
  const origSize = fileOrBlob.size;

  // Video bypass: NEVER apply image compression to videos
  if (options.mimeType === "video/mp4") {
    return {
      file: fileOrBlob,
      contentType: "video/mp4",
      filename,
      isCompressed: false,
      wasSkipped: true,
      originalBytes: origSize,
      finalBytes: origSize,
    };
  }

  // Input size guard (<= 30MB)
  const sizeGuard = validateImageInputSafety({ sizeBytes: origSize });
  if (!sizeGuard.valid) {
    throw new Error(sizeGuard.errorMessage);
  }

  // Non-browser environment fallback (e.g., SSR/Node tests)
  if (typeof window === "undefined" || typeof document === "undefined") {
    if (origSize > IMAGE_COMPRESSION_CONFIG.FINAL_MAX_UPLOAD_BYTES) {
      throw new Error(
        `画像サイズが上限（5MB）を超えています（現在: ${formatReadableSize(origSize)}）。`
      );
    }
    return {
      file: fileOrBlob,
      contentType: options.mimeType,
      filename,
      isCompressed: false,
      wasSkipped: true,
      originalBytes: origSize,
      finalBytes: origSize,
    };
  }

  const decoded = await decodeImageWithExifOrientation(fileOrBlob);
  try {
    const { width: origW, height: origH, source } = decoded;

    // Input pixel safety guard (<= 40MP)
    const pxGuard = validateImageInputSafety({ sizeBytes: origSize, width: origW, height: origH });
    if (!pxGuard.valid) {
      throw new Error(pxGuard.errorMessage);
    }

    // Rule: Already <= 1MB AND <= 2048px -> skip unnecessary recompression
    if (shouldSkipRecompression({ sizeBytes: origSize, width: origW, height: origH })) {
      return {
        file: fileOrBlob,
        contentType: options.mimeType,
        filename,
        isCompressed: false,
        wasSkipped: true,
        originalBytes: origSize,
        finalBytes: origSize,
        originalWidth: origW,
        originalHeight: origH,
        finalWidth: origW,
        finalHeight: origH,
      };
    }

    const { width: targetW, height: targetH } = calculateResizedDimensions(
      origW,
      origH,
      IMAGE_COMPRESSION_CONFIG.MAX_LONG_EDGE_PX
    );

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      if (origSize > IMAGE_COMPRESSION_CONFIG.FINAL_MAX_UPLOAD_BYTES) {
        throw new Error("ブラウザの画像最適化コンテキストを初期化できず、5MB超過画像を処理できませんでした。");
      }
      return {
        file: fileOrBlob,
        contentType: options.mimeType,
        filename,
        isCompressed: false,
        wasSkipped: true,
        originalBytes: origSize,
        finalBytes: origSize,
      };
    }

    ctx.drawImage(source, 0, 0, targetW, targetH);

    // Check transparency for PNG / WebP
    const isTransparent =
      (options.mimeType === "image/png" || options.mimeType === "image/webp") &&
      hasTransparentPixels(ctx, targetW, targetH);

    let bestBlob: Blob | null = null;
    let bestMime: "image/jpeg" | "image/png" | "image/webp" = options.mimeType;
    let bestExt = options.mimeType === "image/png" ? "png" : options.mimeType === "image/webp" ? "webp" : "jpg";

    if (isTransparent) {
      // NEVER flatten transparent PNG into opaque JPEG!
      // Try transparent WebP first (supported in modern Chrome/Safari/Edge), fallback to PNG
      for (const q of IMAGE_COMPRESSION_CONFIG.JPEG_QUALITY_STEPS) {
        const webpBlob = await canvasToBlobAsync(canvas, "image/webp", q);
        if (webpBlob && webpBlob.type === "image/webp") {
          bestBlob = webpBlob;
          bestMime = "image/webp";
          bestExt = "webp";
          if (webpBlob.size <= IMAGE_COMPRESSION_CONFIG.TARGET_BYTES) break;
        } else {
          break;
        }
      }

      const pngBlob = await canvasToBlobAsync(canvas, "image/png");
      if (pngBlob && (!bestBlob || pngBlob.size < bestBlob.size)) {
        bestBlob = pngBlob;
        bestMime = "image/png";
        bestExt = "png";
      }
    } else {
      // Opaque image (JPEG / opaque PNG / opaque WebP): stepped JPEG compression (0.85 -> 0.78 -> 0.70)
      for (const q of IMAGE_COMPRESSION_CONFIG.JPEG_QUALITY_STEPS) {
        const jpegBlob = await canvasToBlobAsync(canvas, "image/jpeg", q);
        if (jpegBlob && jpegBlob.size > 0) {
          bestBlob = jpegBlob;
          bestMime = "image/jpeg";
          bestExt = "jpg";
          if (jpegBlob.size <= IMAGE_COMPRESSION_CONFIG.TARGET_BYTES) {
            break;
          }
        }
      }
    }

    // Reverse compression guard: if compressed >= original AND original <= 5MB, keep original
    if (
      !bestBlob ||
      (bestBlob.size >= origSize && origSize <= IMAGE_COMPRESSION_CONFIG.FINAL_MAX_UPLOAD_BYTES)
    ) {
      if (origSize > IMAGE_COMPRESSION_CONFIG.FINAL_MAX_UPLOAD_BYTES) {
        throw new Error(
          `画像を最適化しましたが5MB以下になりませんでした（元画像: ${formatReadableSize(origSize)}）。解像度を下げて再試行してください。`
        );
      }
      return {
        file: fileOrBlob,
        contentType: options.mimeType,
        filename,
        isCompressed: false,
        wasSkipped: true,
        originalBytes: origSize,
        finalBytes: origSize,
        originalWidth: origW,
        originalHeight: origH,
        finalWidth: origW,
        finalHeight: origH,
      };
    }

    // Final hard cap check (<= 5MB)
    if (bestBlob.size > IMAGE_COMPRESSION_CONFIG.FINAL_MAX_UPLOAD_BYTES) {
      throw new Error(
        `圧縮後の画像サイズが上限（5MB）を超えています（${formatReadableSize(origSize)} → ${formatReadableSize(
          bestBlob.size
        )}）。サイズを小さくして再試行してください。`
      );
    }

    const finalName = fixFilenameExtension(filename, bestExt);
    const wrappedFile =
      typeof File !== "undefined"
        ? new File([bestBlob], finalName, { type: bestMime })
        : bestBlob;

    return {
      file: wrappedFile,
      contentType: bestMime,
      filename: finalName,
      isCompressed: true,
      wasSkipped: false,
      originalBytes: origSize,
      finalBytes: bestBlob.size,
      originalWidth: origW,
      originalHeight: origH,
      finalWidth: targetW,
      finalHeight: targetH,
      summaryText: `${formatReadableSize(origSize)} → ${formatReadableSize(bestBlob.size)}`,
    };
  } finally {
    decoded.cleanup();
  }
}
