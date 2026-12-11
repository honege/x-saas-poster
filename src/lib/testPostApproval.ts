import crypto from 'crypto';

export interface TestPostApproval {
  approvalToken: string;
  approvedAccountId: string;
  approvedTextHash: string; // 64-char lowercase hex
  createdAt: number;        // UNIX timestamp ms
  expiresAt: number;        // UNIX timestamp ms (Max 15 minutes from createdAt)
}

export type ApprovalErrorCode =
  | 'NO_ACTIVE_APPROVAL'
  | 'INVALID_APPROVAL_TOKEN'
  | 'APPROVAL_EXPIRED'
  | 'APPROVAL_MAX_TTL_EXCEEDED'
  | 'ACCOUNT_MISMATCH'
  | 'TEXT_HASH_MISMATCH'
  | 'QUOTE_PROHIBITED'
  | 'URL_PROHIBITED'
  | 'MEDIA_PROHIBITED'
  | 'EMPTY_TEXT'
  | 'TEXT_TOO_LONG';

export class ApprovalValidationError extends Error {
  public readonly code: ApprovalErrorCode;
  constructor(code: ApprovalErrorCode, message: string) {
    super(message);
    this.name = 'ApprovalValidationError';
    this.code = code;
  }
}

export const MAX_APPROVAL_TTL_MS = 15 * 60 * 1000; // Strictly 15 minutes max
export const DEFAULT_TEST_SLOT_SCOPE = 'phase5_single_test_20261022'; // Unique slot scope for Phase 5 test gate

/**
 * Gets server-side test slot scope identifier.
 * Ensures that even if a new approval token is issued, only at most 1 post can ever be executed in this test slot.
 */
export function getTestSlotScope(): string {
  const custom = process.env.X_TEST_POST_SLOT_SCOPE?.trim();
  return custom && custom.length > 0 ? custom : DEFAULT_TEST_SLOT_SCOPE;
}

/**
 * Calculates deterministic SHA-256 hash of post content (trimmed, UTF-8).
 */
export function computeTextHash(text: string): string {
  const normalized = text.trim();
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex').toLowerCase();
}

/**
 * Calculates SHA-256 hash of approval token for secure DB storage and lookup.
 * Ensures the raw token value is NEVER stored or logged in database.
 */
export function computeTokenHash(token: string): string {
  return crypto.createHash('sha256').update(token.trim(), 'utf8').digest('hex').slice(0, 32);
}

/**
 * Gets server signing secret for HMAC-signed approval tokens.
 */
function getSigningSecret(): string {
  return (
    process.env.NEXTAUTH_SECRET ||
    process.env.BYOK_ENCRYPTION_KEY ||
    'x-driver-test-post-approval-secret-key-fallback'
  );
}

/**
 * Creates an HMAC-signed one-time approval token.
 * Valid for at most 15 minutes.
 */
export function createSignedApprovalToken(params: {
  approvedAccountId: string;
  text: string;
  ttlMs?: number;
  secretOverride?: string;
}): { token: string; approval: TestPostApproval } {
  const { approvedAccountId, text, ttlMs, secretOverride } = params;
  const now = Date.now();
  const effectiveTtl = Math.min(ttlMs || MAX_APPROVAL_TTL_MS, MAX_APPROVAL_TTL_MS);
  const expiresAt = now + effectiveTtl;
  const approvedTextHash = computeTextHash(text);
  const randomId = crypto.randomBytes(32).toString('hex'); // 256-bit cryptographically secure random
  const approvalTokenId = `appr_${randomId}`;

  const payload: TestPostApproval = {
    approvalToken: approvalTokenId,
    approvedAccountId: approvedAccountId.trim(),
    approvedTextHash,
    createdAt: now,
    expiresAt,
  };

  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const secret = secretOverride || getSigningSecret();
  const signature = crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');

  const token = `appr_v1.${payloadB64}.${signature}`;
  return { token, approval: payload };
}

/**
 * Verifies and parses an HMAC-signed approval token.
 */
export function verifySignedApprovalToken(
  tokenStr: string,
  secretOverride?: string
): TestPostApproval | null {
  if (!tokenStr || typeof tokenStr !== 'string' || !tokenStr.startsWith('appr_v1.')) {
    return null;
  }

  const parts = tokenStr.split('.');
  if (parts.length !== 3) return null;

  const [, payloadB64, providedSig] = parts;
  const secret = secretOverride || getSigningSecret();
  const expectedSig = crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');

  const providedBuf = Buffer.from(providedSig);
  const expectedBuf = Buffer.from(expectedSig);
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return null;
  }

  try {
    const jsonStr = Buffer.from(payloadB64, 'base64url').toString('utf8');
    const data = JSON.parse(jsonStr) as TestPostApproval;
    if (
      !data.approvalToken ||
      !data.approvedAccountId ||
      !data.approvedTextHash ||
      typeof data.createdAt !== 'number' ||
      typeof data.expiresAt !== 'number'
    ) {
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

/**
 * Reads server-side approval configuration from environment variables if set.
 * Returns null if no active approval is configured in environment.
 */
export function getEnvApprovalConfig(): TestPostApproval | null {
  const token = process.env.X_TEST_POST_APPROVAL_TOKEN?.trim();
  const accountId = process.env.X_TEST_POST_APPROVED_ACCOUNT_ID?.trim();
  const textHash = process.env.X_TEST_POST_APPROVED_TEXT_HASH?.trim().toLowerCase();
  const expiresAtStr = process.env.X_TEST_POST_APPROVED_EXPIRES_AT?.trim();
  const createdAtStr = process.env.X_TEST_POST_APPROVED_CREATED_AT?.trim();

  if (!token || !accountId || !textHash || !expiresAtStr) {
    return null;
  }

  const expiresAt = Number(expiresAtStr);
  if (isNaN(expiresAt) || expiresAt <= 0) {
    return null;
  }

  const createdAt = createdAtStr ? Number(createdAtStr) : expiresAt - MAX_APPROVAL_TTL_MS;

  return {
    approvalToken: token,
    approvedAccountId: accountId,
    approvedTextHash: textHash,
    createdAt: isNaN(createdAt) ? expiresAt - MAX_APPROVAL_TTL_MS : createdAt,
    expiresAt,
  };
}

/**
 * Validates text content restrictions:
 * - Non-empty, max 280 chars
 * - Strictly NO URLs (http:// or https://)
 */
export function validateTextRestrictions(text: string): void {
  if (!text || typeof text !== 'string' || !text.trim()) {
    throw new ApprovalValidationError('EMPTY_TEXT', '投稿本文を入力してください。');
  }

  const trimmed = text.trim();
  if (trimmed.length > 280) {
    throw new ApprovalValidationError('TEXT_TOO_LONG', '投稿本文は280文字以内で入力してください。');
  }

  if (/https?:\/\//i.test(trimmed)) {
    throw new ApprovalValidationError(
      'URL_PROHIBITED',
      '安全テスト投稿ではURLを含めることはできません。URL・アフィリエイトリンクを含まない通常テキストのみ許可されています。'
    );
  }
}

/**
 * Validates structural post restrictions:
 * - Strictly NO quote tweet (quoteTweetId must be empty)
 * - Strictly NO media (mediaUrls must be empty)
 */
export function validateStructuralRestrictions(params: {
  quoteTweetId?: string | null;
  mediaUrls?: string | null;
}): void {
  if (params.quoteTweetId && params.quoteTweetId.trim() !== '') {
    throw new ApprovalValidationError(
      'QUOTE_PROHIBITED',
      '安全テスト投稿では引用投稿は禁止されています（quoteTweetIdは空である必要があります）。'
    );
  }

  if (params.mediaUrls && params.mediaUrls.trim() !== '') {
    throw new ApprovalValidationError(
      'MEDIA_PROHIBITED',
      '安全テスト投稿では画像・動画等のメディア添付は禁止されています。'
    );
  }
}

/**
 * Comprehensive server-side validation for test post requests.
 * Evaluates token authenticity, expiration (<= 15m), account match, and text SHA-256 hash match.
 */
export function validateOneTimeApproval(params: {
  providedToken?: string | null;
  accountId: string;
  text: string;
  now?: number;
  envConfigOverride?: TestPostApproval | null;
  secretOverride?: string;
}): { approval: TestPostApproval; approvalTokenKey: string } {
  const { providedToken, accountId, text, now = Date.now(), envConfigOverride, secretOverride } = params;

  // 1. Validate text restrictions
  validateTextRestrictions(text);

  // 2. Resolve approval: signed token or environment configuration
  let approval: TestPostApproval | null = null;
  let tokenKey = '';

  if (providedToken && providedToken.startsWith('appr_v1.')) {
    // HMAC-Signed Token
    approval = verifySignedApprovalToken(providedToken, secretOverride);
    if (!approval) {
      throw new ApprovalValidationError(
        'INVALID_APPROVAL_TOKEN',
        'ワンタイム承認トークンの署名が無効または改ざんされています。'
      );
    }
    tokenKey = approval.approvalToken;
  } else {
    // Environment-based approval
    const envApproval = envConfigOverride !== undefined ? envConfigOverride : getEnvApprovalConfig();
    if (!envApproval) {
      throw new ApprovalValidationError(
        'NO_ACTIVE_APPROVAL',
        '有効なテスト投稿承認が発行されていません（サーバー側承認が未設定または未発行です）。'
      );
    }

    if (providedToken && providedToken.trim() !== envApproval.approvalToken) {
      throw new ApprovalValidationError(
        'INVALID_APPROVAL_TOKEN',
        '指定された承認トークンがサーバー側の有効な承認情報と一致しません。'
      );
    }
    approval = envApproval;
    tokenKey = envApproval.approvalToken;
  }

  // 3. Expiration validation (strictly <= 15 minutes from creation)
  const ttl = approval.expiresAt - approval.createdAt;
  if (ttl > MAX_APPROVAL_TTL_MS + 2000) {
    // 2s clock drift margin
    throw new ApprovalValidationError(
      'APPROVAL_MAX_TTL_EXCEEDED',
      `承認の有効期間が最大許容時間（15分）を超過しています（設定値: ${Math.round(ttl / 1000)}秒）。`
    );
  }

  if (now > approval.expiresAt) {
    const expiredSecondsAgo = Math.round((now - approval.expiresAt) / 1000);
    throw new ApprovalValidationError(
      'APPROVAL_EXPIRED',
      `テスト投稿の承認有効期限が切れています（${expiredSecondsAgo}秒前に期限切れ）。再承認が必要です。`
    );
  }

  // 4. Target Account ID validation
  if (approval.approvedAccountId !== accountId) {
    throw new ApprovalValidationError(
      'ACCOUNT_MISMATCH',
      `承認された対象アカウントID (${approval.approvedAccountId}) とリクエストされたアカウントID (${accountId}) が一致しません。`
    );
  }

  // 5. Approved text hash validation (SHA-256 match)
  const actualHash = computeTextHash(text);
  if (approval.approvedTextHash !== actualHash) {
    throw new ApprovalValidationError(
      'TEXT_HASH_MISMATCH',
      '投稿本文のSHA-256ハッシュが承認済み本文と一致しません。本文の変更または改ざんは禁止されています。'
    );
  }

  return { approval, approvalTokenKey: tokenKey };
}
