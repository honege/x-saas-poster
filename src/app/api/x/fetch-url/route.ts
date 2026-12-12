import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { fetchXPost } from "@/lib/xEngine";

export const dynamic = "force-dynamic";

/**
 * Ported from Auto-Threads `/api/x/fetch-url`.
 * Adapted to X-Driver NextAuth session authentication.
 * Uses Auto-Threads `xEngine` (FixTweet -> VxTwitter) — $0 API cost, ZERO paid X API fallback.
 */
export async function POST(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user || !(session.user as any).id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json().catch(() => null);
    const url = typeof body?.url === "string" ? body.url.trim() : "";
    if (!url) {
      return NextResponse.json(
        { error: "X (Twitter) 投稿のURLを入力してください。" },
        { status: 400 }
      );
    }

    // Call ported Auto-Threads XEngine (ZERO paid X Official API fallback)
    const result = await fetchXPost(url);
    if (!result.success || !result.data) {
      return NextResponse.json(
        { error: "投稿データの取得に失敗しました。" },
        { status: 404 }
      );
    }

    const data = result.data;

    const mediaItemsList = (data.media || []).map((item, idx) => ({
      type: (item.type === "video" || item.type === "gif" ? "video" : "image") as
        | "image"
        | "video",
      url: item.url,
      previewUrl: item.previewUrl,
      order: idx,
      isGif: item.type === "gif",
      durationSeconds:
        typeof item.durationMs === "number" ? Math.ceil(item.durationMs / 1000) : undefined,
    }));

    const mediaUrls = mediaItemsList.map((item) => item.url);

    return NextResponse.json({
      success: true,
      providerUsed: result.providerUsed,
      estimatedCostUsd: 0,
      post: {
        text: data.text || "",
        mediaUrl: mediaUrls.join(","),
        mediaUrls,
        mediaItems: mediaItemsList,
        authorName: data.author?.username || "",
        originalUrl: data.canonicalUrl,
        postId: data.postId,
        platform: "x",
      },
    });
  } catch (err: any) {
    console.error("[X_FETCH_URL_ERROR]", err?.code || "ERROR", err?.message || err);
    const status =
      err?.code === "INVALID_DOMAIN" ||
      err?.code === "INVALID_INPUT" ||
      err?.code === "INVALID_POST_ID" ||
      err?.code === "URL_PARSE_ERROR"
        ? 400
        : err?.code === "POST_NOT_FOUND"
          ? 404
          : 500;
    return NextResponse.json(
      {
        error: err?.message || "X投稿の取得処理中にエラーが発生しました。",
        errorCode: err?.code || "FETCH_FAILED",
      },
      { status }
    );
  }
}
