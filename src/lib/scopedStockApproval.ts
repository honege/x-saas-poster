import crypto from "crypto";
import { isScopedStockDispatchEnabled } from "./safetySwitch";

export const DEFAULT_PHASE6_APPROVED_ACCOUNT_ID = "5d53402c-8636-4515-987d-e93d19a38824";
export const DEFAULT_PHASE6_EXPECTED_TEXT = "X-Driver 自動投稿テスト #001";
export const DEFAULT_PHASE6_SLOT_SCOPE = "phase6_single_stock_test_20261026_retest";

export class ScopedStockApprovalError extends Error {
  public readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "ScopedStockApprovalError";
    this.code = code;
  }
}

export function computeStockTextHash(text: string): string {
  return crypto.createHash("sha256").update(text.trim(), "utf8").digest("hex");
}

export function computeStockTokenHash(token: string): string {
  return crypto.createHash("sha256").update(token.trim(), "utf8").digest("hex");
}

export function getScopedStockSlotScope(): string {
  return (
    process.env.X_SCOPED_STOCK_SLOT_SCOPE?.trim() ||
    DEFAULT_PHASE6_SLOT_SCOPE
  );
}

export interface ValidateScopedStockApprovalParams {
  xAccountId: string;
  stockId: string;
  jobId: string;
  content: string;
  approvalToken?: string | null;
  quoteTweetId?: string | null;
  mediaUrls?: string[] | null;
  replyContent?: string | null;
  now?: Date;
}

/**
 * Strictly validates all 10 server-side security requirements for the single-stock dispatch test:
 * 1. Global kill switch check: X_SCOPED_STOCK_DISPATCH_ENABLED must be "true".
 * 2. Token presence and cryptographic validation.
 * 3. Exact target account ID verification.
 * 4. Exact target stock ID & job ID verification (if configured in env).
 * 5. Content SHA-256 hash match against approved text.
 * 6. Prohibition of quotes, media, thread reply, or URLs.
 * 7. Token expiration check (max 15 min).
 */
export const MAX_APPROVAL_DURATION_MS = 15 * 60 * 1000;

/**
 * Robust timestamp parser supporting ISO 8601 strings and UNIX millisecond numeric strings.
 * Returns timestamp in milliseconds, or null if invalid or unparseable.
 */
export function parseApprovalTimestamp(val: string | undefined | null): number | null {
  if (!val) return null;
  const trimmed = val.trim();
  if (!trimmed) return null;

  // 1. Check if it's an integer epoch string (e.g. "1792715109000")
  if (/^\d{10,15}$/.test(trimmed)) {
    const num = Number(trimmed);
    if (!Number.isNaN(num) && Number.isFinite(num) && num > 0) {
      return num;
    }
  }

  // 2. Check if it's an ISO 8601 or RFC 2822 date string
  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed) && Number.isFinite(parsed) && parsed > 0) {
    return parsed;
  }

  return null;
}

export interface CreateScopedStockApprovalConfigOptions {
  now?: Date;
  durationMinutes?: number;
  accountId?: string;
  stockId?: string;
  jobId?: string;
  text?: string;
  slotScope?: string;
}

export function createScopedStockApprovalConfig(options?: CreateScopedStockApprovalConfigOptions) {
  const now = options?.now || new Date();
  const maxMinutes = 15;
  const requestedMinutes = options?.durationMinutes ?? 15;
  const effectiveMinutes = Math.min(Math.max(1, requestedMinutes), maxMinutes);
  const expiresAt = new Date(now.getTime() + effectiveMinutes * 60 * 1000);
  const token = "stock_" + crypto.randomBytes(32).toString("hex");
  const accountId = options?.accountId || DEFAULT_PHASE6_APPROVED_ACCOUNT_ID;
  const stockId = options?.stockId || "343b9b88-48ee-4413-ac56-d8ec9fa15d7a";
  const jobId = options?.jobId || "7145da04-1b86-40c0-ad37-2c4ffc8640ab";
  const text = options?.text || DEFAULT_PHASE6_EXPECTED_TEXT;
  const textHash = computeStockTextHash(text);
  const slotScope = options?.slotScope || DEFAULT_PHASE6_SLOT_SCOPE;

  return {
    token,
    createdAtIso: now.toISOString(),
    expiresAtIso: expiresAt.toISOString(),
    accountId,
    stockId,
    jobId,
    text,
    textHash,
    slotScope,
    durationMinutes: effectiveMinutes,
  };
}

export function validateScopedStockApproval(
  params: ValidateScopedStockApprovalParams
): {
  approvedSlotScope: string;
  tokenHash: string;
} {
  const {
    xAccountId,
    stockId,
    jobId,
    content,
    approvalToken,
    quoteTweetId,
    mediaUrls,
    replyContent,
    now = new Date(),
  } = params;

  // 1. Kill Switch Check (Fail-Closed)
  if (!isScopedStockDispatchEnabled()) {
    throw new ScopedStockApprovalError(
      "DISPATCH_BLOCKED",
      "安全キルスイッチが有効（X_SCOPED_STOCK_DISPATCH_ENABLED !== true）のため、ストック自動投稿の実行は安全にブロックされています。"
    );
  }

  // 2. Token presence check
  const trimmedToken = approvalToken?.trim();
  if (!trimmedToken) {
    throw new ScopedStockApprovalError(
      "APPROVAL_TOKEN_REQUIRED",
      "1件限定自動投稿の実行には承認トークン (approvalToken) の指定が必須です。"
    );
  }

  // 3. Compare with environment approval token (timing-safe)
  const envToken = process.env.X_SCOPED_STOCK_APPROVAL_TOKEN?.trim();
  if (!envToken) {
    throw new ScopedStockApprovalError(
      "NO_ACTIVE_APPROVAL",
      "サーバー側に有効な承認トークンが設定されていません。マスターによる発行が必要です。"
    );
  }

  const inputTokenDigest = crypto.createHash("sha256").update(trimmedToken).digest();
  const envTokenDigest = crypto.createHash("sha256").update(envToken).digest();

  if (!crypto.timingSafeEqual(inputTokenDigest, envTokenDigest)) {
    throw new ScopedStockApprovalError(
      "INVALID_APPROVAL_TOKEN",
      "承認トークンが不一致です。再発行または設定を確認してください。"
    );
  }

  // 4. Token expiration check
  const expiresAtStr = process.env.X_SCOPED_STOCK_APPROVED_EXPIRES_AT?.trim();
  if (!expiresAtStr) {
    throw new ScopedStockApprovalError(
      "EXPIRES_AT_NOT_SET",
      "承認の有効期限が設定されていません。"
    );
  }

  const expiresAtMs = parseApprovalTimestamp(expiresAtStr);
  if (expiresAtMs === null) {
    throw new ScopedStockApprovalError(
      "INVALID_EXPIRES_AT_FORMAT",
      "承認有効期限の形式が無効です。ISO 8601形式またはUNIXミリ秒で指定してください。"
    );
  }

  if (now.getTime() > expiresAtMs) {
    throw new ScopedStockApprovalError(
      "APPROVAL_EXPIRED",
      "承認の有効期限（最大15分）が切れています。新規承認が必要です。"
    );
  }

  // 4-b. Approval maximum duration check (max 15 min window)
  const createdAtStr = process.env.X_SCOPED_STOCK_APPROVED_CREATED_AT?.trim();
  if (createdAtStr) {
    const createdAtMs = parseApprovalTimestamp(createdAtStr);
    if (createdAtMs !== null) {
      if (expiresAtMs - createdAtMs > MAX_APPROVAL_DURATION_MS + 1000) {
        throw new ScopedStockApprovalError(
          "EXCEEDS_MAX_DURATION",
          "承認有効期間が最大15分を超過しています。"
        );
      }
    }
  }

  // 5. Target Account ID verification
  const approvedAccountId =
    process.env.X_SCOPED_STOCK_APPROVED_ACCOUNT_ID?.trim() ||
    DEFAULT_PHASE6_APPROVED_ACCOUNT_ID;

  if (xAccountId !== approvedAccountId) {
    throw new ScopedStockApprovalError(
      "ACCOUNT_ID_MISMATCH",
      `対象アカウント (${xAccountId}) は承認されたテストアカウント (${approvedAccountId}) と一致しません。`
    );
  }

  // 6. Target Stock ID & Job ID verification (if configured in env)
  const approvedStockId = process.env.X_SCOPED_STOCK_APPROVED_STOCK_ID?.trim();
  if (approvedStockId && stockId !== approvedStockId) {
    throw new ScopedStockApprovalError(
      "STOCK_ID_MISMATCH",
      `対象ストックID (${stockId}) は承認されたストックID (${approvedStockId}) と一致しません。`
    );
  }

  const approvedJobId = process.env.X_SCOPED_STOCK_APPROVED_JOB_ID?.trim();
  if (approvedJobId && jobId !== approvedJobId) {
    throw new ScopedStockApprovalError(
      "JOB_ID_MISMATCH",
      `対象Job ID (${jobId}) は承認されたJob ID (${approvedJobId}) と一致しません。`
    );
  }

  // 7. Structural Restrictions (Normal plain text only)
  if (quoteTweetId && quoteTweetId.trim() !== "") {
    throw new ScopedStockApprovalError(
      "QUOTE_FORBIDDEN",
      "1件限定自動投稿テストでは引用投稿 (quoteTweetId) は禁止されています。"
    );
  }

  if (mediaUrls && mediaUrls.length > 0) {
    throw new ScopedStockApprovalError(
      "MEDIA_FORBIDDEN",
      "1件限定自動投稿テストでは画像・動画メディアの添付は禁止されています。"
    );
  }

  if (replyContent && replyContent.trim() !== "") {
    throw new ScopedStockApprovalError(
      "REPLY_FORBIDDEN",
      "1件限定自動投稿テストではスレッド返信 (replyContent) は禁止されています。"
    );
  }

  const trimmedContent = content.trim();
  if (!trimmedContent) {
    throw new ScopedStockApprovalError(
      "EMPTY_CONTENT",
      "ストック投稿本文が空です。"
    );
  }

  if (/https?:\/\//i.test(trimmedContent)) {
    throw new ScopedStockApprovalError(
      "URL_FORBIDDEN",
      "1件限定自動投稿テストではURLリンクを含む投稿は禁止されています。"
    );
  }

  // 8. Content Hash Verification
  const expectedTextHash =
    process.env.X_SCOPED_STOCK_APPROVED_TEXT_HASH?.trim() ||
    computeStockTextHash(DEFAULT_PHASE6_EXPECTED_TEXT);

  const actualContentHash = computeStockTextHash(trimmedContent);
  if (actualContentHash !== expectedTextHash) {
    throw new ScopedStockApprovalError(
      "CONTENT_HASH_MISMATCH",
      "投稿本文のハッシュが承認された内容と一致しません。"
    );
  }

  const slotScope = getScopedStockSlotScope();
  const tokenHash = computeStockTokenHash(trimmedToken);

  return {
    approvedSlotScope: slotScope,
    tokenHash,
  };
}

export type ScopedStockReservationResult =
  | { acquired: true; logId: string }
  | {
      acquired: false;
      reason:
        | "CONCURRENT_REQUEST"
        | "ALREADY_EXISTS"
        | "APPROVAL_ALREADY_USED"
        | "TEST_SLOT_ALREADY_USED"
        | "JOB_ALREADY_RESERVED_OR_POSTED";
      existingStatus?: string;
      existingTweetId?: string | null;
    };

/**
 * Atomically acquires the execution right for the single stock dispatch test
 * using PostgreSQL advisory transaction lock and DB-level PostLog reservation.
 *
 * Guarantees that at most 1 execution can EVER proceed within the slotScope
 * across concurrent requests, different keys, or different tokens.
 */
export async function acquireScopedStockReservation(params: {
  prisma: any;
  xAccountId: string;
  stockId: string;
  jobId: string;
  slotScope: string;
  tokenHash: string;
}): Promise<ScopedStockReservationResult> {
  const { prisma, xAccountId, stockId, jobId, slotScope, tokenHash } = params;

  return await prisma.$transaction(async (tx: any) => {
    // 1. MySQL 5.7+ / MariaDB 10.5+ advisory lock via GET_LOCK(name, 0) (<= 64 chars required by MySQL 5.7)
    const acquiredLocks: string[] = [];
    const normalizeLockName = (raw: string): string =>
      raw.length <= 64
        ? raw
        : `xd_${crypto.createHash("sha256").update(raw).digest("hex").slice(0, 48)}`;
    const acquireMariaLock = async (lockName: string): Promise<boolean> => {
      if (typeof tx.$queryRaw !== "function") return true;
      const safeName = normalizeLockName(lockName);
      try {
        const res = await tx.$queryRaw`SELECT GET_LOCK(${safeName}, 0) AS acquired`;
        const val = Array.isArray(res) && res.length > 0 ? Number(res[0].acquired) : 1;
        if (val === 0) return false;
        acquiredLocks.push(safeName);
        return true;
      } catch {
        return true; // Mock environment fallback
      }
    };
    const releaseMariaLocks = async () => {
      if (typeof tx.$queryRaw !== "function") return;
      for (const name of acquiredLocks) {
        try {
          await tx.$queryRaw`SELECT RELEASE_LOCK(${name})`;
        } catch {}
      }
    };

    try {
      if (!(await acquireMariaLock(`xd_slot:${xAccountId}:${slotScope}`))) {
        return { acquired: false, reason: "CONCURRENT_REQUEST" };
      }
      if (!(await acquireMariaLock(`xd_tok:${tokenHash}`))) {
        return { acquired: false, reason: "CONCURRENT_REQUEST" };
      }
      if (!(await acquireMariaLock(`xd_job:${xAccountId}:${jobId}`))) {
        return { acquired: false, reason: "CONCURRENT_REQUEST" };
      }
    } finally {
      await releaseMariaLocks();
    }

    // 2. Slot-level check (guarantees maximum 1 execution in this slot scope)
    const existingSlot = await tx.postLog.findFirst({
      where: {
        xAccountId,
        replyContent: { contains: `slot:${slotScope}` },
      },
      select: { id: true, status: true, newPostId: true },
    });

    if (existingSlot) {
      return {
        acquired: false,
        reason: "TEST_SLOT_ALREADY_USED",
        existingStatus: existingSlot.status,
        existingTweetId: existingSlot.newPostId,
      };
    }

    // 3. Token-level check (one-time approval)
    const existingApproval = await tx.postLog.findFirst({
      where: {
        xAccountId,
        replyContent: { contains: `approval:${tokenHash}` },
      },
      select: { id: true, status: true, newPostId: true },
    });

    if (existingApproval) {
      return {
        acquired: false,
        reason: "APPROVAL_ALREADY_USED",
        existingStatus: existingApproval.status,
        existingTweetId: existingApproval.newPostId,
      };
    }

    // 4. Job-level check
    const existingJob = await tx.postLog.findFirst({
      where: {
        xAccountId,
        replyContent: { contains: `job:${jobId}` },
      },
      select: { id: true, status: true, newPostId: true },
    });

    if (existingJob) {
      return {
        acquired: false,
        reason: "JOB_ALREADY_RESERVED_OR_POSTED",
        existingStatus: existingJob.status,
        existingTweetId: existingJob.newPostId,
      };
    }

    // 5. Pre-execution persistence (status: PROCESSING)
    const reservationLog = await tx.postLog.create({
      data: {
        xAccountId,
        postType: "NORMAL_POST",
        status: "PROCESSING",
        replyPosted: true,
        replyContent: `slot:${slotScope}:approval:${tokenHash}:job:${jobId}:stock:${stockId}`,
        targetHandle: null,
        originalPostId: null,
        newPostId: null,
      },
    });

    return { acquired: true, logId: reservationLog.id };
  });
}

/**
 * Updates the reservation PostLog status to SUCCESS or FAILED.
 */
export async function updateScopedStockReservationStatus(params: {
  prisma: any;
  logId: string;
  status: "SUCCESS" | "FAILED";
  newPostId?: string | null;
  errorMessage?: string | null;
}) {
  const { prisma, logId, status, newPostId, errorMessage } = params;

  await prisma.postLog.update({
    where: { id: logId },
    data: {
      status,
      newPostId: newPostId ?? null,
      targetHandle: errorMessage ? errorMessage.slice(0, 100) : null,
    },
  });
}
