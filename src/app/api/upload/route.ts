import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import {
  deleteStorageObjectIfUnreferenced,
  detectMediaFromMagicBytes,
  MEDIA_LIMITS,
  normalizeMediaMimeType,
  uploadValidatedBufferToStorage,
  validateOwnedMediaUrls,
} from "@/lib/mediaStorage";
import { clearMediaUsageCacheForUser } from "@/lib/mediaUsageService";

export const dynamic = "force-dynamic";

/**
 * Direct multipart upload endpoint (suitable for small images <= 4MB).
 * Large images (4MB-5MB) and MP4 videos (up to 100MB) should use /api/upload/presigned + /api/upload/verify
 * so binaries never hit Vercel Serverless Function request body limits.
 */
export async function POST(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user || !(session.user as any).id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const userId = String((session.user as any).id);

    const formData = await req.formData();
    const file = formData.get("file") as File | null;
    const xAccountId = String(formData.get("xAccountId") || "").trim();

    if (!file) {
      return NextResponse.json({ error: "ファイルが見つかりません。" }, { status: 400 });
    }

    if (!xAccountId) {
      return NextResponse.json(
        { error: "対象XアカウントID（xAccountId）を指定してください。" },
        { status: 400 }
      );
    }

    const account = await prisma.xAccount.findFirst({
      where: { id: xAccountId, userId },
      select: { id: true, userId: true },
    });

    if (!account) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    if (file.size <= 0) {
      return NextResponse.json({ error: "空のファイルはアップロードできません。" }, { status: 400 });
    }

    if (file.size > MEDIA_LIMITS.SERVER_PROXY_MAX_BYTES) {
      return NextResponse.json(
        {
          error:
            "4MBを超える画像または動画は直接アップロード（/api/upload/presigned）を使用してください。",
          errorCode: "USE_DIRECT_PRESIGNED_UPLOAD",
        },
        { status: 413 }
      );
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    // Server-side binary magic byte check (never trust filename or browser MIME alone)
    const detected = detectMediaFromMagicBytes(buffer);
    if (!detected.valid || !detected.mimeType || !detected.kind) {
      return NextResponse.json(
        {
          error: detected.errorMessage || "許可されていないファイル形式です。",
          errorCode: detected.errorCode,
        },
        { status: 400 }
      );
    }

    const declaredMime = normalizeMediaMimeType(file.type || "");
    if (declaredMime && declaredMime !== detected.mimeType) {
      return NextResponse.json(
        {
          error: `ファイル実体（${detected.mimeType}）と申告MIMEタイプ（${declaredMime}）が一致しません。`,
          errorCode: "MIME_MAGIC_MISMATCH",
        },
        { status: 400 }
      );
    }

    if (detected.kind === "IMAGE" && buffer.length > MEDIA_LIMITS.IMAGE_MAX_BYTES) {
      return NextResponse.json(
        { error: "画像は1枚5MB以下にしてください。", errorCode: "IMAGE_SIZE_EXCEEDED" },
        { status: 400 }
      );
    }

    if (detected.kind === "VIDEO" && buffer.length > MEDIA_LIMITS.VIDEO_MAX_BYTES) {
      return NextResponse.json(
        { error: "動画は100MB以下にしてください。", errorCode: "VIDEO_SIZE_EXCEEDED" },
        { status: 400 }
      );
    }

    const uploadRes = await uploadValidatedBufferToStorage({
      userId,
      xAccountId: account.id,
      buffer,
      mimeType: detected.mimeType,
    });

    if (!uploadRes.success || !uploadRes.publicUrl) {
      const status = uploadRes.errorCode === "STORAGE_NOT_CONFIGURED" ? 503 : 500;
      return NextResponse.json(
        {
          error: uploadRes.errorMessage || "メディアの保存に失敗しました。",
          errorCode: uploadRes.errorCode,
        },
        { status }
      );
    }

    clearMediaUsageCacheForUser(userId);
    return NextResponse.json({
      success: true,
      url: uploadRes.publicUrl,
      key: uploadRes.key,
      kind: detected.kind,
      mimeType: detected.mimeType,
      sizeBytes: buffer.length,
      storageBackend: uploadRes.storageBackend,
    });
  } catch (error: any) {
    console.error("[UPLOAD_POST_ERROR]", error?.message || "Unexpected error");
    return NextResponse.json(
      { error: "ファイルアップロード処理に失敗しました。" },
      { status: 500 }
    );
  }
}

/**
 * Authenticated cleanup for newly uploaded, unsaved attachments (e.g. when user clicks cancel/remove).
 * Strictly enforces:
 * - Logged-in session & xAccount ownership
 * - Canonical X-Driver path x-driver/{userId}/{xAccountId}/... (never touches Auto-Threads media/)
 * - Zero reference in NormalPostStock, XAccount.replyMediaUrl, or active PostJob
 */
export async function DELETE(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user || !(session.user as any).id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const userId = String((session.user as any).id);

    const body = await req.json().catch(() => null);
    const xAccountId = typeof body?.xAccountId === "string" ? body.xAccountId.trim() : "";
    const url = typeof body?.url === "string" ? body.url.trim() : "";

    if (!xAccountId || !url) {
      return NextResponse.json({ error: "xAccountId と url が必要です。" }, { status: 400 });
    }

    const account = await prisma.xAccount.findFirst({
      where: { id: xAccountId, userId },
      select: { id: true },
    });
    if (!account) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const ownership = validateOwnedMediaUrls([url], userId, account.id);
    if (!ownership.valid) {
      return NextResponse.json(
        { error: ownership.errorMessage || "所有権エラー", errorCode: ownership.errorCode },
        { status: 403 }
      );
    }

    // Protect any file referenced by an active PENDING / PROCESSING PostJob
    const activeJobs = await prisma.postJob.findMany({
      where: {
        xAccountId: account.id,
        status: { in: ["PENDING", "PROCESSING"] },
      },
      select: { payload: true },
    });
    const usedInJob = activeJobs.some((j) => {
      const p = (j.payload as any) || {};
      const mUrls: string[] = Array.isArray(p.mediaUrls) ? p.mediaUrls : [];
      const rmUrls: string[] = Array.isArray(p.replyMediaUrls) ? p.replyMediaUrls : [];
      return mUrls.includes(url) || rmUrls.includes(url);
    });
    if (usedInJob) {
      return NextResponse.json({ success: true, deleted: false, reason: "REFERENCED_BY_ACTIVE_JOB" });
    }

    const delRes = await deleteStorageObjectIfUnreferenced({
      url,
      prisma,
    });
    if (delRes.deleted) {
      clearMediaUsageCacheForUser(userId);
    }

    return NextResponse.json({
      success: true,
      deleted: delRes.deleted,
      reason: delRes.reason,
    });
  } catch (err: any) {
    console.error("[UPLOAD_DELETE_ERROR]", err?.message || err);
    return NextResponse.json({ error: "ファイル整理に失敗しました。" }, { status: 500 });
  }
}
