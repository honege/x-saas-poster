import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { decryptSecret } from "@/lib/crypto";
import {
  fetchOfficialXPostByUrl,
  ingestOfficialXMediaToStorage,
  parseOfficialXPostUrl,
} from "@/lib/xPostImportService";
import { clearMediaUsageCacheForUser } from "@/lib/mediaUsageService";

export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ accountId: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user || !(session.user as any).id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const userId = String((session.user as any).id);
    const { accountId } = await params;

    // Strict ownership check
    const account = await prisma.xAccount.findFirst({
      where: { id: accountId, userId },
      select: {
        id: true,
        userId: true,
        handle: true,
        apiKey: true,
        apiSecret: true,
        accessToken: true,
        accessSecret: true,
        postingApiProvider: true,
      },
    });

    if (!account) {
      return NextResponse.json({ error: "Account not found" }, { status: 404 });
    }

    const body = await req.json().catch(() => null);
    const action = typeof body?.action === "string" ? body.action.trim() : "fetch";

    // ============================================================
    // Action 1: Explicit user-triggered fetch via Official X API v2
    // ============================================================
    if (action === "fetch") {
      const url = typeof body?.url === "string" ? body.url.trim() : "";
      const parsed = parseOfficialXPostUrl(url);
      if (!parsed.valid) {
        return NextResponse.json(
          { error: parsed.errorMessage, errorCode: parsed.errorCode },
          { status: 400 }
        );
      }

      if (!account.apiKey || !account.apiSecret || !account.accessToken || !account.accessSecret) {
        return NextResponse.json(
          {
            error:
              "このアカウントにはX公式APIの認証キーが未設定のためURL取得できません。下の「手動貼り付け」から本文・画像・動画を取り込んでください。",
            errorCode: "OFFICIAL_API_CREDENTIALS_MISSING",
          },
          { status: 400 }
        );
      }

      const preview = await fetchOfficialXPostByUrl({
        url,
        credentials: {
          apiKey: decryptSecret(account.apiKey),
          apiSecret: decryptSecret(account.apiSecret),
          accessToken: decryptSecret(account.accessToken),
          accessSecret: decryptSecret(account.accessSecret),
        },
      });

      if (!preview.success) {
        return NextResponse.json(
          {
            error: preview.errorMessage || "投稿の取得に失敗しました。",
            errorCode: preview.errorCode,
            apiProvider: preview.apiProvider,
            estimatedCostUsd: preview.estimatedCostUsd,
          },
          { status: 400 }
        );
      }

      return NextResponse.json(preview);
    }

    // ============================================================
    // Action 2: SSRF-safe ingest of official X media URL into R2
    // ============================================================
    if (action === "ingest_media") {
      const mediaUrl = typeof body?.mediaUrl === "string" ? body.mediaUrl.trim() : "";
      const expectedKind = body?.expectedKind === "VIDEO" ? "VIDEO" : "IMAGE";

      if (!mediaUrl) {
        return NextResponse.json({ error: "mediaUrl が必要です。" }, { status: 400 });
      }

      const ingested = await ingestOfficialXMediaToStorage({
        mediaUrl,
        expectedKind,
        userId,
        xAccountId: account.id,
      });

      if (!ingested.success || !ingested.url) {
        return NextResponse.json(
          {
            error: ingested.errorMessage || "メディアの取り込みに失敗しました。",
            errorCode: ingested.errorCode,
          },
          { status: 400 }
        );
      }

      clearMediaUsageCacheForUser(userId);
      return NextResponse.json({
        success: true,
        url: ingested.url,
        kind: ingested.kind,
        mimeType: ingested.mimeType,
        sizeBytes: ingested.sizeBytes,
      });
    }

    return NextResponse.json({ error: "Unsupported action" }, { status: 400 });
  } catch (err: any) {
    console.error("[IMPORT_POST_API_ERROR]", err?.message || "Unexpected error");
    return NextResponse.json(
      { error: "投稿取り込み処理中にエラーが発生しました。" },
      { status: 500 }
    );
  }
}
