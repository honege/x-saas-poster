import crypto from "crypto";
import { isScopedQuoteDispatchEnabled } from "./safetySwitch";
import { areTwitterHandlesEqual } from "./twitterHandle";

export const DEFAULT_PHASE7_APPROVED_ACCOUNT_ID = "5d53402c-8636-4515-987d-e93d19a38824";
export const DEFAULT_PHASE7_SLOT_SCOPE = "phase7_single_quote_test_20261026";

export class ScopedQuoteApprovalError extends Error {
  public readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "ScopedQuoteApprovalError";
    this.code = code;
  }
}

export function computeQuoteTextHash(text: string): string {
  return crypto.createHash("sha256").update(text.trim(), "utf8").digest("hex");
}

export function computeQuoteTokenHash(token: string): string {
  return crypto.createHash("sha256").update(token.trim(), "utf8").digest("hex");
}

export function getScopedQuoteSlotScope(): string {
  return (
    process.env.X_SCOPED_QUOTE_SLOT_SCOPE?.trim() ||
    DEFAULT_PHASE7_SLOT_SCOPE
  );
}

export const MAX_QUOTE_APPROVAL_DURATION_MS = 15 * 60 * 1000;

export function parseApprovalTimestamp(val: string | undefined | null): number | null {
  if (!val) return null;
  const trimmed = val.trim();
  if (!trimmed) return null;

  if (/^\d{10,15}$/.test(trimmed)) {
    const num = Number(trimmed);
    if (!Number.isNaN(num) && Number.isFinite(num) && num > 0) {
      return num;
    }
  }

  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed) && Number.isFinite(parsed) && parsed > 0) {
    return parsed;
  }

  return null;
}

export interface CreateScopedQuoteApprovalConfigOptions {
  now?: Date;
  durationMinutes?: number;
  accountId?: string;
  targetHandle?: string;
  jobId?: string;
  targetTweetId?: string;
  text?: string;
  slotScope?: string;
}

export function createScopedQuoteApprovalConfig(options?: CreateScopedQuoteApprovalConfigOptions) {
  const now = options?.now || new Date();
  const maxMinutes = 15;
  const requestedMinutes = options?.durationMinutes ?? 15;
  const effectiveMinutes = Math.min(Math.max(1, requestedMinutes), maxMinutes);
  const expiresAt = new Date(now.getTime() + effectiveMinutes * 60 * 1000);
  const token = "quote_" + crypto.randomBytes(32).toString("hex");
  const accountId = options?.accountId || DEFAULT_PHASE7_APPROVED_ACCOUNT_ID;
  const targetHandle = options?.targetHandle?.trim();
  const jobId = options?.jobId?.trim();
  const targetTweetId = options?.targetTweetId?.trim();
  const text = options?.text?.trim() || "X-Driver 自動引用テスト";
  const textHash = computeQuoteTextHash(text);
  const slotScope = options?.slotScope || DEFAULT_PHASE7_SLOT_SCOPE;

  return {
    token,
    createdAtIso: now.toISOString(),
    expiresAtIso: expiresAt.toISOString(),
    accountId,
    targetHandle,
    jobId,
    targetTweetId,
    text,
    textHash,
    slotScope,
    durationMinutes: effectiveMinutes,
  };
}

export interface ValidateScopedQuoteApprovalParams {
  xAccountId: string;
  targetTweetId: string;
  jobId: string;
  content: string;
  approvalToken?: string | null;
  targetHandle?: string | null;
  mediaUrls?: string[] | null;
  replyContent?: string | null;
  now?: Date;
}

export function validateScopedQuoteApproval(
  params: ValidateScopedQuoteApprovalParams
): {
  approvedSlotScope: string;
  tokenHash: string;
} {
  const {
    xAccountId,
    targetTweetId,
    jobId,
    content,
    approvalToken,
    targetHandle,
    mediaUrls,
    replyContent,
    now = new Date(),
  } = params;

  // 1. Kill Switch Check (Fail-Closed)
  if (!isScopedQuoteDispatchEnabled()) {
    throw new ScopedQuoteApprovalError(
      "DISPATCH_BLOCKED",
      "安全キルスイッチが有効（X_SCOPED_QUOTE_DISPATCH_ENABLED !== true）のため、自動引用投稿の実行は安全にブロックされています。"
    );
  }

  // 2. Token presence check
  const trimmedToken = approvalToken?.trim();
  if (!trimmedToken) {
    throw new ScopedQuoteApprovalError(
      "APPROVAL_TOKEN_REQUIRED",
      "1件限定引用投稿の実行には承認トークン (approvalToken) の指定が必須です。"
    );
  }

  // 3. Compare with environment approval token (timing-safe)
  const envToken = process.env.X_SCOPED_QUOTE_APPROVAL_TOKEN?.trim();
  if (!envToken) {
    throw new ScopedQuoteApprovalError(
      "NO_ACTIVE_APPROVAL",
      "サーバー側に有効な引用承認トークンが設定されていません。マスターによる発行が必要です。"
    );
  }

  const inputTokenDigest = crypto.createHash("sha256").update(trimmedToken).digest();
  const envTokenDigest = crypto.createHash("sha256").update(envToken).digest();

  if (!crypto.timingSafeEqual(inputTokenDigest, envTokenDigest)) {
    throw new ScopedQuoteApprovalError(
      "INVALID_APPROVAL_TOKEN",
      "引用承認トークンが不一致です。再発行または設定を確認してください。"
    );
  }

  // 4. Token expiration check
  const expiresAtStr = process.env.X_SCOPED_QUOTE_APPROVED_EXPIRES_AT?.trim();
  if (!expiresAtStr) {
    throw new ScopedQuoteApprovalError(
      "EXPIRES_AT_NOT_SET",
      "承認の有効期限が設定されていません。"
    );
  }

  const expiresAtMs = parseApprovalTimestamp(expiresAtStr);
  if (expiresAtMs === null) {
    throw new ScopedQuoteApprovalError(
      "INVALID_EXPIRES_AT_FORMAT",
      "承認有効期限の形式が無効です。ISO 8601形式またはUNIXミリ秒で指定してください。"
    );
  }

  if (now.getTime() > expiresAtMs) {
    throw new ScopedQuoteApprovalError(
      "APPROVAL_EXPIRED",
      "承認の有効期限（最大15分）が切れています。新規承認が必要です。"
    );
  }

  // 4-b. Approval maximum duration check (max 15 min window)
  const createdAtStr = process.env.X_SCOPED_QUOTE_APPROVED_CREATED_AT?.trim();
  if (createdAtStr) {
    const createdAtMs = parseApprovalTimestamp(createdAtStr);
    if (createdAtMs !== null) {
      if (expiresAtMs - createdAtMs > MAX_QUOTE_APPROVAL_DURATION_MS + 1000) {
        throw new ScopedQuoteApprovalError(
          "APPROVAL_WINDOW_TOO_LONG",
          "承認の有効期間が最大許容時間（15分）を超えています。"
        );
      }
    }
  }

  // 5. Target Account ID check
  const envAccountId = process.env.X_SCOPED_QUOTE_APPROVED_ACCOUNT_ID?.trim() || DEFAULT_PHASE7_APPROVED_ACCOUNT_ID;
  if (xAccountId.trim() !== envAccountId) {
    throw new ScopedQuoteApprovalError(
      "ACCOUNT_MISMATCH",
      `対象アカウントID (${xAccountId}) が承認済みアカウント (${envAccountId}) と一致しません。`
    );
  }

  // 6. Target Tweet ID check
  if (!targetTweetId || !targetTweetId.trim()) {
    throw new ScopedQuoteApprovalError(
      "TARGET_TWEET_ID_REQUIRED",
      "引用対象のTweet IDが未指定です。"
    );
  }

  if (targetTweetId.includes("/") || targetTweetId.includes("http")) {
    throw new ScopedQuoteApprovalError(
      "INVALID_TARGET_TWEET_ID_FORMAT",
      "引用対象のTweet IDにURLが含まれています。Tweet IDのみを指定してください。"
    );
  }

  const envTargetTweetId = process.env.X_SCOPED_QUOTE_APPROVED_TARGET_TWEET_ID?.trim();
  if (envTargetTweetId && targetTweetId.trim() !== envTargetTweetId) {
    throw new ScopedQuoteApprovalError(
      "TARGET_TWEET_ID_MISMATCH",
      `引用対象Tweet ID (${targetTweetId}) が事前承認されたTweet ID (${envTargetTweetId}) と一致しません。`
    );
  }

  // 7. Job ID check (if configured)
  const envJobId = process.env.X_SCOPED_QUOTE_APPROVED_JOB_ID?.trim();
  if (envJobId && jobId.trim() !== envJobId) {
    throw new ScopedQuoteApprovalError(
      "JOB_MISMATCH",
      `Job ID (${jobId}) が承認済みJob (${envJobId}) と一致しません。`
    );
  }

  // 8. Target Handle check (if configured)
  const envTargetHandle = process.env.X_SCOPED_QUOTE_APPROVED_TARGET_HANDLE?.trim();
  if (envTargetHandle && targetHandle) {
    if (!areTwitterHandlesEqual(targetHandle, envTargetHandle)) {
      throw new ScopedQuoteApprovalError(
        "TARGET_HANDLE_MISMATCH",
        `引用対象アカウント (@${targetHandle}) が承認済みアカウント (@${envTargetHandle}) と一致しません。`
      );
    }
  }

  // 9. Content text hash check (if configured)
  const envTextHash = process.env.X_SCOPED_QUOTE_APPROVED_TEXT_HASH?.trim();
  if (envTextHash) {
    const inputHash = computeQuoteTextHash(content);
    if (inputHash !== envTextHash) {
      throw new ScopedQuoteApprovalError(
        "CONTENT_HASH_MISMATCH",
        "引用投稿本文が事前承認されたハッシュと一致しません。"
      );
    }
  }

  // 10. Prohibited elements check: No external URLs, media, or thread reply
  if (mediaUrls && mediaUrls.length > 0) {
    throw new ScopedQuoteApprovalError(
      "MEDIA_NOT_ALLOWED",
      "Phase 7 テストではメディア添付付き引用投稿は禁止されています。"
    );
  }

  if (replyContent && replyContent.trim().length > 0) {
    throw new ScopedQuoteApprovalError(
      "THREAD_REPLY_NOT_ALLOWED",
      "Phase 7 テストではスレッド自己リプライは禁止されています。"
    );
  }

  const urlRegex = /https?:\/\/[^\s]+/i;
  if (urlRegex.test(content)) {
    throw new ScopedQuoteApprovalError(
      "URL_NOT_ALLOWED",
      "Phase 7 テストではURL付き引用投稿（$0.200課金）は禁止されています。通常テキストのみ許可されます。"
    );
  }

  return {
    approvedSlotScope: getScopedQuoteSlotScope(),
    tokenHash: computeQuoteTokenHash(trimmedToken),
  };
}

export interface ScopedQuoteReadContext {
  xAccountId: string;
  targetAccountId?: string | null;
  targetHandle: string;
  jobId: string;
  slotScope?: string | null;
  approvalToken?: string | null;
  now?: Date;
  lookupCount?: number;
  readCount?: number;
}

/**
 * Dedicated validator for Phase 7 Scoped Quote Target Read operations (User Lookup & Tweet Read).
 * Ensures that read operations are strictly bounded to the authorized Job, Account, Target, and Time window.
 * NEVER allows external API reads with just a boolean environment variable.
 */
export function validateScopedQuoteReadApproval(
  context: ScopedQuoteReadContext,
  targetHandleToFetch: string
): {
  approvedSlotScope: string;
  tokenHash: string;
} {
  const {
    xAccountId,
    targetAccountId,
    targetHandle,
    jobId,
    slotScope,
    approvalToken,
    now = new Date(),
  } = context;

  // 1. Kill Switch Check (Fail-Closed)
  if (!isScopedQuoteDispatchEnabled()) {
    throw new ScopedQuoteApprovalError(
      "DISPATCH_BLOCKED",
      "安全キルスイッチが有効（X_SCOPED_QUOTE_DISPATCH_ENABLED !== true）のため、自動引用Read通信は安全に遮断されています。"
    );
  }

  // 2. Token presence check
  const trimmedToken = approvalToken?.trim();
  if (!trimmedToken) {
    throw new ScopedQuoteApprovalError(
      "APPROVAL_TOKEN_REQUIRED",
      "専用引用Readの実行には承認トークン (approvalToken) の指定が必須です。"
    );
  }

  // 3. Compare with environment approval token (timing-safe)
  const envToken = process.env.X_SCOPED_QUOTE_APPROVAL_TOKEN?.trim();
  if (!envToken) {
    throw new ScopedQuoteApprovalError(
      "NO_ACTIVE_APPROVAL",
      "サーバー側に有効な引用承認トークンが設定されていません。"
    );
  }

  const inputTokenDigest = crypto.createHash("sha256").update(trimmedToken).digest();
  const envTokenDigest = crypto.createHash("sha256").update(envToken).digest();

  if (!crypto.timingSafeEqual(inputTokenDigest, envTokenDigest)) {
    throw new ScopedQuoteApprovalError(
      "INVALID_APPROVAL_TOKEN",
      "引用承認トークンが不一致です。"
    );
  }

  // 4. Token expiration check (max 15 min window)
  const expiresAtStr = process.env.X_SCOPED_QUOTE_APPROVED_EXPIRES_AT?.trim();
  if (!expiresAtStr) {
    throw new ScopedQuoteApprovalError(
      "EXPIRES_AT_NOT_SET",
      "承認の有効期限が設定されていません。"
    );
  }

  const expiresAtMs = parseApprovalTimestamp(expiresAtStr);
  if (expiresAtMs === null) {
    throw new ScopedQuoteApprovalError(
      "INVALID_EXPIRES_AT_FORMAT",
      "承認有効期限の形式が無効です。"
    );
  }

  if (now.getTime() > expiresAtMs) {
    throw new ScopedQuoteApprovalError(
      "APPROVAL_EXPIRED",
      "承認の有効期限（最大15分）が切れています。新規承認が必要です。"
    );
  }

  const createdAtStr = process.env.X_SCOPED_QUOTE_APPROVED_CREATED_AT?.trim();
  if (createdAtStr) {
    const createdAtMs = parseApprovalTimestamp(createdAtStr);
    if (createdAtMs !== null) {
      if (expiresAtMs - createdAtMs > MAX_QUOTE_APPROVAL_DURATION_MS + 1000) {
        throw new ScopedQuoteApprovalError(
          "APPROVAL_WINDOW_TOO_LONG",
          "承認の有効期間が最大許容時間（15分）を超えています。"
        );
      }
    }
  }

  // 5. Target Account ID check
  const envAccountId = process.env.X_SCOPED_QUOTE_APPROVED_ACCOUNT_ID?.trim() || DEFAULT_PHASE7_APPROVED_ACCOUNT_ID;
  if (xAccountId.trim() !== envAccountId) {
    throw new ScopedQuoteApprovalError(
      "ACCOUNT_MISMATCH",
      `対象アカウントID (${xAccountId}) が承認済みアカウント (${envAccountId}) と一致しません。`
    );
  }

  // 6. Job ID check
  if (!jobId || !jobId.trim()) {
    throw new ScopedQuoteApprovalError(
      "JOB_ID_REQUIRED",
      "専用Read実行にはJob IDの指定が必須です。"
    );
  }

  const envJobId = process.env.X_SCOPED_QUOTE_APPROVED_JOB_ID?.trim();
  if (envJobId && jobId.trim() !== envJobId) {
    throw new ScopedQuoteApprovalError(
      "JOB_MISMATCH",
      `Job ID (${jobId}) が承認済みJob (${envJobId}) と一致しません。`
    );
  }

  // 7. Target Handle check (both configured handle & actual fetch target handle)
  if (!targetHandle || !targetHandle.trim()) {
    throw new ScopedQuoteApprovalError(
      "TARGET_HANDLE_REQUIRED",
      "引用対象ハンドルが未指定です。"
    );
  }

  if (!areTwitterHandlesEqual(targetHandle, targetHandleToFetch)) {
    throw new ScopedQuoteApprovalError(
      "TARGET_HANDLE_MISMATCH",
      `取得対象ハンドル (@${targetHandleToFetch}) がコンテキストのハンドル (@${targetHandle}) と一致しません。`
    );
  }

  const envTargetHandle = process.env.X_SCOPED_QUOTE_APPROVED_TARGET_HANDLE?.trim();
  if (envTargetHandle) {
    if (!areTwitterHandlesEqual(targetHandleToFetch, envTargetHandle)) {
      throw new ScopedQuoteApprovalError(
        "TARGET_HANDLE_MISMATCH",
        `引用対象アカウント (@${targetHandleToFetch}) が承認済みアカウント (@${envTargetHandle}) と一致しません。`
      );
    }
  }

  // 8. Slot Scope check (if provided)
  const currentSlotScope = getScopedQuoteSlotScope();
  if (slotScope && slotScope.trim() !== currentSlotScope.trim()) {
    throw new ScopedQuoteApprovalError(
      "SLOT_SCOPE_MISMATCH",
      `スロットスコープ (${slotScope}) が現在のスコープ (${currentSlotScope}) と一致しません。`
    );
  }

  return {
    approvedSlotScope: currentSlotScope,
    tokenHash: computeQuoteTokenHash(trimmedToken),
  };
}

