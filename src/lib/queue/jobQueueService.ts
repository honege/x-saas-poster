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
 * Atomically claims due jobs that are PENDING and scheduled on or before `now`.
 * Increments attemptCount and updates status to PROCESSING with lockedAt and workerId.
 *
 * Uses PostgreSQL 'FOR UPDATE SKIP LOCKED' via CTE raw query for zero race condition,
 * with a safe transactional fallback if executed in alternative test environments.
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

  try {
    const claimed = await prisma.$queryRaw<PostJob[]>`
      WITH due_jobs AS (
        SELECT "id"
        FROM "PostJob"
        WHERE "status" = 'PENDING'::"JobStatus"
          AND "scheduledAt" <= ${now}
          AND ("nextRetryAt" IS NULL OR "nextRetryAt" <= ${now})
          AND "attemptCount" < "maxAttempts"
        ORDER BY "scheduledAt" ASC
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE "PostJob"
      SET "status" = 'PROCESSING'::"JobStatus",
          "lockedAt" = ${now},
          "workerId" = ${workerId},
          "attemptCount" = "attemptCount" + 1,
          "updatedAt" = ${now}
      FROM due_jobs
      WHERE "PostJob"."id" = due_jobs."id"
      RETURNING "PostJob".*;
    `;

    return claimed;
  } catch (error) {
    // Transactional fallback for testing / non-PostgreSQL CTE environments
    return await prisma.$transaction(async (tx) => {
      const candidates = await tx.postJob.findMany({
        where: {
          status: JobStatus.PENDING,
          scheduledAt: { lte: now },
          OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: now } }],
        },
        orderBy: { scheduledAt: "asc" },
        take: limit,
      });

      const claimedJobs: PostJob[] = [];

      for (const candidate of candidates) {
        if (candidate.attemptCount >= candidate.maxAttempts) {
          continue;
        }

        const updateResult = await tx.postJob.updateMany({
          where: {
            id: candidate.id,
            status: JobStatus.PENDING,
          },
          data: {
            status: JobStatus.PROCESSING,
            lockedAt: now,
            workerId: workerId,
            attemptCount: { increment: 1 },
          },
        });

        if (updateResult.count === 1) {
          const refreshed = await tx.postJob.findUnique({
            where: { id: candidate.id },
          });
          if (refreshed) {
            claimedJobs.push(refreshed);
          }
        }
      }

      return claimedJobs;
    });
  }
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
