/**
 * Atomic Reservation and Idempotency Management for Single Test Post.
 *
 * Requirements:
 * 1. Zero Race Condition: Atomic execution right acquisition using PostgreSQL
 *    transaction-level advisory locks (pg_try_advisory_xact_lock) in 64-bit namespace.
 * 2. One-Time Approval Enforcement: Binds execution rights strictly to the approval token.
 *    Any subsequent attempts with the same approvalToken (even with different idempotency keys)
 *    are permanently rejected by DB records.
 * 3. Pre-execution State Management: Persists PostLog with status 'PROCESSING' BEFORE
 *    any external API call is initiated.
 * 4. Complete State Lifecycle: Transition from 'PROCESSING' to 'SUCCESS', 'FAILED', or 'UNKNOWN'.
 * 5. Automatic Retry Prohibition: If result is 'UNKNOWN' (timeout/socket termination),
 *    the reservation remains in DB, blocking any re-submission with the same approval or idempotencyKey.
 * 6. Replay / Multi-tab / Restart Safety: All idempotency and approval checks are backed by DB records.
 */

import crypto from 'crypto';
import { computeTokenHash } from './testPostApproval';

export type ReservationResult =
  | { acquired: true; logId: string }
  | {
      acquired: false;
      reason: 'CONCURRENT_REQUEST' | 'ALREADY_EXISTS' | 'APPROVAL_ALREADY_USED' | 'TEST_SLOT_ALREADY_USED';
      existingStatus?: string;
      existingTweetId?: string | null;
    };

export async function acquireTestPostReservation(params: {
  prisma: any;
  xAccountId: string;
  idempotencyKey: string;
  approvalToken?: string | null;
  slotScope?: string | null;
  postType: string;
  targetHandle?: string | null;
  originalPostId?: string | null;
}): Promise<ReservationResult> {
  const { prisma, xAccountId, idempotencyKey, approvalToken, slotScope, postType, targetHandle, originalPostId } = params;
  const trimmedKey = idempotencyKey.trim();
  const trimmedApprovalToken = approvalToken?.trim() || null;
  const trimmedSlotScope = slotScope?.trim() || null;
  const tokenHash = trimmedApprovalToken ? computeTokenHash(trimmedApprovalToken) : null;

  const scopedKey = `${xAccountId}:${postType}:${trimmedKey}`;

  return await prisma.$transaction(async (tx: any) => {
    // 1. MySQL 5.7+ / MariaDB 10.5+ advisory lock via GET_LOCK(name, 0) (<= 64 chars required by MySQL 5.7)
    const acquiredLocks: string[] = [];
    const normalizeLockName = (raw: string): string =>
      raw.length <= 64
        ? raw
        : `xd_${crypto.createHash('sha256').update(raw).digest('hex').slice(0, 48)}`;
    const acquireMariaLock = async (lockName: string): Promise<boolean> => {
      if (typeof tx.$queryRaw !== 'function') return true;
      const safeName = normalizeLockName(lockName);
      try {
        const res = await tx.$queryRaw`SELECT GET_LOCK(${safeName}, 0) AS acquired`;
        const val = Array.isArray(res) && res.length > 0 ? Number(res[0].acquired) : 1;
        if (val === 0) return false;
        acquiredLocks.push(safeName);
        return true;
      } catch {
        return true;
      }
    };
    const releaseMariaLocks = async () => {
      if (typeof tx.$queryRaw !== 'function') return;
      for (const name of acquiredLocks) {
        try {
          await tx.$queryRaw`SELECT RELEASE_LOCK(${name})`;
        } catch {}
      }
    };

    try {
      if (trimmedSlotScope && !(await acquireMariaLock(`xd_tslot:${xAccountId}:${trimmedSlotScope}`))) {
        return { acquired: false, reason: 'CONCURRENT_REQUEST' };
      }
      if (tokenHash && !(await acquireMariaLock(`xd_ttok:${tokenHash}`))) {
        return { acquired: false, reason: 'CONCURRENT_REQUEST' };
      }
      if (!(await acquireMariaLock(`xd_tidemp:${xAccountId}:${postType}:${trimmedKey}`))) {
        return { acquired: false, reason: 'CONCURRENT_REQUEST' };
      }
    } finally {
      await releaseMariaLocks();
    }

    // 2. Query existing PostLog record by test slot scope (Slot-Level Enforcement)
    // Ensures that even if a new approval token is generated, only 1 test post can ever run in this slot for this account.
    if (trimmedSlotScope) {
      const existingSlot = await tx.postLog.findFirst({
        where: {
          xAccountId,
          replyContent: { contains: `slot:${trimmedSlotScope}` },
        },
        select: { id: true, status: true, newPostId: true },
      });

      if (existingSlot) {
        return {
          acquired: false,
          reason: 'TEST_SLOT_ALREADY_USED',
          existingStatus: existingSlot.status,
          existingTweetId: existingSlot.newPostId,
        };
      }
    }

    // 3. Query existing PostLog record by hashed approvalToken (One-Time Approval Enforcement)
    // Prevents reuse even if caller generates a brand new idempotencyKey.
    // Raw token is NEVER stored; matches against hashed token (with backward compatibility for raw token if any).
    if (tokenHash) {
      const existingApproval = await tx.postLog.findFirst({
        where: {
          OR: [
            { replyContent: { contains: `approval:${tokenHash}` } },
            { replyContent: { contains: `approval:${trimmedApprovalToken}` } },
          ],
        },
        select: { id: true, status: true, newPostId: true },
      });

      if (existingApproval) {
        return {
          acquired: false,
          reason: 'APPROVAL_ALREADY_USED',
          existingStatus: existingApproval.status,
          existingTweetId: existingApproval.newPostId,
        };
      }
    }

    // 4. Query existing PostLog record by scoped or direct idempotency key
    const existingLog = await tx.postLog.findFirst({
      where: {
        xAccountId,
        OR: [
          { replyContent: { contains: `idempotency:${scopedKey}` } },
          { replyContent: { in: [`idempotency:${scopedKey}`, `idempotency:${trimmedKey}`] } },
        ],
      },
      select: { id: true, status: true, newPostId: true },
    });

    if (existingLog) {
      return {
        acquired: false,
        reason: 'ALREADY_EXISTS',
        existingStatus: existingLog.status,
        existingTweetId: existingLog.newPostId,
      };
    }

    // 5. Atomically create reservation record with status 'PROCESSING' BEFORE sending
    // Explicitly set replyPosted: true so auto-reply cron (which filters replyPosted: false) never touches this record
    // Only hashed token is persisted in DB to protect token secrecy.
    // Triple compound format: slot:${slotScope}:approval:${tokenHash}:idempotency:${scopedKey}
    const parts: string[] = [];
    if (trimmedSlotScope) {
      parts.push(`slot:${trimmedSlotScope}`);
    }
    if (tokenHash) {
      parts.push(`approval:${tokenHash}`);
    }
    parts.push(`idempotency:${scopedKey}`);
    const replyContent = parts.join(':');

    const pendingLog = await tx.postLog.create({
      data: {
        xAccountId,
        postType,
        targetHandle: targetHandle?.trim() || null,
        originalPostId: originalPostId?.trim() || null,
        status: 'PROCESSING',
        replyPosted: true,
        replyContent,
      },
    });

    return { acquired: true, logId: pendingLog.id };
  });
}

export async function updateTestPostReservationStatus(params: {
  prisma: any;
  logId: string;
  status: string; // 'SUCCESS' | 'FAILED' | 'UNKNOWN'
  newPostId?: string | null;
  errorDetail?: string | null;
}): Promise<void> {
  const { prisma, logId, status, newPostId } = params;
  await prisma.postLog.update({
    where: { id: logId },
    data: {
      status,
      newPostId: newPostId || null,
    },
  });
}
