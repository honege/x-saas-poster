import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { completeOAuthCallback, OAuthError } from "@/lib/oauthService";
import { parseAndVerifyOAuthStateCookie, OAUTH_COOKIE_NAME } from "@/lib/oauthSession";

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const searchParams = url.searchParams;

  const denied = searchParams.get("denied");
  const oauthToken = searchParams.get("oauth_token");
  const oauthVerifier = searchParams.get("oauth_verifier");

  // Helper to create redirect response with state cookie cleared (one-time use)
  const createRedirectWithClearedCookie = (targetPath: string) => {
    const redirectUrl = new URL(targetPath, req.url);
    const response = NextResponse.redirect(redirectUrl);
    response.cookies.delete(OAUTH_COOKIE_NAME);
    return response;
  };

  // 1. Handle user rejection / cancellation on X
  if (denied) {
    return createRedirectWithClearedCookie("/dashboard/add-account?oauth_error=user_denied&message=X側で認可がキャンセルされました。");
  }

  // 2. Validate required callback parameters
  if (!oauthToken || !oauthVerifier) {
    return createRedirectWithClearedCookie("/dashboard/add-account?oauth_error=invalid_callback&message=Xからの認可レスポンスが不正です。");
  }

  // 3. Read and verify encrypted state cookie
  const stateCookie = req.cookies.get(OAUTH_COOKIE_NAME)?.value;
  const stateData = parseAndVerifyOAuthStateCookie(stateCookie);

  if (!stateData) {
    return createRedirectWithClearedCookie("/dashboard/add-account?oauth_error=invalid_session&message=認可セッションが見つからないか有効期限が切れています。もう一度お試しください。");
  }

  // 4. Verify logged-in session user
  const session = await getServerSession(authOptions);
  if (!session || !session.user || !(session.user as any).id) {
    return createRedirectWithClearedCookie("/login?callbackUrl=/dashboard/add-account");
  }

  const sessionUserId = (session.user as any).id;

  try {
    const result = await completeOAuthCallback({
      sessionUserId,
      oauthToken,
      oauthVerifier,
      stateData,
    });

    const successMessage = result.isUpdate
      ? `${result.handle} の認証情報を更新しました。`
      : `${result.handle} を新しく連携しました。`;

    return createRedirectWithClearedCookie(
      `/dashboard?oauth_success=true&handle=${encodeURIComponent(result.handle)}&message=${encodeURIComponent(successMessage)}`
    );
  } catch (error: any) {
    console.error("[OAuth Callback Error]", error);
    const errorCode = error instanceof OAuthError ? error.code : "OAUTH_FAILED";
    const errorMessage = error?.message || "OAuth連携処理中にエラーが発生しました。";

    return createRedirectWithClearedCookie(
      `/dashboard/add-account?oauth_error=${encodeURIComponent(errorCode)}&message=${encodeURIComponent(errorMessage)}`
    );
  }
}
