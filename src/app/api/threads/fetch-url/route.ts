import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { fetchThreadsPost } from "@/lib/threadsEngine";

export const dynamic = "force-dynamic";

/**
 * Ported from Auto-Threads `/api/threads/fetch-url`.
 * Adapted to X-Driver NextAuth session authentication.
 * Uses Auto-Threads `threadsEngine` (pure Node.js HTML/JSON extraction) — $0 API cost.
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
        { error: "Threads投稿のURLを入力してください。" },
        { status: 400 }
      );
    }

    // Call ported Auto-Threads ThreadKeep engine (ZERO paid API)
    const result = await fetchThreadsPost(url);
    if (!result.success || !result.data) {
      return NextResponse.json(
        { error: "投稿データの取得に失敗しました。" },
        { status: 404 }
      );
    }

    const data = result.data;
    const mediaUrls = data.mediaItems.map((item) => item.url);
    const mediaUrl = mediaUrls.join(",");

    return NextResponse.json({
      success: true,
      estimatedCostUsd: 0,
      post: {
        text: data.text || "",
        mediaUrl,
        mediaUrls,
        mediaItems: data.mediaItems,
        authorName: data.username.replace(/^@/, ""),
        originalUrl: data.canonicalUrl || data.originalUrl,
        shortcode: data.shortcode,
        fetchedAt: data.fetchedAt,
        platform: "threads",
      },
    });
  } catch (err: any) {
    console.error("[THREADS_FETCH_URL_ERROR]", err?.message || err);
    const msg = String(err?.message || "取得処理中にエラーが発生しました。");
    const status = msg.startsWith("URL_INVALID")
      ? 400
      : msg.startsWith("POST_NOT_FOUND")
        ? 404
        : 500;
    return NextResponse.json({ error: msg }, { status });
  }
}
