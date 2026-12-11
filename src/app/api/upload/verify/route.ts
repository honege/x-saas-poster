import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  normalizeMediaMimeType,
  verifyUploadedMediaObject,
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
    const publicUrl = typeof body.publicUrl === "string" ? body.publicUrl.trim() : "";
    const expectedMime = normalizeMediaMimeType(String(body.contentType || ""));

    if (!xAccountId || !publicUrl || !expectedMime) {
      return NextResponse.json(
        { error: "検証パラメータ（xAccountId / publicUrl / contentType）が不足しています。" },
        { status: 400 }
      );
    }

    const account = await prisma.xAccount.findFirst({
      where: { id: xAccountId, userId },
      select: { id: true },
    });

    if (!account) {
      return NextResponse.json({ error: "アカウントアクセス権限がありません。" }, { status: 403 });
    }

    const verification = await verifyUploadedMediaObject({
      userId,
      xAccountId: account.id,
      publicUrl,
      expectedMimeType: expectedMime,
    });

    if (!verification.valid) {
      return NextResponse.json(
        {
          error: verification.errorMessage || "ファイル実体の検証に失敗しました。",
          errorCode: verification.errorCode,
        },
        { status: 400 }
      );
    }

    return NextResponse.json({
      success: true,
      url: verification.url,
      kind: verification.kind,
      mimeType: verification.mimeType,
      sizeBytes: verification.sizeBytes,
    });
  } catch (err: any) {
    console.error("[UPLOAD_VERIFY_ERROR]", err?.message || "Unexpected error");
    return NextResponse.json(
      { error: "アップロードファイルの検証中にエラーが発生しました。" },
      { status: 500 }
    );
  }
}
