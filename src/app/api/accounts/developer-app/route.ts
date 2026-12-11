import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { checkExistingDeveloperApp } from "@/lib/oauthService";

export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user || !(session.user as any).id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const userId = (session.user as any).id;
    const result = await checkExistingDeveloperApp(userId);

    return NextResponse.json(result);
  } catch (error: any) {
    console.error("[Developer App Status Error]", error);
    return NextResponse.json({ error: "Failed to check developer app status" }, { status: 500 });
  }
}
