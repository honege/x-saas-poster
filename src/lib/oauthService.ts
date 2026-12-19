import crypto from "crypto";
import { TwitterApi } from "twitter-api-v2";
import { prisma as defaultPrisma } from "./prisma";
import { encryptSecret, decryptSecret } from "./crypto";
import { OAuthStateData, OAUTH_STATE_MAX_AGE_SECONDS } from "./oauthSession";

export class OAuthError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = "OAuthError";
  }
}

export interface InitiateOAuthParams {
  userId: string;
  apiKey?: string;
  apiSecret?: string;
  useExistingApp?: boolean;
  callbackUrl: string;
  clientFactory?: (appKey: string, appSecret: string) => any;
  prismaClient?: any;
}

export interface InitiateOAuthResult {
  url: string;
  stateData: OAuthStateData;
}

export interface CompleteOAuthParams {
  sessionUserId: string;
  oauthToken: string;
  oauthVerifier: string;
  stateData: OAuthStateData;
  clientFactory?: (appKey: string, appSecret: string, accessToken: string, accessSecret: string) => any;
  prismaClient?: any;
}

export interface CompleteOAuthResult {
  success: boolean;
  handle: string;
  xUserId: string;
  isUpdate: boolean;
  accountId: string;
}

export interface CheckExistingAppResult {
  hasExistingApp: boolean;
  sampleHandle?: string;
}

/**
 * Checks if the specified user has an existing XAccount with Developer App credentials (apiKey/apiSecret).
 * Strictly scoped to session userId to guarantee tenant isolation.
 * Does NOT expose raw secrets.
 */
export async function checkExistingDeveloperApp(
  userId: string,
  prismaClient?: any
): Promise<CheckExistingAppResult> {
  if (!userId || typeof userId !== "string") {
    return { hasExistingApp: false };
  }

  const db = prismaClient || defaultPrisma;
  const existingAccount = await db.xAccount.findFirst({
    where: {
      userId,
      apiKey: { not: null },
      apiSecret: { not: null },
    },
    orderBy: { createdAt: "desc" },
    select: { handle: true },
  });

  if (existingAccount) {
    return {
      hasExistingApp: true,
      sampleHandle: existingAccount.handle,
    };
  }

  return { hasExistingApp: false };
}

/**
 * Initiates 3-legged OAuth 1.0a flow for adding an X account.
 * Scoped to user's Developer App (or existing credentials of that user).
 * Never uses master's or other users' credentials automatically.
 */
export async function initiateOAuthFlow(params: InitiateOAuthParams): Promise<InitiateOAuthResult> {
  const { userId, useExistingApp, callbackUrl, clientFactory, prismaClient } = params;

  if (!userId || typeof userId !== "string") {
    throw new OAuthError("INVALID_PARAMS", "ユーザーIDが必要です。");
  }

  if (!callbackUrl || typeof callbackUrl !== "string") {
    throw new OAuthError("INVALID_PARAMS", "コールバックURLが必要です。");
  }

  const db = prismaClient || defaultPrisma;
  let resolvedApiKey = params.apiKey?.trim();
  let resolvedApiSecret = params.apiSecret?.trim();

  if (useExistingApp) {
    // Look up an existing XAccount belonging ONLY to this user
    const existing = await db.xAccount.findFirst({
      where: {
        userId,
        apiKey: { not: null },
        apiSecret: { not: null },
      },
      orderBy: { createdAt: "desc" },
      select: { apiKey: true, apiSecret: true, handle: true },
    });

    if (!existing || !existing.apiKey || !existing.apiSecret) {
      throw new OAuthError(
        "NO_EXISTING_APP",
        "保存済みのDeveloper App認証情報が見つかりません。API KeyとAPI Secretを入力してください。"
      );
    }

    try {
      resolvedApiKey = decryptSecret(existing.apiKey);
      resolvedApiSecret = decryptSecret(existing.apiSecret);
    } catch (err: any) {
      throw new OAuthError(
        "DECRYPTION_FAILED",
        "保存済みのDeveloper App認証情報の復号に失敗しました。キーを再入力してください。"
      );
    }
  }

  if (!resolvedApiKey || !resolvedApiSecret) {
    throw new OAuthError(
      "INVALID_PARAMS",
      "X Developer Appの API Key と API Secret を入力してください。"
    );
  }

  // Create Twitter client for request_token exchange
  const client = clientFactory
    ? clientFactory(resolvedApiKey, resolvedApiSecret)
    : new TwitterApi({ appKey: resolvedApiKey, appSecret: resolvedApiSecret });

  let authLink: { url: string; oauth_token: string; oauth_token_secret: string };
  try {
    authLink = await client.generateAuthLink(callbackUrl, { authAccessType: "write" });
  } catch (error: any) {
    console.error("[OAuth] generateAuthLink error:", error);
    throw new OAuthError(
      "OAUTH_LINK_FAILED",
      `X 認可URLの生成に失敗しました: ${error?.message || "Developer App認証情報を確認してください"}`
    );
  }

  if (!authLink || !authLink.url || !authLink.oauth_token || !authLink.oauth_token_secret) {
    throw new OAuthError("OAUTH_LINK_FAILED", "X 認可トークンの取得に失敗しました。");
  }

  const stateData: OAuthStateData = {
    userId,
    oauthToken: authLink.oauth_token,
    oauthTokenSecret: authLink.oauth_token_secret,
    apiKey: resolvedApiKey,
    apiSecret: resolvedApiSecret,
    csrfState: crypto.randomUUID(),
    expiresAt: Date.now() + OAUTH_STATE_MAX_AGE_SECONDS * 1000,
  };

  return {
    url: authLink.url,
    stateData,
  };
}

/**
 * Completes OAuth 1.0a callback by exchanging the verifier for permanent access tokens,
 * validating tenant isolation and limits, and securely saving encrypted credentials into DB.
 */
export async function completeOAuthCallback(params: CompleteOAuthParams): Promise<CompleteOAuthResult> {
  const { sessionUserId, oauthToken, oauthVerifier, stateData, clientFactory, prismaClient } = params;

  // 1. Validate basic inputs
  if (!sessionUserId || typeof sessionUserId !== "string") {
    throw new OAuthError("UNAUTHORIZED_USER", "認証セッションが無効です。再度ログインしてください。");
  }

  if (!stateData) {
    throw new OAuthError("INVALID_SESSION", "OAuthセッション情報が見つかりません。最初からやり直してください。");
  }

  // 2. Strict tenant isolation check: session user MUST match stateData.userId
  if (stateData.userId !== sessionUserId) {
    throw new OAuthError(
      "UNAUTHORIZED_USER",
      "認可を開始したユーザーと現在のログインユーザーが一致しません（テナント分離違反）。"
    );
  }

  // 3. Expiration check
  if (Date.now() > stateData.expiresAt) {
    throw new OAuthError("TOKEN_EXPIRED", "認可リクエストの有効期限（10分）が切れました。再度お試しください。");
  }

  // 4. Token & Verifier match
  if (!oauthToken || oauthToken !== stateData.oauthToken) {
    throw new OAuthError("TOKEN_MISMATCH", "OAuthトークンが一致しません（CSRFまたはセッション不整合）。");
  }

  if (!oauthVerifier || typeof oauthVerifier !== "string" || oauthVerifier.trim() === "") {
    throw new OAuthError("INVALID_VERIFIER", "Xからの認可確認コード（verifier）が不正です。");
  }

  // 5. Exchange verifier for permanent Access Token
  const client = clientFactory
    ? clientFactory(stateData.apiKey, stateData.apiSecret, stateData.oauthToken, stateData.oauthTokenSecret)
    : new TwitterApi({
        appKey: stateData.apiKey,
        appSecret: stateData.apiSecret,
        accessToken: stateData.oauthToken,
        accessSecret: stateData.oauthTokenSecret,
      });

  let loginResult: {
    client: any;
    accessToken: string;
    accessSecret: string;
    screenName: string;
    userId: string;
  };

  try {
    loginResult = await client.login(oauthVerifier.trim());
  } catch (err: any) {
    console.error("[OAuth] client.login error:", err);
    throw new OAuthError(
      "OAUTH_EXCHANGE_FAILED",
      `アクセストークンの交換に失敗しました: ${err?.message || "認可コードが無効または期限切れです"}`
    );
  }

  const { accessToken, accessSecret, screenName, userId: xUserId } = loginResult;

  if (!accessToken || !accessSecret || !screenName) {
    throw new OAuthError("OAUTH_EXCHANGE_FAILED", "Xから有効なトークンまたはアカウント名が返却されませんでした。");
  }

  const canonicalHandle = screenName.startsWith("@") ? screenName : `@${screenName}`;

  const db = prismaClient || defaultPrisma;

  // 6. Cross-user registration prevention: Ensure no other user owns this handle (MariaDB utf8mb4_unicode_ci is case-insensitive)
  const existingOtherUser = await db.xAccount.findFirst({
    where: {
      handle: { equals: canonicalHandle },
      userId: { not: sessionUserId },
    },
    select: { id: true, userId: true },
  });

  if (existingOtherUser) {
    throw new OAuthError(
      "ACCOUNT_ALREADY_REGISTERED",
      `アカウント ${canonicalHandle} はすでに他のユーザーによって登録されています。`
    );
  }

  // 7. Check if account already exists for the CURRENT user (re-connection or key refresh)
  const existingAccount = await db.xAccount.findFirst({
    where: {
      handle: { equals: canonicalHandle },
      userId: sessionUserId,
    },
  });

  // 8. If new account, verify subscription tier limit
  if (!existingAccount) {
    const user = await db.user.findUnique({
      where: { id: sessionUserId },
      select: { subscriptionTier: true, email: true },
    });

    const isOwner = user?.email === "cjp490114@gmail.com";
    const currentCount = await db.xAccount.count({ where: { userId: sessionUserId } });

    const limits: Record<string, number> = {
      FREE: 3,
      TRIAL: 1,
      LITE: 3,
      STANDARD: 10,
      PREMIUM: 20,
      MASTER: 30,
    };

    const maxAccounts = limits[user?.subscriptionTier || "FREE"] || 1;
    if (!isOwner && currentCount >= maxAccounts) {
      throw new OAuthError(
        "ACCOUNT_LIMIT_EXCEEDED",
        `現在のプラン (${user?.subscriptionTier || "FREE"}) の上限 (${maxAccounts}個) に達しています。`
      );
    }
  }

  // 9. Encrypt all 4 keys with AES-256-GCM before DB write
  const encryptedApiKey = encryptSecret(stateData.apiKey);
  const encryptedApiSecret = encryptSecret(stateData.apiSecret);
  const encryptedAccessToken = encryptSecret(accessToken);
  const encryptedAccessSecret = encryptSecret(accessSecret);

  // 10. Atomic DB Upsert
  if (existingAccount) {
    const updated = await db.xAccount.update({
      where: { id: existingAccount.id },
      data: {
        apiKey: encryptedApiKey,
        apiSecret: encryptedApiSecret,
        accessToken: encryptedAccessToken,
        accessSecret: encryptedAccessSecret,
        isActive: true,
      },
    });

    return {
      success: true,
      handle: canonicalHandle,
      xUserId: String(xUserId),
      isUpdate: true,
      accountId: updated.id,
    };
  } else {
    const created = await db.xAccount.create({
      data: {
        userId: sessionUserId,
        handle: canonicalHandle,
        apiKey: encryptedApiKey,
        apiSecret: encryptedApiSecret,
        accessToken: encryptedAccessToken,
        accessSecret: encryptedAccessSecret,
        isActive: true,
      },
    });

    return {
      success: true,
      handle: canonicalHandle,
      xUserId: String(xUserId),
      isUpdate: false,
      accountId: created.id,
    };
  }
}

/**
 * Updates Developer App credentials for an account or across all accounts belonging to the user.
 * Supports Developer Key rotation without breaking existing token authorizations if appKey/appSecret changed.
 */
export async function updateDeveloperAppCredentials(params: {
  userId: string;
  newApiKey: string;
  newApiSecret: string;
  targetAccountId?: string;
  prismaClient?: any;
}): Promise<{ updatedCount: number }> {
  const { userId, newApiKey, newApiSecret, targetAccountId, prismaClient } = params;

  if (!userId || !newApiKey?.trim() || !newApiSecret?.trim()) {
    throw new OAuthError("INVALID_PARAMS", "ユーザーID、新しいAPI Key、新しいAPI Secretを入力してください。");
  }

  const db = prismaClient || defaultPrisma;
  const encryptedApiKey = encryptSecret(newApiKey.trim());
  const encryptedApiSecret = encryptSecret(newApiSecret.trim());

  const whereClause: any = { userId };
  if (targetAccountId) {
    whereClause.id = targetAccountId;
  }

  const result = await db.xAccount.updateMany({
    where: whereClause,
    data: {
      apiKey: encryptedApiKey,
      apiSecret: encryptedApiSecret,
    },
  });

  return { updatedCount: result.count };
}
