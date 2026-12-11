import { encryptSecret, decryptSecret } from "./crypto";

export const OAUTH_COOKIE_NAME = "x_driver_oauth_state";
export const OAUTH_STATE_MAX_AGE_SECONDS = 600; // 10 minutes

export interface OAuthStateData {
  userId: string;
  oauthToken: string;
  oauthTokenSecret: string;
  apiKey: string;
  apiSecret: string;
  csrfState: string;
  expiresAt: number;
}

/**
 * Serializes and encrypts OAuth 1.0a state data into an AES-256-GCM encrypted string
 * suitable for setting in a secure httpOnly cookie.
 */
export function createOAuthStateCookie(stateData: OAuthStateData): string {
  if (!stateData.userId || !stateData.oauthToken || !stateData.oauthTokenSecret || !stateData.apiKey || !stateData.apiSecret) {
    throw new Error("Invalid OAuthStateData: Missing required fields");
  }

  const payload = JSON.stringify(stateData);
  return encryptSecret(payload);
}

/**
 * Decrypts and validates an OAuth state cookie value.
 * Returns null if the cookie is missing, corrupted, tampered with, or expired.
 */
export function parseAndVerifyOAuthStateCookie(cookieValue?: string | null): OAuthStateData | null {
  if (!cookieValue || typeof cookieValue !== "string" || cookieValue.trim() === "") {
    return null;
  }

  try {
    const decrypted = decryptSecret(cookieValue.trim());
    const parsed = JSON.parse(decrypted) as OAuthStateData;

    // Validate structural fields
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof parsed.userId !== "string" ||
      typeof parsed.oauthToken !== "string" ||
      typeof parsed.oauthTokenSecret !== "string" ||
      typeof parsed.apiKey !== "string" ||
      typeof parsed.apiSecret !== "string" ||
      typeof parsed.csrfState !== "string" ||
      typeof parsed.expiresAt !== "number"
    ) {
      return null;
    }

    // Check expiration
    if (Date.now() > parsed.expiresAt) {
      return null;
    }

    return parsed;
  } catch (error) {
    // If decryption or JSON parsing fails (e.g. wrong key, corrupted, tampered), return null safely
    return null;
  }
}
