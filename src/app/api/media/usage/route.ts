import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getUserMediaUsageReport } from "@/lib/mediaUsageService";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user || !(session.user as any).id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const userId = String((session.user as any).id);
    const { searchParams } = new URL(req.url);
    const forceRefresh = searchParams.get("refresh") === "1";

    const report = await getUserMediaUsageReport({
      userId,
      forceRefresh,
      prisma,
    });

    return NextResponse.json(report);
  } catch (err: any) {
    console.error("[MEDIA_USAGE_GET_ERROR]", err?.message || err);
    return NextResponse.json(
      { error: "メディア保存容量の集計に失敗しました。" },
      { status: 500 }
    );
  }
}
