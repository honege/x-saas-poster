import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  fetchImportedPostFree,
  fetchValidatedExternalMediaBuffer,
  ingestExternalMediaToStorage,
  PROXY_MEDIA_MAX_BYTES,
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
      },
    });

    if (!account) {
      return NextResponse.json({ error: "Account not found" }, { status: 404 });
    }

    const body = await req.json().catch(() => null);
    const action = typeof body?.action === "string" ? body.action.trim() : "fetch";

    // ============================================================
    // Action 1: Auto-Threads ported FREE fetch (X & Threads)
    // ZERO paid X Official API calls and ZERO automatic fallback!
    // ============================================================
    if (action === "fetch") {
      const url = typeof body?.url === "string" ? body.url.trim() : "";
      const platform =
        body?.platform === "x" || body?.platform === "threads" ? body.platform : "auto";

      if (!url) {
        return NextResponse.json(
          { error: "X または Threads の投稿URLを入力してください。", errorCode: "EMPTY_URL" },
          { status: 400 }
        );
      }

      const preview = await fetchImportedPostFree({ url, platform });
      if (!preview.success) {
        return NextResponse.json(
          {
            error: preview.errorMessage || "投稿の取得に失敗しました。",
            errorCode: preview.errorCode,
            apiProvider: preview.apiProvider,
            estimatedCostUsd: 0,
          },
          { status: 400 }
        );
      }

      return NextResponse.json(preview);
    }

    // ============================================================
    // Action 2: SSRF-safe ingest of X/Threads CDN media into X-Driver R2
    // Path strictly isolated to `x-driver/{userId}/{xAccountId}/{UUID}.{ext}`
    // ============================================================
    if (action === "ingest_media") {
      const mediaUrl = typeof body?.mediaUrl === "string" ? body.mediaUrl.trim() : "";
      const expectedKind = body?.expectedKind === "VIDEO" ? "VIDEO" : "IMAGE";

      if (!mediaUrl) {
        return NextResponse.json({ error: "mediaUrl が必要です。" }, { status: 400 });
      }

      const ingested = await ingestExternalMediaToStorage({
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

    // ============================================================
    // Action 3: CORS-safe authenticated media relay for clipboard copy / save
    // Strictly allowlisted X/Threads CDN hosts, max 4MB, magic-byte checked
    // ============================================================
    if (action === "proxy_media") {
      const mediaUrl = typeof body?.mediaUrl === "string" ? body.mediaUrl.trim() : "";
      const expectedKind =
        body?.expectedKind === "VIDEO"
          ? "VIDEO"
          : body?.expectedKind === "IMAGE"
            ? "IMAGE"
            : undefined;

      if (!mediaUrl) {
        return NextResponse.json({ error: "mediaUrl が必要です。" }, { status: 400 });
      }

      const dl = await fetchValidatedExternalMediaBuffer({
        mediaUrl,
        expectedKind,
        maxBytes: PROXY_MEDIA_MAX_BYTES,
      });

      if (!dl.success || !dl.buffer || !dl.mimeType) {
        return NextResponse.json(
          {
            error: dl.errorMessage || "メディアの取得に失敗しました。",
            errorCode: dl.errorCode,
          },
          { status: 400 }
        );
      }

      return new NextResponse(new Uint8Array(dl.buffer), {
        status: 200,
        headers: {
          "Content-Type": dl.mimeType,
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
        },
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
