import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { initiateOAuthFlow, OAuthError } from "@/lib/oauthService";
import { createOAuthStateCookie, OAUTH_COOKIE_NAME, OAUTH_STATE_MAX_AGE_SECONDS } from "@/lib/oauthSession";

export async function POST(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user || !(session.user as any).id) {
      return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });
    }

    const userId = (session.user as any).id;
    const body = await req.json().catch(() => ({}));
    const { apiKey, apiSecret, useExistingApp } = body;

    // Resolve base URL for callback
    let baseUrl = process.env.NEXTAUTH_URL;
    if (!baseUrl) {
      const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
      const proto = req.headers.get("x-forwarded-proto") || "http";
      if (host) {
        baseUrl = `${proto}://${host}`;
      } else {
        baseUrl = "http://localhost:3000";
      }
    }
    // Clean trailing slash
    baseUrl = baseUrl.replace(/\/+$/, "");
    const callbackUrl = `${baseUrl}/api/auth/x/callback`;

    const { url, stateData } = await initiateOAuthFlow({
      userId,
      apiKey,
      apiSecret,
      useExistingApp: Boolean(useExistingApp),
      callbackUrl,
    });

    const encryptedStateCookie = createOAuthStateCookie(stateData);

    const response = NextResponse.json({ url });
    response.cookies.set(OAUTH_COOKIE_NAME, encryptedStateCookie, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: OAUTH_STATE_MAX_AGE_SECONDS,
    });

    return response;
  } catch (error: any) {
    console.error("[OAuth Request Error]", error);
    if (error instanceof OAuthError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 400 });
    }
    return NextResponse.json(
      { error: error?.message || "OAuth認可の開始に失敗しました。" },
      { status: 500 }
    );
  }
}
