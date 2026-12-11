import crypto from "crypto";
import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
  GetObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { PrismaClient } from "@prisma/client";

export const X_DRIVER_STORAGE_PREFIX = "x-driver";
export const X_DRIVER_SUPABASE_BUCKET = "x-driver-media";

export const MEDIA_LIMITS = {
  IMAGE_MAX_COUNT: 4,
  IMAGE_MAX_BYTES: 5 * 1024 * 1024, // 5MB
  VIDEO_MAX_COUNT: 1,
  VIDEO_MAX_BYTES: 100 * 1024 * 1024, // 100MB (Phase 8-39 initial operational cap)
  VIDEO_MAX_DURATION_SECONDS: 140, // 140s (Phase 8-39 initial operational cap)
  SERVER_PROXY_MAX_BYTES: 4 * 1024 * 1024, // 4MB safe cap for Vercel serverless request body
} as const;

export const ALLOWED_IMAGE_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;

export const ALLOWED_VIDEO_MIME_TYPES = ["video/mp4"] as const;

export type AllowedImageMimeType = (typeof ALLOWED_IMAGE_MIME_TYPES)[number];
export type AllowedVideoMimeType = (typeof ALLOWED_VIDEO_MIME_TYPES)[number];
export type AllowedMediaMimeType = AllowedImageMimeType | AllowedVideoMimeType;
export type MediaKind = "IMAGE" | "VIDEO";

const MIME_TO_EXT: Record<AllowedMediaMimeType, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "video/mp4": "mp4",
};

const EXT_TO_KIND: Record<string, { kind: MediaKind; mimeType: AllowedMediaMimeType }> = {
  jpg: { kind: "IMAGE", mimeType: "image/jpeg" },
  jpeg: { kind: "IMAGE", mimeType: "image/jpeg" },
  png: { kind: "IMAGE", mimeType: "image/png" },
  webp: { kind: "IMAGE", mimeType: "image/webp" },
  mp4: { kind: "VIDEO", mimeType: "video/mp4" },
};

const VALID_MP4_MAJOR_BRANDS = new Set([
  "isom",
  "iso2",
  "iso3",
  "iso4",
  "iso5",
  "iso6",
  "mp41",
  "mp42",
  "avc1",
  "M4V ",
  "M4A ",
  "MSNV",
  "dash",
  "f4v ",
  "mp71",
]);

export interface DetectedMediaInfo {
  valid: boolean;
  kind?: MediaKind;
  mimeType?: AllowedMediaMimeType;
  ext?: string;
  errorCode?: string;
  errorMessage?: string;
}

/**
 * Inspects actual binary magic bytes (NOT file extension) to verify supported media formats.
 * Explicitly rejects GIF, SVG, HTML, arbitrary binaries, and unsupported containers.
 */
export function detectMediaFromMagicBytes(bytes: Uint8Array | Buffer): DetectedMediaInfo {
  if (!bytes || bytes.length < 12) {
    return {
      valid: false,
      errorCode: "INVALID_MEDIA_BINARY",
      errorMessage: "ファイルデータが破損しているか小さすぎます。",
    };
  }

  // Explicitly detect and reject GIF (GIF87a / GIF89a)
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return {
      valid: false,
      errorCode: "GIF_NOT_SUPPORTED",
      errorMessage: "アニメーションGIFは今回の対応範囲外です（JPEG / PNG / WebP / MP4 のみ対応）。",
    };
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { valid: true, kind: "IMAGE", mimeType: "image/jpeg", ext: "jpg" };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { valid: true, kind: "IMAGE", mimeType: "image/png", ext: "png" };
  }

  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { valid: true, kind: "IMAGE", mimeType: "image/webp", ext: "webp" };
  }

  // MP4: ISO Base Media File Format box `ftyp` at bytes 4..7
  if (
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    if (brand === "qt  ") {
      return {
        valid: false,
        errorCode: "UNSUPPORTED_VIDEO_CONTAINER",
        errorMessage: "MOV形式は未対応です。MP4形式の動画を使用してください。",
      };
    }
    if (VALID_MP4_MAJOR_BRANDS.has(brand) || /^[a-zA-Z0-9 ]{4}$/.test(brand)) {
      return { valid: true, kind: "VIDEO", mimeType: "video/mp4", ext: "mp4" };
    }
  }

  return {
    valid: false,
    errorCode: "UNSUPPORTED_MEDIA_FORMAT",
    errorMessage:
      "許可されていないファイル形式です。画像はJPEG/PNG/WebP、動画はMP4のみ添付できます。",
  };
}

export function sanitizeStoragePathSegment(segment: string): string {
  const cleaned = String(segment || "").trim();
  if (!cleaned || cleaned.includes("..") || cleaned.includes("/") || cleaned.includes("\\")) {
    throw new Error("INVALID_STORAGE_SEGMENT");
  }
  return cleaned.replace(/[^a-zA-Z0-9_-]/g, "_");
}

/**
 * Generates strictly isolated X-Driver object key:
 * x-driver/{userId}/{xAccountId}/{UUID}.{extension}
 */
export function buildXDriverStorageKey(params: {
  userId: string;
  xAccountId: string;
  mimeType: AllowedMediaMimeType;
  uuid?: string;
}): string {
  const safeUserId = sanitizeStoragePathSegment(params.userId);
  const safeAccountId = sanitizeStoragePathSegment(params.xAccountId);
  const ext = MIME_TO_EXT[params.mimeType];
  if (!ext) {
    throw new Error(`UNSUPPORTED_MIME_TYPE: ${params.mimeType}`);
  }
  const id = params.uuid || crypto.randomUUID();
  return `${X_DRIVER_STORAGE_PREFIX}/${safeUserId}/${safeAccountId}/${id}.${ext}`;
}

export function normalizeMediaMimeType(rawMime: string): AllowedMediaMimeType | null {
  const lower = String(rawMime || "").split(";")[0].trim().toLowerCase();
  if (lower === "image/jpg") return "image/jpeg";
  if ((ALLOWED_IMAGE_MIME_TYPES as readonly string[]).includes(lower)) {
    return lower as AllowedImageMimeType;
  }
  if ((ALLOWED_VIDEO_MIME_TYPES as readonly string[]).includes(lower)) {
    return lower as AllowedVideoMimeType;
  }
  return null;
}

export function validateUploadRequestMetadata(params: {
  mimeType: string;
  fileSize: number;
  durationSeconds?: number | null;
  existingMediaUrls?: string[];
}): {
  valid: boolean;
  kind?: MediaKind;
  normalizedMime?: AllowedMediaMimeType;
  errorCode?: string;
  errorMessage?: string;
} {
  const normalizedMime = normalizeMediaMimeType(params.mimeType);
  if (!normalizedMime) {
    return {
      valid: false,
      errorCode: "UNSUPPORTED_MEDIA_FORMAT",
      errorMessage:
        "対応形式は画像（JPEG / PNG / WebP）または動画（MP4）のみです。GIFやその他形式は未対応です。",
    };
  }

  const kind: MediaKind = normalizedMime === "video/mp4" ? "VIDEO" : "IMAGE";

  if (!Number.isFinite(params.fileSize) || params.fileSize <= 0) {
    return {
      valid: false,
      errorCode: "INVALID_FILE_SIZE",
      errorMessage: "ファイルサイズが不正です。",
    };
  }

  if (kind === "IMAGE") {
    if (params.fileSize > MEDIA_LIMITS.IMAGE_MAX_BYTES) {
      return {
        valid: false,
        errorCode: "IMAGE_SIZE_EXCEEDED",
        errorMessage: `画像サイズは1枚5MB以下にしてください（現在: ${(params.fileSize / 1024 / 1024).toFixed(2)}MB）。`,
      };
    }
  } else {
    if (params.fileSize > MEDIA_LIMITS.VIDEO_MAX_BYTES) {
      return {
        valid: false,
        errorCode: "VIDEO_SIZE_EXCEEDED",
        errorMessage: `動画サイズは100MB以下にしてください（現在: ${(params.fileSize / 1024 / 1024).toFixed(1)}MB）。`,
      };
    }
    if (params.durationSeconds !== undefined && params.durationSeconds !== null) {
      if (
        !Number.isFinite(params.durationSeconds) ||
        params.durationSeconds <= 0 ||
        params.durationSeconds > MEDIA_LIMITS.VIDEO_MAX_DURATION_SECONDS
      ) {
        return {
          valid: false,
          errorCode: "VIDEO_DURATION_EXCEEDED",
          errorMessage: `動画の長さは${MEDIA_LIMITS.VIDEO_MAX_DURATION_SECONDS}秒以下にしてください。`,
        };
      }
    }
  }

  if (params.existingMediaUrls && params.existingMediaUrls.length > 0) {
    const existingKinds = params.existingMediaUrls.map((u) => classifyMediaUrlKind(u));
    const hasExistingVideo = existingKinds.includes("VIDEO");
    const hasExistingImage = existingKinds.includes("IMAGE");

    if (kind === "IMAGE") {
      if (hasExistingVideo) {
        return {
          valid: false,
          errorCode: "MEDIA_MIX_NOT_ALLOWED",
          errorMessage: "画像と動画を同時に添付することはできません。",
        };
      }
      if (params.existingMediaUrls.length >= MEDIA_LIMITS.IMAGE_MAX_COUNT) {
        return {
          valid: false,
          errorCode: "IMAGE_COUNT_EXCEEDED",
          errorMessage: `画像は最大${MEDIA_LIMITS.IMAGE_MAX_COUNT}枚までです。`,
        };
      }
    } else {
      if (hasExistingImage) {
        return {
          valid: false,
          errorCode: "MEDIA_MIX_NOT_ALLOWED",
          errorMessage: "画像と動画を同時に添付することはできません。",
        };
      }
      if (hasExistingVideo || params.existingMediaUrls.length >= MEDIA_LIMITS.VIDEO_MAX_COUNT) {
        return {
          valid: false,
          errorCode: "VIDEO_COUNT_EXCEEDED",
          errorMessage: `動画は最大${MEDIA_LIMITS.VIDEO_MAX_COUNT}本までです。`,
        };
      }
    }
  }

  return { valid: true, kind, normalizedMime };
}

export function classifyMediaUrlKind(url: string): MediaKind | null {
  const clean = String(url || "").split("?")[0].trim().toLowerCase();
  const extMatch = clean.match(/\.([a-z0-9]+)$/);
  if (!extMatch) return null;
  const info = EXT_TO_KIND[extMatch[1]];
  return info ? info.kind : null;
}

export function getAllowedStorageOrigins(env: Record<string, string | undefined> = process.env): {
  r2PublicBase: string | null;
  supabasePublicBase: string | null;
} {
  const r2PublicBase = env.R2_PUBLIC_URL
    ? env.R2_PUBLIC_URL.trim().replace(/\/+$/, "")
    : null;
  const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL
    ? env.NEXT_PUBLIC_SUPABASE_URL.trim().replace(/\/+$/, "")
    : null;
  const supabasePublicBase = supabaseUrl
    ? `${supabaseUrl}/storage/v1/object/public/${X_DRIVER_SUPABASE_BUCKET}`
    : null;
  return { r2PublicBase, supabasePublicBase };
}

export interface ParsedCanonicalMediaRef {
  valid: boolean;
  url: string;
  backend?: "R2" | "SUPABASE";
  key?: string;
  ownerUserId?: string;
  ownerAccountId?: string;
  kind?: MediaKind;
  mimeType?: AllowedMediaMimeType;
  errorCode?: string;
  errorMessage?: string;
}

/**
 * Parses and validates a single permanent media URL against X-Driver's canonical storage origins
 * and isolated path prefix: x-driver/{userId}/{xAccountId}/{UUID}.{ext}.
 * Strictly blocks Blob URLs, Data/Base64 URLs, expiring signed URLs, path traversal, and arbitrary external hosts.
 */
export function parseCanonicalMediaUrl(
  rawUrl: string,
  env: Record<string, string | undefined> = process.env
): ParsedCanonicalMediaRef {
  const url = String(rawUrl || "").trim();
  if (!url) {
    return { valid: false, url, errorCode: "EMPTY_MEDIA_URL", errorMessage: "空のメディアURLです。" };
  }
  const lower = url.toLowerCase();
  if (lower.startsWith("blob:") || lower.startsWith("data:")) {
    return {
      valid: false,
      url,
      errorCode: "EPHEMERAL_URL_FORBIDDEN",
      errorMessage: "Blob URLやBase64データは保存できません。正規ストレージへアップロードしてください。",
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return {
      valid: false,
      url,
      errorCode: "INVALID_URL_FORMAT",
      errorMessage: "不正なメディアURL形式です。",
    };
  }

  if (parsed.protocol !== "https:") {
    return {
      valid: false,
      url,
      errorCode: "HTTPS_REQUIRED",
      errorMessage: "HTTPSの正規ストレージURLのみ許可されています。",
    };
  }

  // Reject expiring signed URLs (query strings such as X-Amz-Signature, token, Signature, Expires)
  if (parsed.search && parsed.search.length > 0) {
    return {
      valid: false,
      url,
      errorCode: "SIGNED_OR_QUERY_URL_FORBIDDEN",
      errorMessage: "期限付き署名URLやクエリ付きURLは永続保存できません。",
    };
  }

  const decodedPath = decodeURIComponent(parsed.pathname);
  if (decodedPath.includes("..") || decodedPath.includes("\\")) {
    return {
      valid: false,
      url,
      errorCode: "PATH_TRAVERSAL_DETECTED",
      errorMessage: "不正なパスが含まれています。",
    };
  }

  const { r2PublicBase, supabasePublicBase } = getAllowedStorageOrigins(env);
  let backend: "R2" | "SUPABASE" | null = null;
  let key: string | null = null;

  if (r2PublicBase && url.startsWith(`${r2PublicBase}/`)) {
    backend = "R2";
    key = url.slice(r2PublicBase.length + 1);
  } else if (supabasePublicBase && url.startsWith(`${supabasePublicBase}/`)) {
    backend = "SUPABASE";
    key = url.slice(supabasePublicBase.length + 1);
  }

  if (!backend || !key) {
    return {
      valid: false,
      url,
      errorCode: "UNTRUSTED_MEDIA_ORIGIN",
      errorMessage: "許可されていない外部URLです。X-Driverの正規ストレージへアップロードされたファイルのみ指定できます。",
    };
  }

  // Enforce strict x-driver/{userId}/{xAccountId}/{UUID}.{ext}
  const keyMatch = key.match(
    /^x-driver\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_-]+)\.([a-z0-9]+)$/i
  );
  if (!keyMatch) {
    return {
      valid: false,
      url,
      errorCode: "INVALID_STORAGE_PATH_FORMAT",
      errorMessage: "正規のX-Driver保存パス形式（x-driver/{userId}/{xAccountId}/{UUID}.{ext}）と一致しません。",
    };
  }

  const [, ownerUserId, ownerAccountId, , rawExt] = keyMatch;
  const extInfo = EXT_TO_KIND[rawExt.toLowerCase()];
  if (!extInfo) {
    return {
      valid: false,
      url,
      errorCode: "UNSUPPORTED_MEDIA_EXTENSION",
      errorMessage: "未対応のメディア拡張子です（jpg / png / webp / mp4 のみ対応）。",
    };
  }

  return {
    valid: true,
    url,
    backend,
    key,
    ownerUserId,
    ownerAccountId,
    kind: extInfo.kind,
    mimeType: extInfo.mimeType,
  };
}

export interface OwnedMediaValidationResult {
  valid: boolean;
  urls: string[];
  kind?: MediaKind;
  refs?: ParsedCanonicalMediaRef[];
  errorCode?: string;
  errorMessage?: string;
}

/**
 * Validates a list (or comma-separated string) of mediaUrls for a specific user & X account:
 * - All URLs must belong to X-Driver's canonical storage
 * - All URLs must belong to `userId` and `xAccountId`
 * - Enforces max 4 images OR 1 video, NO mixing, NO GIF, NO Blob/Base64/signed URLs
 */
export function validateOwnedMediaUrls(
  rawInput: string | string[] | null | undefined,
  expectedUserId: string,
  expectedXAccountId: string,
  env: Record<string, string | undefined> = process.env
): OwnedMediaValidationResult {
  if (!rawInput) {
    return { valid: true, urls: [] };
  }

  const list = Array.isArray(rawInput)
    ? rawInput.map((u) => String(u || "").trim()).filter(Boolean)
    : String(rawInput)
        .split(",")
        .map((u) => u.trim())
        .filter(Boolean);

  if (list.length === 0) {
    return { valid: true, urls: [] };
  }

  const safeUser = sanitizeStoragePathSegment(expectedUserId);
  const safeAccount = sanitizeStoragePathSegment(expectedXAccountId);

  const refs: ParsedCanonicalMediaRef[] = [];
  let imageCount = 0;
  let videoCount = 0;

  for (const url of list) {
    const parsed = parseCanonicalMediaUrl(url, env);
    if (!parsed.valid) {
      return {
        valid: false,
        urls: list,
        errorCode: parsed.errorCode,
        errorMessage: parsed.errorMessage,
      };
    }

    if (parsed.ownerUserId !== safeUser || parsed.ownerAccountId !== safeAccount) {
      return {
        valid: false,
        urls: list,
        errorCode: "MEDIA_OWNERSHIP_MISMATCH",
        errorMessage: "他ユーザーまたは別アカウントに属するメディアは添付できません。",
      };
    }

    if (parsed.kind === "IMAGE") imageCount++;
    if (parsed.kind === "VIDEO") videoCount++;
    refs.push(parsed);
  }

  if (imageCount > 0 && videoCount > 0) {
    return {
      valid: false,
      urls: list,
      errorCode: "MEDIA_MIX_NOT_ALLOWED",
      errorMessage: "画像と動画を混在させて添付することはできません。",
    };
  }

  if (imageCount > MEDIA_LIMITS.IMAGE_MAX_COUNT) {
    return {
      valid: false,
      urls: list,
      errorCode: "IMAGE_COUNT_EXCEEDED",
      errorMessage: `画像は最大${MEDIA_LIMITS.IMAGE_MAX_COUNT}枚までです。`,
    };
  }

  if (videoCount > MEDIA_LIMITS.VIDEO_MAX_COUNT) {
    return {
      valid: false,
      urls: list,
      errorCode: "VIDEO_COUNT_EXCEEDED",
      errorMessage: `動画は最大${MEDIA_LIMITS.VIDEO_MAX_COUNT}本までです。`,
    };
  }

  return {
    valid: true,
    urls: list,
    kind: videoCount > 0 ? "VIDEO" : "IMAGE",
    refs,
  };
}

/**
 * Worker-side SSRF & cross-tenant guard before fetching media bytes for X API upload.
 */
export function validateStorageUrlForWorkerFetch(
  url: string,
  expectedXAccountId: string,
  expectedUserId?: string | null,
  env: Record<string, string | undefined> = process.env
): ParsedCanonicalMediaRef {
  const parsed = parseCanonicalMediaUrl(url, env);
  if (!parsed.valid) {
    return parsed;
  }

  const safeAccount = sanitizeStoragePathSegment(expectedXAccountId);
  if (parsed.ownerAccountId !== safeAccount) {
    return {
      valid: false,
      url,
      errorCode: "WORKER_MEDIA_ACCOUNT_MISMATCH",
      errorMessage: "投稿対象アカウント以外のメディアURLへのアクセスを遮断しました。",
    };
  }

  if (expectedUserId) {
    const safeUser = sanitizeStoragePathSegment(expectedUserId);
    if (parsed.ownerUserId !== safeUser) {
      return {
        valid: false,
        url,
        errorCode: "WORKER_MEDIA_USER_MISMATCH",
        errorMessage: "所有ユーザー不一致のメディアURLへのアクセスを遮断しました。",
      };
    }
  }

  return parsed;
}

// ============================================================
// Storage Backend Configuration (Cloudflare R2 primary, Supabase fallback)
// ============================================================

export function isR2Configured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(
    env.R2_ACCESS_KEY_ID?.trim() &&
      env.R2_SECRET_ACCESS_KEY?.trim() &&
      env.R2_BUCKET_NAME?.trim() &&
      env.R2_ENDPOINT?.trim() &&
      env.R2_PUBLIC_URL?.trim()
  );
}

export function isSupabaseServiceStorageConfigured(
  env: Record<string, string | undefined> = process.env
): boolean {
  return Boolean(
    env.NEXT_PUBLIC_SUPABASE_URL?.trim() && env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  );
}

function createR2Client(env: Record<string, string | undefined> = process.env): S3Client {
  return new S3Client({
    region: "auto",
    endpoint: env.R2_ENDPOINT!.trim(),
    credentials: {
      accessKeyId: env.R2_ACCESS_KEY_ID!.trim(),
      secretAccessKey: env.R2_SECRET_ACCESS_KEY!.trim(),
    },
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
}

export interface DirectUploadTargetResult {
  success: boolean;
  storageBackend?: "R2" | "SUPABASE";
  uploadUrl?: string;
  method?: "PUT";
  headers?: Record<string, string>;
  key?: string;
  publicUrl?: string;
  expiresInSeconds?: number;
  errorCode?: string;
  errorMessage?: string;
}

/**
 * Generates a direct browser-to-storage upload target (presigned PUT URL)
 * so large files (up to 100MB MP4) bypass Vercel Serverless 4.5MB body limits.
 */
export async function createDirectUploadTarget(
  params: {
    userId: string;
    xAccountId: string;
    mimeType: AllowedMediaMimeType;
    fileSize: number;
    durationSeconds?: number | null;
    expiresInSeconds?: number;
  },
  deps?: {
    env?: Record<string, string | undefined>;
    fetchImpl?: typeof fetch;
    r2Presigner?: (bucket: string, key: string, contentType: string, expiresIn: number) => Promise<string>;
  }
): Promise<DirectUploadTargetResult> {
  const env = deps?.env ?? process.env;
  const fetchImpl = deps?.fetchImpl ?? fetch;
  const expiresIn = params.expiresInSeconds ?? 900;

  const metaCheck = validateUploadRequestMetadata({
    mimeType: params.mimeType,
    fileSize: params.fileSize,
    durationSeconds: params.durationSeconds,
  });
  if (!metaCheck.valid || !metaCheck.normalizedMime) {
    return {
      success: false,
      errorCode: metaCheck.errorCode,
      errorMessage: metaCheck.errorMessage,
    };
  }

  const key = buildXDriverStorageKey({
    userId: params.userId,
    xAccountId: params.xAccountId,
    mimeType: metaCheck.normalizedMime,
  });

  // 1. Primary: Cloudflare R2 (reusing existing toolking.jp R2 infra with x-driver/ prefix isolation)
  if (isR2Configured(env)) {
    const bucket = env.R2_BUCKET_NAME!.trim();
    const publicBase = env.R2_PUBLIC_URL!.trim().replace(/\/+$/, "");
    let uploadUrl: string;
    if (deps?.r2Presigner) {
      uploadUrl = await deps.r2Presigner(bucket, key, metaCheck.normalizedMime, expiresIn);
    } else {
      const client = createR2Client(env);
      const command = new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        ContentType: metaCheck.normalizedMime,
      });
      uploadUrl = await getSignedUrl(client, command, { expiresIn });
    }

    return {
      success: true,
      storageBackend: "R2",
      uploadUrl,
      method: "PUT",
      headers: { "Content-Type": metaCheck.normalizedMime },
      key,
      publicUrl: `${publicBase}/${key}`,
      expiresInSeconds: expiresIn,
    };
  }

  // 2. Fallback: Supabase Storage Signed Upload URL (requires SUPABASE_SERVICE_ROLE_KEY for RLS-protected bucket)
  if (isSupabaseServiceStorageConfigured(env)) {
    const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL!.trim().replace(/\/+$/, "");
    const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY!.trim();
    const signEndpoint = `${supabaseUrl}/storage/v1/object/upload/sign/${X_DRIVER_SUPABASE_BUCKET}/${key}`;

    const signRes = await fetchImpl(signEndpoint, {
      method: "POST",
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    });

    if (!signRes.ok) {
      return {
        success: false,
        errorCode: "SUPABASE_SIGNED_UPLOAD_FAILED",
        errorMessage: `ストレージ署名URLの発行に失敗しました (HTTP ${signRes.status})。`,
      };
    }

    const signData: any = await signRes.json().catch(() => ({}));
    const relativeUrl: string | undefined = signData?.url || signData?.signedURL;
    if (!relativeUrl) {
      return {
        success: false,
        errorCode: "SUPABASE_SIGNED_UPLOAD_INVALID_RESPONSE",
        errorMessage: "ストレージ署名URLレスポンスが不正です。",
      };
    }

    const uploadUrl = relativeUrl.startsWith("http")
      ? relativeUrl
      : `${supabaseUrl}/storage/v1${relativeUrl.startsWith("/") ? "" : "/"}${relativeUrl}`;

    return {
      success: true,
      storageBackend: "SUPABASE",
      uploadUrl,
      method: "PUT",
      headers: { "Content-Type": metaCheck.normalizedMime },
      key,
      publicUrl: `${supabaseUrl}/storage/v1/object/public/${X_DRIVER_SUPABASE_BUCKET}/${key}`,
      expiresInSeconds: expiresIn,
    };
  }

  return {
    success: false,
    errorCode: "STORAGE_NOT_CONFIGURED",
    errorMessage:
      "永続メディアストレージの環境変数が未設定です。VercelにCloudflare R2（R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY / R2_BUCKET_NAME / R2_ENDPOINT / R2_PUBLIC_URL）または SUPABASE_SERVICE_ROLE_KEY を設定してください。",
  };
}

/**
 * Direct buffer upload for small images (<= 4MB) routed through /api/upload.
 */
export async function uploadValidatedBufferToStorage(
  params: {
    userId: string;
    xAccountId: string;
    buffer: Buffer;
    mimeType: AllowedMediaMimeType;
  },
  deps?: {
    env?: Record<string, string | undefined>;
    fetchImpl?: typeof fetch;
  }
): Promise<{
  success: boolean;
  storageBackend?: "R2" | "SUPABASE";
  key?: string;
  publicUrl?: string;
  errorCode?: string;
  errorMessage?: string;
}> {
  const env = deps?.env ?? process.env;
  const fetchImpl = deps?.fetchImpl ?? fetch;

  const key = buildXDriverStorageKey({
    userId: params.userId,
    xAccountId: params.xAccountId,
    mimeType: params.mimeType,
  });

  if (isR2Configured(env)) {
    const bucket = env.R2_BUCKET_NAME!.trim();
    const publicBase = env.R2_PUBLIC_URL!.trim().replace(/\/+$/, "");
    const client = createR2Client(env);
    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: params.buffer,
        ContentType: params.mimeType,
      })
    );
    return {
      success: true,
      storageBackend: "R2",
      key,
      publicUrl: `${publicBase}/${key}`,
    };
  }

  const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL?.trim().replace(/\/+$/, "");
  const supabaseKey = (env.SUPABASE_SERVICE_ROLE_KEY || env.NEXT_PUBLIC_SUPABASE_ANON_KEY)?.trim();

  if (supabaseUrl && supabaseKey) {
    const uploadEndpoint = `${supabaseUrl}/storage/v1/object/${X_DRIVER_SUPABASE_BUCKET}/${key}`;
    const res = await fetchImpl(uploadEndpoint, {
      method: "POST",
      headers: {
        apikey: supabaseKey,
        Authorization: `Bearer ${supabaseKey}`,
        "Content-Type": params.mimeType,
      },
      body: new Uint8Array(params.buffer),
    });

    if (!res.ok) {
      return {
        success: false,
        errorCode: "SUPABASE_UPLOAD_FAILED",
        errorMessage: `ストレージ保存に失敗しました (HTTP ${res.status})。R2環境変数またはSupabase Service Role設定を確認してください。`,
      };
    }

    return {
      success: true,
      storageBackend: "SUPABASE",
      key,
      publicUrl: `${supabaseUrl}/storage/v1/object/public/${X_DRIVER_SUPABASE_BUCKET}/${key}`,
    };
  }

  return {
    success: false,
    errorCode: "STORAGE_NOT_CONFIGURED",
    errorMessage: "メディア保存先ストレージが設定されていません。",
  };
}

/**
 * Deletes an object directly from R2 or Supabase Storage by canonical key.
 */
export async function deleteStorageObjectByKey(
  key: string,
  backend: "R2" | "SUPABASE",
  deps?: {
    env?: Record<string, string | undefined>;
    fetchImpl?: typeof fetch;
    r2Deleter?: (bucket: string, key: string) => Promise<void>;
  }
): Promise<boolean> {
  const env = deps?.env ?? process.env;
  const fetchImpl = deps?.fetchImpl ?? fetch;

  if (!key.startsWith(`${X_DRIVER_STORAGE_PREFIX}/`)) {
    // Safety guard: NEVER touch non-x-driver keys (e.g., Auto-Threads media/* keys)!
    return false;
  }

  try {
    if (backend === "R2") {
      if (!isR2Configured(env)) return false;
      const bucket = env.R2_BUCKET_NAME!.trim();
      if (deps?.r2Deleter) {
        await deps.r2Deleter(bucket, key);
      } else {
        const client = createR2Client(env);
        await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
      }
      return true;
    }

    if (backend === "SUPABASE") {
      const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL?.trim().replace(/\/+$/, "");
      const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
      if (!supabaseUrl || !serviceKey) return false;

      const delRes = await fetchImpl(
        `${supabaseUrl}/storage/v1/object/${X_DRIVER_SUPABASE_BUCKET}/${key}`,
        {
          method: "DELETE",
          headers: {
            apikey: serviceKey,
            Authorization: `Bearer ${serviceKey}`,
          },
        }
      );
      return delRes.ok;
    }
  } catch (err: any) {
    console.warn("[mediaStorage] Delete object failed:", key, err?.message || err);
  }
  return false;
}

/**
 * Verifies an already-uploaded object in canonical storage (after direct browser PUT):
 * - Checks actual stored Content-Length against image (5MB) or video (100MB) limit
 * - Downloads first 4KB (Range GET) and validates binary magic bytes match expected MIME
 * - Automatically deletes the invalid object from storage on failure!
 */
export async function verifyUploadedMediaObject(
  params: {
    userId: string;
    xAccountId: string;
    publicUrl: string;
    expectedMimeType: AllowedMediaMimeType;
  },
  deps?: {
    env?: Record<string, string | undefined>;
    fetchImpl?: typeof fetch;
    r2Inspector?: (bucket: string, key: string) => Promise<{ sizeBytes: number; headBytes: Uint8Array }>;
    r2Deleter?: (bucket: string, key: string) => Promise<void>;
  }
): Promise<{
  valid: boolean;
  kind?: MediaKind;
  mimeType?: AllowedMediaMimeType;
  sizeBytes?: number;
  url?: string;
  errorCode?: string;
  errorMessage?: string;
}> {
  const env = deps?.env ?? process.env;
  const fetchImpl = deps?.fetchImpl ?? fetch;

  const ownership = validateOwnedMediaUrls([params.publicUrl], params.userId, params.xAccountId, env);
  if (!ownership.valid || !ownership.refs || ownership.refs.length !== 1) {
    return {
      valid: false,
      errorCode: ownership.errorCode || "MEDIA_OWNERSHIP_MISMATCH",
      errorMessage: ownership.errorMessage || "メディア所有権の検証に失敗しました。",
    };
  }

  const ref = ownership.refs[0];
  if (!ref.key || !ref.backend) {
    return {
      valid: false,
      errorCode: "INVALID_STORAGE_REF",
      errorMessage: "保存先参照が不正です。",
    };
  }

  let sizeBytes = 0;
  let headBytes: Uint8Array;

  try {
    if (ref.backend === "R2" && isR2Configured(env)) {
      const bucket = env.R2_BUCKET_NAME!.trim();
      if (deps?.r2Inspector) {
        const inspected = await deps.r2Inspector(bucket, ref.key);
        sizeBytes = inspected.sizeBytes;
        headBytes = inspected.headBytes;
      } else {
        const client = createR2Client(env);
        const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: ref.key }));
        sizeBytes = Number(head.ContentLength || 0);
        const rangeObj = await client.send(
          new GetObjectCommand({ Bucket: bucket, Key: ref.key, Range: "bytes=0-4095" })
        );
        headBytes = rangeObj.Body ? await rangeObj.Body.transformToByteArray() : new Uint8Array(0);
      }
    } else {
      const headRes = await fetchImpl(ref.url, { method: "HEAD" });
      if (!headRes.ok) {
        return {
          valid: false,
          errorCode: "UPLOADED_OBJECT_NOT_FOUND",
          errorMessage: "アップロードされたファイルがストレージ上で確認できませんでした。",
        };
      }
      sizeBytes = Number(headRes.headers.get("content-length") || 0);
      const getRes = await fetchImpl(ref.url, {
        method: "GET",
        headers: { Range: "bytes=0-4095" },
      });
      if (!getRes.ok && getRes.status !== 206) {
        return {
          valid: false,
          errorCode: "UPLOADED_OBJECT_READ_FAILED",
          errorMessage: "アップロード済みファイルの検査読み込みに失敗しました。",
        };
      }
      headBytes = new Uint8Array(await getRes.arrayBuffer());
      if (sizeBytes === 0) {
        const contentRange = getRes.headers.get("content-range");
        const totalMatch = contentRange?.match(/\/(\d+)$/);
        sizeBytes = totalMatch ? Number(totalMatch[1]) : headBytes.length;
      }
    }
  } catch (err: any) {
    return {
      valid: false,
      errorCode: "STORAGE_VERIFY_ERROR",
      errorMessage: "アップロードファイルの検証中にエラーが発生しました。",
    };
  }

  const detected = detectMediaFromMagicBytes(headBytes);
  if (!detected.valid || !detected.mimeType || !detected.kind) {
    await deleteStorageObjectByKey(ref.key, ref.backend, {
      env,
      fetchImpl,
      r2Deleter: deps?.r2Deleter,
    });
    return {
      valid: false,
      errorCode: detected.errorCode || "INVALID_MEDIA_BINARY",
      errorMessage: detected.errorMessage || "ファイル実体の形式検証に失敗しました。",
    };
  }

  if (detected.mimeType !== params.expectedMimeType) {
    await deleteStorageObjectByKey(ref.key, ref.backend, {
      env,
      fetchImpl,
      r2Deleter: deps?.r2Deleter,
    });
    return {
      valid: false,
      errorCode: "MIME_MAGIC_MISMATCH",
      errorMessage: `ファイルの実際の形式（${detected.mimeType}）が宣言形式（${params.expectedMimeType}）と一致しません。`,
    };
  }

  const maxAllowed =
    detected.kind === "VIDEO" ? MEDIA_LIMITS.VIDEO_MAX_BYTES : MEDIA_LIMITS.IMAGE_MAX_BYTES;
  if (sizeBytes <= 0 || sizeBytes > maxAllowed) {
    await deleteStorageObjectByKey(ref.key, ref.backend, {
      env,
      fetchImpl,
      r2Deleter: deps?.r2Deleter,
    });
    return {
      valid: false,
      errorCode: detected.kind === "VIDEO" ? "VIDEO_SIZE_EXCEEDED" : "IMAGE_SIZE_EXCEEDED",
      errorMessage:
        detected.kind === "VIDEO"
          ? "動画サイズが上限（100MB）を超えています。"
          : "画像サイズが上限（5MB）を超えています。",
    };
  }

  return {
    valid: true,
    kind: detected.kind,
    mimeType: detected.mimeType,
    sizeBytes,
    url: ref.url,
  };
}

/**
 * Deletes a canonical X-Driver storage object ONLY IF no other NormalPostStock
 * (or XAccount.replyMediaUrl) still references it.
 * Fails safe: if DB query fails or reference exists, never deletes the file.
 */
export async function deleteStorageObjectIfUnreferenced(
  params: {
    url: string;
    excludeStockId?: string;
    prisma: Pick<PrismaClient, "normalPostStock" | "xAccount">;
  },
  deps?: {
    env?: Record<string, string | undefined>;
    fetchImpl?: typeof fetch;
    r2Deleter?: (bucket: string, key: string) => Promise<void>;
  }
): Promise<{ deleted: boolean; reason: string }> {
  const env = deps?.env ?? process.env;
  const parsed = parseCanonicalMediaUrl(params.url, env);
  if (!parsed.valid || !parsed.key || !parsed.backend) {
    return { deleted: false, reason: "NOT_CANONICAL_X_DRIVER_URL" };
  }

  try {
    const otherStockRef = await params.prisma.normalPostStock.findFirst({
      where: {
        ...(params.excludeStockId ? { NOT: { id: params.excludeStockId } } : {}),
        OR: [
          { mediaUrls: { contains: parsed.url } },
          { replyMediaUrls: { contains: parsed.url } },
        ],
      },
      select: { id: true },
    });

    if (otherStockRef) {
      return { deleted: false, reason: "REFERENCED_BY_OTHER_STOCK" };
    }

    const accountRef = await params.prisma.xAccount.findFirst({
      where: { replyMediaUrl: { contains: parsed.url } },
      select: { id: true },
    });

    if (accountRef) {
      return { deleted: false, reason: "REFERENCED_BY_ACCOUNT_SETTING" };
    }

    const ok = await deleteStorageObjectByKey(parsed.key, parsed.backend, deps);
    return { deleted: ok, reason: ok ? "DELETED_UNREFERENCED" : "DELETE_SKIPPED_OR_FAILED" };
  } catch (err) {
    // Fail safe: never delete if reference check errored
    return { deleted: false, reason: "REFERENCE_CHECK_ERROR" };
  }
}
