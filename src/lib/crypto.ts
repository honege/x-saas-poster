import crypto from "crypto";

export const PRIMARY_ENCRYPTION_KEY_VAR = "BYOK_ENCRYPTION_KEY";
export const FALLBACK_ENCRYPTION_KEY_VAR = "ENCRYPTION_KEY";

export class DecryptionError extends Error {
  constructor(message: string, public readonly code: string = "DECRYPTION_FAILED") {
    super(message);
    this.name = "DecryptionError";
  }
}

/**
 * Derives a 32-byte key from environment secret for AES-256-GCM.
 * Prioritizes BYOK_ENCRYPTION_KEY, with fallback to ENCRYPTION_KEY and NEXTAUTH_SECRET.
 */
export function getMasterKey(customSecret?: string): Buffer {
  const rawSecret =
    customSecret ||
    process.env.BYOK_ENCRYPTION_KEY ||
    process.env.ENCRYPTION_KEY ||
    process.env.NEXTAUTH_SECRET;
  const secret = typeof rawSecret === "string" ? rawSecret.trim() : "";

  if (!secret) {
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        `CRITICAL_SECURITY_HALT: Neither ${PRIMARY_ENCRYPTION_KEY_VAR} nor ${FALLBACK_ENCRYPTION_KEY_VAR} is configured in production environment. Halting to prevent unencrypted operations.`
      );
    }
    // Safe deterministic development fallback for local non-prod testing only
    return crypto.createHash("sha256").update("xdriver_dev_encryption_key_salt_32b").digest();
  }

  return crypto.createHash("sha256").update(secret).digest();
}

/**
 * Generates a cryptographically secure 32-byte hex string suitable for BYOK_ENCRYPTION_KEY.
 */
export function generateEncryptionKey(): string {
  return crypto.randomBytes(32).toString("hex");
}

const PREFIX = "enc:v1:";

/**
 * Encrypts a sensitive BYOK string using AES-256-GCM.
 * Output format: enc:v1:<iv_hex>:<tag_hex>:<cipher_hex>
 */
export function encryptSecret(plainText: string, customKeySecret?: string): string {
  if (!plainText || typeof plainText !== "string") return plainText;
  if (plainText.startsWith(PREFIX)) return plainText; // Already encrypted

  const iv = crypto.randomBytes(12); // 96-bit IV for GCM
  const cipher = crypto.createCipheriv("aes-256-gcm", getMasterKey(customKeySecret), iv);

  let encrypted = cipher.update(plainText, "utf8", "hex");
  encrypted += cipher.final("hex");
  const authTag = cipher.getAuthTag().toString("hex");

  return `${PREFIX}${iv.toString("hex")}:${authTag}:${encrypted}`;
}

/**
 * Decrypts an AES-256-GCM encrypted BYOK string.
 * Non-destructive & Backward compatible: if string does not have `enc:v1:` prefix, returns as-is.
 * If authentication tag fails (wrong key or corrupted ciphertext), throws safe DecryptionError
 * without corrupting or deleting existing DB data.
 */
export function decryptSecret(cipherText: string, customKeySecret?: string): string {
  if (!cipherText || typeof cipherText !== "string") return cipherText;
  if (!cipherText.startsWith(PREFIX)) return cipherText; // Plaintext fallback

  const payload = cipherText.slice(PREFIX.length);
  const parts = payload.split(":");
  if (parts.length !== 3) {
    throw new DecryptionError("Invalid encrypted payload format: Expected 3 colon-separated segments (iv:tag:ciphertext)");
  }

  const [ivHex, tagHex, encryptedHex] = parts;
  try {
    const iv = Buffer.from(ivHex, "hex");
    const authTag = Buffer.from(tagHex, "hex");

    const decipher = crypto.createDecipheriv("aes-256-gcm", getMasterKey(customKeySecret), iv);
    decipher.setAuthTag(authTag);

    let decrypted = decipher.update(encryptedHex, "hex", "utf8");
    decrypted += decipher.final("utf8");

    return decrypted;
  } catch (err: any) {
    throw new DecryptionError(
      `Decryption failed: Key mismatch or corrupted ciphertext. Please verify ${PRIMARY_ENCRYPTION_KEY_VAR} configuration. (${err?.message || "AuthTag validation failed"})`
    );
  }
}

/**
 * Rotates an encrypted secret from oldKeySecret to newKeySecret.
 */
export function rotateSecret(
  cipherText: string,
  oldKeySecret: string,
  newKeySecret: string
): string {
  if (!cipherText || !cipherText.startsWith(PREFIX)) return cipherText;
  const decrypted = decryptSecret(cipherText, oldKeySecret);
  return encryptSecret(decrypted, newKeySecret);
}

/**
 * Sanitizes a string removing any sensitive tokens, API keys, or secrets from log text.
 */
export function sanitizeSecretString(input: string): string {
  if (!input || typeof input !== "string") return input;
  return input
    .replace(/(apiKey|apiSecret|accessToken|accessSecret|bearer|authorization)=([^\s&]+)/gi, "$1=***")
    .replace(/enc:v1:[a-f0-9]+:[a-f0-9]+:[a-f0-9]+/gi, "enc:v1:***");
}

/**
 * Masks a secret string for safe logging and client verification.
 */
export function maskSecret(secret?: string | null): string | null {
  if (!secret) return null;
  if (secret.length <= 8) return "********";
  return `${secret.slice(0, 4)}...${secret.slice(-4)}`;
}
