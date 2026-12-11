import { PrismaClient, JobStatus, JobType, PostJob } from "@prisma/client";
import { prisma as defaultPrisma } from "../prisma";
import { createJstDate } from "./scheduleCoordinator";
import { createPostJob, markJobCompleted, markJobFailed } from "./jobQueueService";
import { JobPayloadSnapshot } from "./types";
import { decryptSecret } from "../crypto";
import { postScopedQuoteTweet, ScopedQuoteDispatchContext } from "../twitter";
import { TwitterTargetFetcherAdapter, MockTwitterTargetFetcher, OfficialXApiTargetFetcher } from "../twitterTargetAdapter";
import { resolveQuoteTargetAtRuntime } from "./quotePostEnqueuer";
import {
  validateScopedQuoteApproval,
  getScopedQuoteSlotScope,
  ScopedQuoteApprovalError,
  DEFAULT_PHASE7_SLOT_SCOPE,
  ScopedQuoteReadContext,
} from "../scopedQuoteApproval";
import { normalizeTwitterHandle, formatTwitterHandleWithAt } from "../twitterHandle";

export interface EnqueueScopedSingleQuoteOptions {
  xAccountId: string;
  targetHandle: string;
  targetTweetId?: string;
  commentText: string;
  jstDateYmd: string;
  timeHhMm: string;
  order?: "NEWEST" | "OLDEST" | "RANDOM";
  slotScope?: string;
}

export interface EnqueueScopedSingleQuoteResult {
  success: boolean;
  job?: PostJob;
  scheduledAtUtc?: Date;
  errorCode?: string;
  errorMessage?: string;
}

export interface ExecuteScopedSingleQuoteJobOptions {
  jobId: string;
  xAccountId: string;
  targetHandle?: string;
  approvalToken?: string | null;
  allowScopedDispatch: boolean;
  skipApprovalValidation?: boolean; // For local tests
  workerId?: string;
  now?: Date;
  targetFetcher?: TwitterTargetFetcherAdapter;
  clientOverride?: any;
}

export interface ExecuteScopedSingleQuoteJobResult {
  executed: boolean;
  outcome:
    | "SUCCESS"
    | "FAILED"
    | "UNKNOWN_HALTED"
    | "SKIPPED_NOT_CLAIMABLE"
    | "BLOCKED_BY_GATE"
    | "SKIPPED_NO_TARGET_TWEET"
    | "SKIPPED_NOT_DUE";
  jobStatus?: JobStatus;
  tweetId?: string;
  targetTweetId?: string;
  errorCode?: string;
  errorMessage?: string;
  writeApiCalls: number;
  readApiCalls: number;
}

/**
 * Enqueues exactly 1 Quote Post as a single-shot PostJob (maxAttempts = 1)
 * for a specific XAccount and JST schedule slot.
 */
export async function enqueueScopedSingleQuoteJob(
  options: EnqueueScopedSingleQuoteOptions,
  prisma: PrismaClient = defaultPrisma
): Promise<EnqueueScopedSingleQuoteResult> {
  const {
    xAccountId,
    targetHandle,
    targetTweetId,
    commentText,
    jstDateYmd,
    timeHhMm,
    order = "NEWEST",
    slotScope = DEFAULT_PHASE7_SLOT_SCOPE,
  } = options;

  // 1. Verify account exists
  const account = await prisma.xAccount.findUnique({
    where: { id: xAccountId },
  });
  if (!account) {
    return {
      success: false,
      errorCode: "ACCOUNT_NOT_FOUND",
      errorMessage: `指定されたXAccount (${xAccountId}) が存在しません。`,
    };
  }

  // 2. Validate commentText
  const trimmedComment = commentText.trim();
  if (!trimmedComment) {
    return {
      success: false,
      errorCode: "COMMENT_REQUIRED",
      errorMessage: "引用投稿のコメント本文が未指定です。",
    };
  }

  // 3. Interpret JST schedule time into exact UTC Date
  const scheduledAtUtc = createJstDate(jstDateYmd, timeHhMm);
  const cleanTargetHandle = normalizeTwitterHandle(targetHandle);
  if (!cleanTargetHandle) {
    return {
      success: false,
      errorCode: "INVALID_TARGET_HANDLE",
      errorMessage: `引用対象アカウントのハンドル指定が無効です: ${targetHandle}`,
    };
  }
  const idempotencyKey = `scoped_quote_single:${xAccountId}:${cleanTargetHandle}:${slotScope}`;

  const payloadSnapshot: JobPayloadSnapshot = {
    content: trimmedComment,
    targetHandle: `@${cleanTargetHandle}`,
    targetTweetId: targetTweetId ? targetTweetId.trim() : undefined,
    xAccountId,
    jobType: JobType.QUOTE_POST,
    resolveAtRuntime: !targetTweetId,
    order,
    extra: {
      scopedSingleTest: true,
      slotScope,
      order,
      jstDateYmd,
      timeHhMm,
      enqueuedAt: new Date().toISOString(),
    },
  };

  try {
    const job = await createPostJob(
      {
        xAccountId,
        jobType: JobType.QUOTE_POST,
        scheduledAt: scheduledAtUtc,
        idempotencyKey,
        payload: payloadSnapshot,
        maxAttempts: 1, // Strictly 1 attempt maximum (zero auto-retry!)
      },
      prisma
    );

    return {
      success: true,
      job,
      scheduledAtUtc,
    };
  } catch (err: any) {
    if (err?.code === "P2002" || String(err?.message).includes("Unique constraint")) {
      return {
        success: false,
        errorCode: "DUPLICATE_IDEMPOTENCY_KEY",
        errorMessage: "同一の冪等性キーを持つJobが既に存在します。",
      };
    }
    throw err;
  }
}

/**
 * Atomically claims ONLY the single specified quote PostJob using PostgreSQL 'FOR UPDATE SKIP LOCKED'.
 * Requires status = 'PENDING', attemptCount = 0, maxAttempts = 1, and scheduledAt in [now - 10m, now].
 */
export async function claimScopedSingleQuoteJob(
  params: {
    jobId: string;
    xAccountId: string;
    workerId: string;
    now?: Date;
  },
  prisma: PrismaClient = defaultPrisma
): Promise<PostJob | null> {
  const { jobId, xAccountId, workerId, now = new Date() } = params;
  const minScheduledAt = new Date(now.getTime() - 10 * 60 * 1000);

  try {
    const claimed = await prisma.$queryRaw<PostJob[]>`
      WITH target_job AS (
        SELECT "id"
        FROM "PostJob"
        WHERE "id" = ${jobId}
          AND "xAccountId" = ${xAccountId}
          AND "jobType" = 'QUOTE_POST'::"JobType"
          AND "status" = 'PENDING'::"JobStatus"
          AND "scheduledAt" <= (${now}::timestamptz AT TIME ZONE 'UTC')
          AND "scheduledAt" >= (${minScheduledAt}::timestamptz AT TIME ZONE 'UTC')
          AND "attemptCount" = 0
          AND "maxAttempts" = 1
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      UPDATE "PostJob"
      SET "status" = 'PROCESSING'::"JobStatus",
          "lockedAt" = ${now},
          "workerId" = ${workerId},
          "attemptCount" = 1,
          "updatedAt" = ${now}
      FROM target_job
      WHERE "PostJob"."id" = target_job."id"
      RETURNING "PostJob".*;
    `;

    return claimed.length > 0 ? claimed[0] : null;
  } catch (error) {
    // Transactional fallback for unit test mocks
    return await prisma.$transaction(async (tx) => {
      const updateResult = await tx.postJob.updateMany({
        where: {
          id: jobId,
          xAccountId,
          jobType: JobType.QUOTE_POST,
          status: JobStatus.PENDING,
          scheduledAt: { lte: now, gte: minScheduledAt },
          attemptCount: 0,
          maxAttempts: 1,
        },
        data: {
          status: JobStatus.PROCESSING,
          lockedAt: now,
          workerId,
          attemptCount: 1,
          updatedAt: now,
        },
      });

      if (updateResult.count === 0) {
        return null;
      }

      return await tx.postJob.findUnique({ where: { id: jobId } });
    });
  }
}

/**
 * Executes exactly ONE approved Quote PostJob under the Phase 7 scoped security gate.
 */
export async function executeScopedSingleQuoteJob(
  options: ExecuteScopedSingleQuoteJobOptions,
  prisma: PrismaClient = defaultPrisma
): Promise<ExecuteScopedSingleQuoteJobResult> {
  const {
    jobId,
    xAccountId,
    approvalToken,
    allowScopedDispatch,
    skipApprovalValidation = false,
    workerId = `scoped_quote_worker_${Date.now()}`,
    now = new Date(),
    targetFetcher = new OfficialXApiTargetFetcher(),
    clientOverride,
  } = options;

  let readApiCalls = 0;
  let writeApiCalls = 0;

  // 1. Gate Switch Check
  if (!allowScopedDispatch) {
    return {
      executed: false,
      outcome: "BLOCKED_BY_GATE",
      errorCode: "DISPATCH_BLOCKED",
      errorMessage: "allowScopedDispatch is false (fail-closed)",
      writeApiCalls: 0,
      readApiCalls: 0,
    };
  }

  // 2. Fetch Job to verify existence and schedule
  const job = await prisma.postJob.findUnique({
    where: { id: jobId },
  });

  if (!job) {
    return {
      executed: false,
      outcome: "SKIPPED_NOT_CLAIMABLE",
      errorCode: "JOB_NOT_FOUND",
      errorMessage: `Job (${jobId}) が存在しません。`,
      writeApiCalls: 0,
      readApiCalls: 0,
    };
  }

  if (job.xAccountId !== xAccountId) {
    return {
      executed: false,
      outcome: "BLOCKED_BY_GATE",
      errorCode: "ACCOUNT_MISMATCH",
      errorMessage: `JobのアカウントID (${job.xAccountId}) が指定されたアカウント (${xAccountId}) と一致しません。`,
      writeApiCalls: 0,
      readApiCalls: 0,
    };
  }

  // 3. Atomically Claim the Job
  const claimedJob = await claimScopedSingleQuoteJob(
    { jobId, xAccountId, workerId, now },
    prisma
  );

  if (!claimedJob) {
    return {
      executed: false,
      outcome: "SKIPPED_NOT_CLAIMABLE",
      jobStatus: job.status,
      errorCode: "JOB_NOT_CLAIMABLE",
      errorMessage: `Job (${jobId}) を取得できませんでした (status=${job.status}, attemptCount=${job.attemptCount}, scheduledAt=${job.scheduledAt.toISOString()})。`,
      writeApiCalls: 0,
      readApiCalls: 0,
    };
  }

  const payload = (claimedJob.payload as unknown as JobPayloadSnapshot) || {};
  let targetTweetId = payload.targetTweetId;
  const targetHandle = payload.targetHandle || options.targetHandle;

  // 4. Runtime Target Tweet Resolution (if not yet determined)
  if (!payload.resolveAtRuntime && targetTweetId) {
    // Tweet ID is already resolved and frozen in DB. Re-fetching/re-lottery is strictly prohibited.
    console.log(`[ScopedQuote] Using existing frozen target tweet: ${targetTweetId}`);
  } else if (payload.resolveAtRuntime || !targetTweetId) {
    readApiCalls++;

    // Construct strictly scoped read execution context (server-verified, non-forgeable)
    const effectiveSlotScope = (payload.extra?.slotScope as string) || getScopedQuoteSlotScope();
    const effectiveTargetHandle = targetHandle || payload.targetHandle || "";
    const scopedQuoteReadContext: ScopedQuoteReadContext = {
      xAccountId,
      jobId: claimedJob.id,
      targetHandle: effectiveTargetHandle,
      slotScope: effectiveSlotScope,
      approvalToken: options.approvalToken,
      now,
    };

    const resolveRes = await resolveQuoteTargetAtRuntime(
      {
        jobId: claimedJob.id,
        xAccountId,
        order: payload.order || "NEWEST",
        targetAccountHandleOverride: effectiveTargetHandle,
        fetcherAdapter: targetFetcher,
        scopedQuoteContext: scopedQuoteReadContext,
      },
      prisma
    );

    if (!resolveRes.success || !resolveRes.selectedTweet) {
      const isBlocked =
        resolveRes.errorCode === "DISPATCH_BLOCKED" ||
        resolveRes.skippedReason === "DISPATCH_BLOCKED";
      const isNoTweets = resolveRes.errorCode === "NO_TWEETS_MATCHING_FILTER";
      const isNoSafeTweets = resolveRes.errorCode === "NO_SAFE_UNQUOTED_CANDIDATE_TWEETS";

      const finalErrorCode = resolveRes.errorCode || "TARGET_FETCH_SKIPPED";
      const finalErrorMessage = resolveRes.skippedReason || "引用元ツイートの直前取得に失敗したためスキップしました";

      await markJobFailed(
        claimedJob.id,
        {
          errorCode: finalErrorCode,
          errorMessage: finalErrorMessage,
        },
        prisma
      );

      const logStatus = isBlocked ? "BLOCKED" : (isNoTweets || isNoSafeTweets ? "SKIPPED" : "FAILED");
      await prisma.postLog.create({
        data: {
          xAccountId,
          postType: JobType.QUOTE_POST,
          targetHandle: resolveRes.chosenTargetHandle || targetHandle || null,
          newPostId: null,
          status: logStatus,
          replyContent: `Phase 7 引用元直前取得結果 [${finalErrorCode}]: ${finalErrorMessage}`,
        },
      }).catch(() => {});

      const outcome = isBlocked
        ? "BLOCKED_BY_GATE"
        : (isNoTweets || isNoSafeTweets ? "SKIPPED_NO_TARGET_TWEET" : "FAILED");

      return {
        executed: false,
        outcome,
        jobStatus: JobStatus.FAILED,
        errorCode: finalErrorCode,
        errorMessage: finalErrorMessage,
        writeApiCalls: 0,
        readApiCalls,
      };
    }

    targetTweetId = resolveRes.selectedTweet.id;
    payload.targetTweetId = targetTweetId;
    payload.targetHandle = resolveRes.chosenTargetHandle;
    payload.resolveAtRuntime = false; // Frozen!
    payload.extra = {
      ...(payload.extra || {}),
      targetTweetText: resolveRes.selectedTweet.text,
      targetTweetCreatedAt: resolveRes.selectedTweet.createdAt,
      resolvedAt: new Date().toISOString(),
      readCostUsd: resolveRes.readCostUsd,
    };

    await prisma.postJob.update({
      where: { id: claimedJob.id },
      data: { payload: payload as any },
    });
  }

  // 5. Server Approval Validation
  let approvedSlotScope = getScopedQuoteSlotScope();
  let tokenHash = "";
  if (!skipApprovalValidation) {
    try {
      const valResult = validateScopedQuoteApproval({
        xAccountId,
        targetTweetId,
        jobId: claimedJob.id,
        content: payload.content,
        targetHandle: payload.targetHandle,
        approvalToken,
        now,
      });
      approvedSlotScope = valResult.approvedSlotScope;
      tokenHash = valResult.tokenHash;
    } catch (err: any) {
      const errCode = err instanceof ScopedQuoteApprovalError ? err.code : "APPROVAL_VALIDATION_FAILED";
      await markJobFailed(
        claimedJob.id,
        {
          errorCode: errCode,
          errorMessage: `承認検証に失敗しました: ${err.message}`,
        },
        prisma
      );

      return {
        executed: false,
        outcome: "BLOCKED_BY_GATE",
        jobStatus: JobStatus.FAILED,
        targetTweetId,
        errorCode: errCode,
        errorMessage: err.message,
        writeApiCalls: 0,
        readApiCalls,
      };
    }
  }

  // 6. Account & Credential Retrieval
  const account = await prisma.xAccount.findUnique({
    where: { id: xAccountId },
  });

  if (!account || !account.apiKey || !account.apiSecret || !account.accessToken || !account.accessSecret) {
    await markJobFailed(
      claimedJob.id,
      {
        errorCode: "MISSING_CREDENTIALS",
        errorMessage: "Xアカウントの認証情報が存在しません。",
      },
      prisma
    );
    return {
      executed: false,
      outcome: "FAILED",
      jobStatus: JobStatus.FAILED,
      targetTweetId,
      errorCode: "MISSING_CREDENTIALS",
      errorMessage: "Xアカウントの認証情報が存在しません。",
      writeApiCalls: 0,
      readApiCalls,
    };
  }

  const rawApiKey = decryptSecret(account.apiKey);
  const rawApiSecret = decryptSecret(account.apiSecret);
  const rawAccessToken = decryptSecret(account.accessToken);
  const rawAccessSecret = decryptSecret(account.accessSecret);

  // 7. Execute Quote Posting via postScopedQuoteTweet
  const scopedContext: ScopedQuoteDispatchContext = {
    xAccountId,
    targetTweetId,
    jobId: claimedJob.id,
    targetHandle: payload.targetHandle,
    approvalToken: approvalToken || undefined,
    now,
  };

  writeApiCalls++;
  const postRes = await postScopedQuoteTweet(
    {
      apiKey: rawApiKey,
      apiSecret: rawApiSecret,
      accessToken: rawAccessToken,
      accessSecret: rawAccessSecret,
      text: payload.content,
      quoteTweetId: targetTweetId,
    },
    scopedContext,
    clientOverride
  );

  // 8. Handle Post Result
  if (postRes.success && postRes.tweetId) {
    await markJobCompleted(
      claimedJob.id,
      { publishedTweetId: postRes.tweetId },
      now,
      prisma
    );

    await prisma.postLog.create({
      data: {
        xAccountId,
        postType: JobType.QUOTE_POST,
        targetHandle: payload.targetHandle || null,
        originalPostId: targetTweetId,
        newPostId: postRes.tweetId,
        status: "SUCCESS",
        replyContent: `slot:${approvedSlotScope}:approval:${tokenHash || "ok"}:job:${claimedJob.id}:quote:${targetTweetId}`,
      },
    }).catch(() => {});

    return {
      executed: true,
      outcome: "SUCCESS",
      jobStatus: JobStatus.COMPLETED,
      tweetId: postRes.tweetId,
      targetTweetId,
      writeApiCalls,
      readApiCalls,
    };
  } else {
    const isUnknown = postRes.outcomeStatus === "UNKNOWN";
    const outcome = isUnknown ? "UNKNOWN_HALTED" : "FAILED";
    const errCode = postRes.errorCode || (isUnknown ? "NETWORK_ERROR" : "POST_FAILED");
    const errMsg = postRes.errorMessage || "引用投稿の送信に失敗しました。";

    await markJobFailed(
      claimedJob.id,
      {
        errorCode: errCode,
        errorMessage: errMsg,
      },
      prisma
    );

    await prisma.postLog.create({
      data: {
        xAccountId,
        postType: JobType.QUOTE_POST,
        targetHandle: payload.targetHandle || null,
        originalPostId: targetTweetId,
        newPostId: null,
        status: "FAILED",
        replyContent: `slot:${approvedSlotScope}:err:${errCode}:job:${claimedJob.id}:quote:${targetTweetId}`,
      },
    }).catch(() => {});

    return {
      executed: false,
      outcome,
      jobStatus: JobStatus.FAILED,
      targetTweetId,
      errorCode: errCode,
      errorMessage: errMsg,
      writeApiCalls,
      readApiCalls,
    };
  }
}
