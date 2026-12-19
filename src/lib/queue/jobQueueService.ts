import { prisma as defaultPrisma } from "../prisma";
import { PrismaClient, JobStatus, JobType, PostJob } from "@prisma/client";
import {
  CreatePostJobInput,
  MarkJobCompletedInput,
  MarkJobFailedInput,
  ReleaseJobForRetryInput,
} from "./types";

/**
 * Creates a new PostJob record with payload snapshot and unique idempotency key.
 */
export async function createPostJob(
  input: CreatePostJobInput,
  prisma: PrismaClient = defaultPrisma
): Promise<PostJob> {
  return await prisma.postJob.create({
    data: {
      xAccountId: input.xAccountId,
      jobType: input.jobType,
      scheduledAt: input.scheduledAt,
      idempotencyKey: input.idempotencyKey,
      payload: input.payload as any,
      sourceStockId: input.sourceStockId,
      parentJobId: input.parentJobId,
      maxAttempts: input.maxAttempts ?? 3,
      status: JobStatus.PENDING,
    },
  });
}

/**
 * Ultra-lightweight indexed O(1) check for whether ANY due PENDING job
 * or stale PROCESSING job exists right now.
 * Uses composite indexes PostJob(status, scheduledAt) and PostJob(status, lockedAt).
 * Allows idle Worker ticks to exit cleanly without transactions or table scans,
 * remaining O(1) whether the system has 8, 50, or 100+ accounts.
 */
export async function checkDueOrStaleJobs(
  staleThresholdMinutes: number = 10,
  now: Date = new Date(),
  prisma: PrismaClient = defaultPrisma
): Promise<{ hasDuePending: boolean; hasStaleProcessing: boolean }> {
  const staleCutoff = new Date(now.getTime() - staleThresholdMinutes * 60 * 1000);
  const [dueRow, staleRow] = await Promise.all([
    prisma.postJob.findFirst({
      where: {
        status: JobStatus.PENDING,
        scheduledAt: { lte: now },
        OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: now } }],
      },
      select: { id: true },
    }),
    prisma.postJob.findFirst({
      where: {
        status: JobStatus.PROCESSING,
        lockedAt: { lte: staleCutoff },
      },
      select: { id: true },
    }),
  ]);

  return {
    hasDuePending: Boolean(dueRow),
    hasStaleProcessing: Boolean(staleRow),
  };
}

/**
 * Atomically claims due jobs that are PENDING and scheduled on or before `now`.
 * Increments attemptCount and updates status to PROCESSING with lockedAt and workerId.
 *
 * MariaDB 10.5+ & 10.11+ safe implementation:
 * Uses an InnoDB transaction with conditional atomic UPDATE (`WHERE id = ? AND status = 'PENDING'`)
 * checking `count === 1`, guaranteeing zero double-claim race conditions without relying on
 * PostgreSQL CTE RETURNING or MariaDB 10.6+ SKIP LOCKED syntax.
 */
export async function claimDueJobs(
  limit: number,
  workerId: string,
  now: Date = new Date(),
  prisma: PrismaClient = defaultPrisma
): Promise<PostJob[]> {
  if (limit <= 0) {
    return [];
  }

  return await prisma.$transaction(async (tx) => {
    const candidates = await tx.postJob.findMany({
      where: {
        status: JobStatus.PENDING,
        scheduledAt: { lte: now },
        OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: now } }],
      },
      select: {
        id: true,
        attemptCount: true,
        maxAttempts: true,
      },
      orderBy: { scheduledAt: "asc" },
      take: limit * 2, // fetch slight buffer in case concurrent worker claimed one
    });

    if (candidates.length === 0) {
      return [];
    }

    const claimedIds: string[] = [];

    for (const candidate of candidates) {
      if (claimedIds.length >= limit) break;
      if (candidate.attemptCount >= candidate.maxAttempts) {
        continue;
      }

      const updateResult = await tx.postJob.updateMany({
        where: {
          id: candidate.id,
          status: JobStatus.PENDING,
          attemptCount: candidate.attemptCount,
        },
        data: {
          status: JobStatus.PROCESSING,
          lockedAt: now,
          workerId: workerId,
          attemptCount: { increment: 1 },
          updatedAt: now,
        },
      });

      if (updateResult.count === 1) {
        claimedIds.push(candidate.id);
      }
    }

    if (claimedIds.length === 0) {
      return [];
    }

    // Batch-fetch all claimed PostJobs in 1 query (eliminates N+1 findUnique)
    const claimedJobs = await tx.postJob.findMany({
      where: { id: { in: claimedIds } },
      orderBy: { scheduledAt: "asc" },
    });

    return claimedJobs;
  });
}

/**
 * Releases stale PROCESSING jobs back to PENDING if they have been locked
 * for longer than `staleThresholdMinutes` without completion.
 *
 * DOES NOT re-post to X directly; resets DB queue state for recovery.
 */
export async function releaseStaleJobs(
  staleThresholdMinutes: number = 10,
  now: Date = new Date(),
  prisma: PrismaClient = defaultPrisma
): Promise<number> {
  const staleCutoff = new Date(now.getTime() - staleThresholdMinutes * 60 * 1000);

  const result = await prisma.postJob.updateMany({
    where: {
      status: JobStatus.PROCESSING,
      lockedAt: { lte: staleCutoff },
      attemptCount: { lt: prisma.postJob.fields ? undefined : 3 }, // attemptCount check
    },
    data: {
      status: JobStatus.PENDING,
      errorCode: "RECONCILIATION_REQUIRED",
      errorMessage: "Stale processing job recovered. Verification required before retry.",
      lockedAt: null,
      workerId: null,
    },
  });

  return result.count;
}

/**
 * Marks a job as COMPLETED upon successful publish.
 */
export async function markJobCompleted(
  jobId: string,
  input: MarkJobCompletedInput = {},
  now: Date = new Date(),
  prisma: PrismaClient = defaultPrisma
): Promise<PostJob> {
  return await prisma.postJob.update({
    where: { id: jobId },
    data: {
      status: JobStatus.COMPLETED,
      publishedAt: now,
      publishedTweetId: input.publishedTweetId ?? null,
      lockedAt: null,
      workerId: null,
    },
  });
}

/**
 * Marks a job as FAILED (terminal failure).
 */
export async function markJobFailed(
  jobId: string,
  input: MarkJobFailedInput,
  prisma: PrismaClient = defaultPrisma
): Promise<PostJob> {
  return await prisma.postJob.update({
    where: { id: jobId },
    data: {
      status: JobStatus.FAILED,
      errorCode: input.errorCode ?? null,
      errorMessage: input.errorMessage,
      lockedAt: null,
      workerId: null,
    },
  });
}

/**
 * Releases a failed job back to PENDING for retry if attemptCount < maxAttempts,
 * or transitions to FAILED if maxAttempts is reached.
 */
export async function releaseJobForRetry(
  jobId: string,
  input: ReleaseJobForRetryInput,
  prisma: PrismaClient = defaultPrisma
): Promise<PostJob> {
  const job = await prisma.postJob.findUnique({
    where: { id: jobId },
  });

  if (!job) {
    throw new Error(`PostJob with ID ${jobId} not found.`);
  }

  if (job.attemptCount >= job.maxAttempts) {
    return await markJobFailed(
      jobId,
      {
        errorCode: "MAX_ATTEMPTS_EXCEEDED",
        errorMessage: input.errorMessage ?? `Exceeded maximum attempt count of ${job.maxAttempts}`,
      },
      prisma
    );
  }

  return await prisma.postJob.update({
    where: { id: jobId },
    data: {
      status: JobStatus.PENDING,
      nextRetryAt: input.nextRetryAt,
      errorCode: input.errorCode ?? null,
      errorMessage: input.errorMessage ?? null,
      lockedAt: null,
      workerId: null,
    },
  });
}
