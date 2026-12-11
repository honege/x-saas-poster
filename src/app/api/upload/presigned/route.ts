import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  createDirectUploadTarget,
  validateUploadRequestMetadata,
  MEDIA_LIMITS,
} from "@/lib/mediaStorage";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user || !(session.user as any).id) {
      return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });
    }
    const userId = String((session.user as any).id);

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
    }

    const xAccountId = typeof body.xAccountId === "string" ? body.xAccountId.trim() : "";
    const contentType = typeof body.contentType === "string" ? body.contentType.trim() : "";
    const fileSize = Number(body.fileSize);
    const durationSeconds =
      body.durationSeconds !== undefined && body.durationSeconds !== null
        ? Number(body.durationSeconds)
        : null;
    const existingMediaUrls = Array.isArray(body.existingMediaUrls)
      ? body.existingMediaUrls.map((u: unknown) => String(u || "").trim()).filter(Boolean)
      : [];

    if (!xAccountId) {
      return NextResponse.json({ error: "対象XアカウントIDが必要です。" }, { status: 400 });
    }

    // Strict ownership verification before issuing any signed URL
    const account = await prisma.xAccount.findFirst({
      where: { id: xAccountId, userId },
      select: { id: true, userId: true },
    });

    if (!account) {
      return NextResponse.json(
        { error: "対象アカウントが見つからないか、アクセス権限がありません。" },
        { status: 403 }
      );
    }

    const metaCheck = validateUploadRequestMetadata({
      mimeType: contentType,
      fileSize,
      durationSeconds,
      existingMediaUrls,
    });

    if (!metaCheck.valid || !metaCheck.normalizedMime) {
      return NextResponse.json(
        {
          error: metaCheck.errorMessage || "ファイル制限に違反しています。",
          errorCode: metaCheck.errorCode,
        },
        { status: 400 }
      );
    }

    // Enforce duration requirement explicitly for videos when provided or check server limits
    if (
      metaCheck.kind === "VIDEO" &&
      durationSeconds !== null &&
      durationSeconds > MEDIA_LIMITS.VIDEO_MAX_DURATION_SECONDS
    ) {
      return NextResponse.json(
        {
          error: `動画の長さは${MEDIA_LIMITS.VIDEO_MAX_DURATION_SECONDS}秒以下にしてください。`,
          errorCode: "VIDEO_DURATION_EXCEEDED",
        },
        { status: 400 }
      );
    }

    const target = await createDirectUploadTarget({
      userId,
      xAccountId: account.id,
      mimeType: metaCheck.normalizedMime,
      fileSize,
      durationSeconds,
    });

    if (!target.success) {
      const status = target.errorCode === "STORAGE_NOT_CONFIGURED" ? 503 : 500;
      return NextResponse.json(
        {
          error: target.errorMessage || "署名付きアップロードURLの発行に失敗しました。",
          errorCode: target.errorCode,
        },
        { status }
      );
    }

    return NextResponse.json({
      success: true,
      storageBackend: target.storageBackend,
      uploadUrl: target.uploadUrl,
      method: target.method,
      headers: target.headers,
      key: target.key,
      publicUrl: target.publicUrl,
      expiresInSeconds: target.expiresInSeconds,
      normalizedMime: metaCheck.normalizedMime,
      kind: metaCheck.kind,
    });
  } catch (err: any) {
    console.error("[UPLOAD_PRESIGNED_ERROR]", err?.message || "Unexpected error");
    return NextResponse.json(
      { error: "アップロード準備中にサーバーエラーが発生しました。" },
      { status: 500 }
    );
  }
}
