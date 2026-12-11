import { PrismaClient, JobStatus, JobType, PostJob } from "@prisma/client";
import { prisma as defaultPrisma } from "../prisma";
import { createJstDate } from "./scheduleCoordinator";
import { createPostJob, markJobCompleted, markJobFailed } from "./jobQueueService";
import { JobPayloadSnapshot } from "./types";
import { decryptSecret } from "../crypto";
import { TwitterPosterAdapter } from "./workerService";
import { postScopedStockTweet, ScopedStockDispatchContext } from "../twitter";
import {
  validateScopedStockApproval,
  acquireScopedStockReservation,
  updateScopedStockReservationStatus,
  ScopedStockApprovalError,
} from "../scopedStockApproval";

export interface EnqueueScopedSingleStockOptions {
  xAccountId: string;
  stockId: string;
  jstDateYmd: string; // "YYYY-MM-DD"
  timeHhMm: string;   // "HH:MM" in JST
  expectedText?: string;
}

export interface EnqueueScopedSingleStockResult {
  success: boolean;
  job?: PostJob;
  scheduledAtUtc?: Date;
  errorCode?: string;
  errorMessage?: string;
}

export interface ExecuteScopedSingleJobOptions {
  jobId: string;
  xAccountId: string;
  sourceStockId: string;
  approvalToken?: string | null;
  expectedText?: string;
  allowScopedDispatch: boolean;
  skipApprovalValidation?: boolean; // For testing without environment tokens
  workerId?: string;
  now?: Date;
  posterAdapter?: TwitterPosterAdapter;
}

export interface ExecuteScopedSingleJobResult {
  executed: boolean;
  outcome:
    | "SUCCESS"
    | "FAILED"
    | "UNKNOWN_HALTED"
    | "SKIPPED_NOT_CLAIMABLE"
    | "SKIPPED_ALREADY_POSTED"
    | "BLOCKED_BY_GATE"
    | "SKIPPED_NOT_DUE";
  jobStatus?: JobStatus;
  tweetId?: string;
  errorCode?: string;
  errorMessage?: string;
  writeApiCalls: number;
  readApiCalls: number;
}

const defaultScopedPosterAdapter: TwitterPosterAdapter = {
  postTweet: async (params, scopedContext?: ScopedStockDispatchContext) => {
    const res = await postScopedStockTweet(
      {
        apiKey: params.apiKey,
        apiSecret: params.apiSecret,
        accessToken: params.accessToken,
        accessSecret: params.accessSecret,
        text: params.text,
      },
      scopedContext
    );
    return {
      success: res.success,
      tweetId: res.tweetId,
      error: res.success
        ? undefined
        : {
            code: res.outcomeStatus === "UNKNOWN" ? "NETWORK_ERROR" : res.errorCode,
            errorCode: res.errorCode,
            message: res.errorMessage,
          },
    };
  },
};

/**
 * Enqueues exactly 1 NormalPostStock as a single-shot PostJob (maxAttempts = 1)
 * for a specific XAccount and JST schedule slot, without touching any other account or stock.
 */
export async function enqueueScopedSingleStockJob(
  options: EnqueueScopedSingleStockOptions,
  prisma: PrismaClient = defaultPrisma
): Promise<EnqueueScopedSingleStockResult> {
  const { xAccountId, stockId, jstDateYmd, timeHhMm, expectedText } = options;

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

  // 2. Verify stock exists and belongs strictly to this xAccountId
  const stock = await prisma.normalPostStock.findFirst({
    where: {
      id: stockId,
      xAccountId,
    },
  });
  if (!stock) {
    return {
      success: false,
      errorCode: "STOCK_NOT_FOUND_OR_ACCOUNT_MISMATCH",
      errorMessage: `指定されたストック (${stockId}) が存在しないか、対象アカウント (${xAccountId}) に属していません。`,
    };
  }

  // 3. Reject if already posted
  if (stock.isPosted) {
    return {
      success: false,
      errorCode: "STOCK_ALREADY_POSTED",
      errorMessage: "このストックは既に投稿済み (isPosted=true) のため再使用できません。",
    };
  }

  // 4. Verify expected text match if specified
  const trimmedContent = stock.content.trim();
  if (!trimmedContent) {
    return {
      success: false,
      errorCode: "EMPTY_CONTENT",
      errorMessage: "ストック本文が空です。",
    };
  }
  if (expectedText !== undefined && trimmedContent !== expectedText.trim()) {
    return {
      success: false,
      errorCode: "TEXT_MISMATCH",
      errorMessage: `ストック本文が承認されたテスト本文と一致しません。`,
    };
  }

  // 5. Enforce plain-text only (no media, no thread reply, no URLs)
  if (
    (stock.mediaUrls && stock.mediaUrls.trim() !== "") ||
    (stock.replyContent && stock.replyContent.trim() !== "") ||
    (stock.replyMediaUrls && stock.replyMediaUrls.trim() !== "") ||
    /https?:\/\//i.test(trimmedContent)
  ) {
    return {
      success: false,
      errorCode: "UNSAFE_MEDIA_OR_URL_OR_REPLY_FORBIDDEN",
      errorMessage: "1件限定通常テキスト検証ではURL・画像・動画・スレッド自己リプライを含むストックは禁止されています。",
    };
  }

  // 6. Check that no PostJob already references this sourceStockId
  const existingJobForStock = await prisma.postJob.findFirst({
    where: {
      sourceStockId: stock.id,
    },
  });
  if (existingJobForStock) {
    return {
      success: false,
      errorCode: "STOCK_ALREADY_RESERVED_OR_USED",
      errorMessage: `このストック (${stock.id}) は既にJob (${existingJobForStock.id}, status=${existingJobForStock.status}) に割り当て済みです。`,
    };
  }

  // 7. Interpret JST schedule time into exact UTC Date
  const scheduledAtUtc = createJstDate(jstDateYmd, timeHhMm);
  const idempotencyKey = `scoped_stock_single:${xAccountId}:${stock.id}`;

  const payloadSnapshot: JobPayloadSnapshot = {
    content: trimmedContent,
    sourceStockId: stock.id,
    xAccountId,
    jobType: JobType.NORMAL_POST,
    extra: {
      scopedSingleTest: true,
      jstDateYmd,
      timeHhMm,
      enqueuedAt: new Date().toISOString(),
    },
  };

  try {
    const job = await createPostJob(
      {
        xAccountId,
        jobType: JobType.NORMAL_POST,
        scheduledAt: scheduledAtUtc,
        idempotencyKey,
        payload: payloadSnapshot,
        sourceStockId: stock.id,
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
 * Atomically claims ONLY the single specified PostJob using PostgreSQL 'FOR UPDATE SKIP LOCKED'.
 * Requires status = 'PENDING', attemptCount = 0, maxAttempts = 1, and scheduledAt <= now.
 * Never claims any other account's job or any other job ID.
 */
export async function claimScopedSingleJob(
  params: {
    jobId: string;
    xAccountId: string;
    sourceStockId: string;
    workerId: string;
    now?: Date;
  },
  prisma: PrismaClient = defaultPrisma
): Promise<PostJob | null> {
  const { jobId, xAccountId, sourceStockId, workerId, now = new Date() } = params;
  const minScheduledAt = new Date(now.getTime() - 10 * 60 * 1000);

  try {
    const rawJob = await prisma.postJob.findUnique({ where: { id: jobId } });
    const claimed = await prisma.$queryRaw<PostJob[]>`
      WITH target_job AS (
        SELECT "id"
        FROM "PostJob"
        WHERE "id" = ${jobId}
          AND "xAccountId" = ${xAccountId}
          AND "sourceStockId" = ${sourceStockId}
          AND "jobType" = 'NORMAL_POST'::"JobType"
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
          sourceStockId,
          jobType: JobType.NORMAL_POST,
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
        },
      });

      if (updateResult.count !== 1) {
        return null;
      }

      return await tx.postJob.findUnique({
        where: { id: jobId },
      });
    });
  }
}

/**
 * Executes ONLY the single scoped NORMAL_POST job for the specified account & stock.
 * - Does NOT enable global Cron or global X_API_DISPATCH_ENABLED.
 * - Never touches other accounts' jobs or QUOTE_POST / BUZZ_REPLY jobs.
 * - Calls Write API at most once (Paid Read API = 0).
 * - On failure or network timeout (UNKNOWN), immediately halts in FAILED status without retry.
 */
export async function executeScopedSingleNormalJob(
  options: ExecuteScopedSingleJobOptions,
  prisma: PrismaClient = defaultPrisma
): Promise<ExecuteScopedSingleJobResult> {
  const {
    jobId,
    xAccountId,
    sourceStockId,
    expectedText,
    allowScopedDispatch,
    workerId = `scoped_worker_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    now = new Date(),
    posterAdapter = defaultScopedPosterAdapter,
  } = options;

  if (!allowScopedDispatch) {
    return {
      executed: false,
      outcome: "BLOCKED_BY_GATE",
      errorCode: "SCOPED_DISPATCH_NOT_ALLOWED",
      errorMessage: "1件限定実行ゲートが許可されていません (allowScopedDispatch !== true)。",
      writeApiCalls: 0,
      readApiCalls: 0,
    };
  }

  // Pre-fetch stock for server-side validation
  const stock = await prisma.normalPostStock.findUnique({
    where: { id: sourceStockId },
  });

  if (!stock || stock.xAccountId !== xAccountId) {
    return {
      executed: false,
      outcome: "FAILED",
      jobStatus: JobStatus.FAILED,
      errorCode: "STOCK_MISSING_OR_MISMATCH",
      errorMessage: "紐づくストックが存在しないかアカウントが一致しません。",
      writeApiCalls: 0,
      readApiCalls: 0,
    };
  }

  let approvedSlotScope: string = "phase6_single_stock_test_20261022";
  let tokenHash: string = "dummy_token_hash";

  // Server-side approval check (Required unless skipApprovalValidation=true for pure unit tests)
  if (!options.skipApprovalValidation) {
    try {
      const approval = validateScopedStockApproval({
        xAccountId,
        stockId: sourceStockId,
        jobId,
        content: stock.content,
        approvalToken: options.approvalToken,
        now,
      });
      approvedSlotScope = approval.approvedSlotScope;
      tokenHash = approval.tokenHash;
    } catch (approvalErr: any) {
      return {
        executed: false,
        outcome: "BLOCKED_BY_GATE",
        errorCode: approvalErr?.code || "APPROVAL_VALIDATION_FAILED",
        errorMessage: approvalErr?.message || "サーバー側承認検証に失敗しました。",
        writeApiCalls: 0,
        readApiCalls: 0,
      };
    }
  }

  // Pre-check: Verify schedule time constraints for PENDING job
  const targetJobPrecheck = await prisma.postJob.findUnique({
    where: { id: jobId },
    select: {
      id: true,
      status: true,
      scheduledAt: true,
    },
  });

  if (targetJobPrecheck && targetJobPrecheck.status === JobStatus.PENDING) {
    // 1. Lower bound: now < scheduledAt -> SKIPPED_NOT_DUE
    if (targetJobPrecheck.scheduledAt > now) {
      return {
        executed: false,
        outcome: "SKIPPED_NOT_DUE",
        errorCode: "JOB_NOT_DUE",
        errorMessage: `予約時刻 (${targetJobPrecheck.scheduledAt.toISOString()}) に達していません (現在: ${now.toISOString()})。`,
        writeApiCalls: 0,
        readApiCalls: 0,
      };
    }

    // 2. Upper bound: now > scheduledAt + 10 minutes -> SKIPPED_NOT_CLAIMABLE (JOB_SCHEDULE_EXPIRED)
    const MAX_SCHEDULE_DRIFT_MS = 10 * 60 * 1000;
    if (now.getTime() > targetJobPrecheck.scheduledAt.getTime() + MAX_SCHEDULE_DRIFT_MS) {
      return {
        executed: false,
        outcome: "SKIPPED_NOT_CLAIMABLE",
        errorCode: "JOB_SCHEDULE_EXPIRED",
        errorMessage: `予約時刻 (${targetJobPrecheck.scheduledAt.toISOString()}) から許容時間 (10分) を超過したため、安全のため送信を遮断しました (現在: ${now.toISOString()})。`,
        writeApiCalls: 0,
        readApiCalls: 0,
      };
    }
  }

  let reservationLogId: string | null = null;

  // Advisory lock reservation (Required unless skipApprovalValidation=true for pure unit tests)
  if (!options.skipApprovalValidation) {
    try {
      const reservation = await acquireScopedStockReservation({
        prisma,
        xAccountId,
        stockId: sourceStockId,
        jobId,
        slotScope: approvedSlotScope,
        tokenHash: tokenHash,
      });

      if (!reservation.acquired) {
        return {
          executed: false,
          outcome: "BLOCKED_BY_GATE",
          errorCode: reservation.reason,
          errorMessage: `実行枠の獲得に失敗しました (${reservation.reason}): 同一枠・同一承認・同一Jobが既に使用済み、または並行リクエストです。`,
          writeApiCalls: 0,
          readApiCalls: 0,
        };
      }

      reservationLogId = reservation.logId;
    } catch (lockErr: any) {
      return {
        executed: false,
        outcome: "BLOCKED_BY_GATE",
        errorCode: "LOCK_ACQUISITION_FAILED",
        errorMessage: lockErr?.message || "アドバイザリロックの獲得に失敗しました。",
        writeApiCalls: 0,
        readApiCalls: 0,
      };
    }
  }

  // 1. Atomic Claim of the exact target job
  const claimedJob = await claimScopedSingleJob(
    {
      jobId,
      xAccountId,
      sourceStockId,
      workerId,
      now,
    },
    prisma
  );

  if (!claimedJob) {
    if (reservationLogId) {
      await prisma.postLog.delete({ where: { id: reservationLogId } }).catch(() => {});
    }
    return {
      executed: false,
      outcome: "SKIPPED_NOT_CLAIMABLE",
      errorCode: "JOB_NOT_CLAIMABLE",
      errorMessage: "対象Jobが他Worker取得済み・または条件不一致のため取得できませんでした。",
      writeApiCalls: 0,
      readApiCalls: 0,
    };
  }

  let writeApiCalls = 0;
  const readApiCalls = 0;

  try {
    // 2. Verify stock state before dispatch (prevent reuse of posted stock)
    if (stock.isPosted) {
      await markJobCompleted(
        claimedJob.id,
        { publishedTweetId: "ALREADY_POSTED_SKIPPED" },
        now,
        prisma
      );
      if (reservationLogId) {
        await updateScopedStockReservationStatus({
          prisma,
          logId: reservationLogId,
          status: "SUCCESS",
          newPostId: "ALREADY_POSTED_SKIPPED",
        }).catch(() => {});
      }
      return {
        executed: false,
        outcome: "SKIPPED_ALREADY_POSTED",
        jobStatus: JobStatus.COMPLETED,
        tweetId: "ALREADY_POSTED_SKIPPED",
        writeApiCalls: 0,
        readApiCalls: 0,
      };
    }

    // 3. Validate payload snapshot
    const payload = (claimedJob.payload as unknown as JobPayloadSnapshot) || ({} as JobPayloadSnapshot);
    const content = (payload.content ?? "").trim();

    if (
      !content ||
      (expectedText !== undefined && content !== expectedText.trim()) ||
      payload.targetTweetId ||
      (payload.mediaUrls && payload.mediaUrls.length > 0) ||
      payload.replyContent ||
      (payload.replyMediaUrls && payload.replyMediaUrls.length > 0) ||
      /https?:\/\//i.test(content)
    ) {
      await markJobFailed(
        claimedJob.id,
        {
          errorCode: "PAYLOAD_VALIDATION_FAILED",
          errorMessage: "ペイロード検証エラー: 承認外の本文または禁止要素(引用/URL/メディア/リプ)が含まれています。",
        },
        prisma
      );
      return {
        executed: false,
        outcome: "FAILED",
        jobStatus: JobStatus.FAILED,
        errorCode: "PAYLOAD_VALIDATION_FAILED",
        writeApiCalls: 0,
        readApiCalls: 0,
      };
    }

    // 4. Fetch account credentials
    const account = await prisma.xAccount.findUnique({
      where: { id: xAccountId },
    });

    if (!account || !account.apiKey || !account.apiSecret || !account.accessToken || !account.accessSecret) {
      await markJobFailed(
        claimedJob.id,
        {
          errorCode: "MISSING_CREDENTIALS",
          errorMessage: "XAccountの認証情報が存在しません。",
        },
        prisma
      );
      return {
        executed: false,
        outcome: "FAILED",
        jobStatus: JobStatus.FAILED,
        errorCode: "MISSING_CREDENTIALS",
        writeApiCalls: 0,
        readApiCalls: 0,
      };
    }

    const rawApiKey = decryptSecret(account.apiKey);
    const rawApiSecret = decryptSecret(account.apiSecret);
    const rawAccessToken = decryptSecret(account.accessToken);
    const rawAccessSecret = decryptSecret(account.accessSecret);

    // 5. Execute at most 1 Write API call (strictly plain text, no quote, no media, no reply)
    writeApiCalls = 1;
    let postResult: { success: boolean; tweetId?: string; error?: any };
    try {
      const scopedDispatchContext: ScopedStockDispatchContext = {
        xAccountId,
        stockId: sourceStockId,
        jobId: claimedJob.id,
        approvalToken: options.approvalToken || process.env.X_SCOPED_STOCK_APPROVAL_TOKEN || "",
        now,
      };

      postResult = await posterAdapter.postTweet(
        {
          apiKey: rawApiKey,
          apiSecret: rawApiSecret,
          accessToken: rawAccessToken,
          accessSecret: rawAccessSecret,
          text: content,
        },
        scopedDispatchContext
      );
    } catch (adapterErr: any) {
      postResult = {
        success: false,
        error: {
          code: "NETWORK_ERROR",
          message: adapterErr?.message || String(adapterErr),
        },
      };
    }

    // 6. Handle Success
    if (postResult.success && postResult.tweetId) {
      await markJobCompleted(
        claimedJob.id,
        { publishedTweetId: postResult.tweetId },
        now,
        prisma
      );

      await prisma.normalPostStock.update({
        where: { id: sourceStockId },
        data: { isPosted: true },
      });

      await prisma.xAccount.update({
        where: { id: xAccountId },
        data: { dailyPostCount: { increment: 1 } },
      }).catch(() => {});

      if (reservationLogId) {
        await updateScopedStockReservationStatus({
          prisma,
          logId: reservationLogId,
          status: "SUCCESS",
          newPostId: postResult.tweetId,
        });
      } else {
        await prisma.postLog.create({
          data: {
            xAccountId,
            postType: JobType.NORMAL_POST,
            originalPostId: null,
            targetHandle: null,
            newPostId: postResult.tweetId,
            status: "SUCCESS",
            replyPosted: true,
            replyContent: `scoped_stock_job:${claimedJob.id}:stock:${sourceStockId}`,
            replyMediaUrls: null,
          },
        });
      }

      return {
        executed: true,
        outcome: "SUCCESS",
        jobStatus: JobStatus.COMPLETED,
        tweetId: postResult.tweetId,
        writeApiCalls,
        readApiCalls,
      };
    }

    // 7. Handle Failure or UNKNOWN -> Strictly NO auto-retry! Seal job as FAILED immediately.
    const errObj = postResult.error;
    const rawErrMsg = errObj?.message || "Post execution failed";
    const rawCode = errObj?.errorCode || errObj?.code || "POST_FAILED";

    const isUnknownOrTimeout =
      rawCode === "NETWORK_TIMEOUT" ||
      rawCode === "NETWORK_ERROR" ||
      rawCode === "ETIMEDOUT" ||
      rawCode === "ECONNRESET" ||
      rawCode === "SOCKET_HANG_UP" ||
      rawCode === "UNKNOWN" ||
      String(rawErrMsg).toLowerCase().includes("timeout") ||
      String(rawErrMsg).toLowerCase().includes("econnreset") ||
      String(rawErrMsg).toLowerCase().includes("socket hang up") ||
      String(rawErrMsg).toLowerCase().includes("unknown");

    const finalErrorCode = isUnknownOrTimeout
      ? "MANUAL_VERIFICATION_REQUIRED"
      : String(rawCode);
    const finalErrorMessage = isUnknownOrTimeout
      ? `通信切断または応答不明(UNKNOWN)が発生したため、二重投稿防止ガードにより自動再送を完全停止しました (${rawErrMsg})`
      : `送信失敗により安全停止しました（自動再送なし）: ${rawErrMsg}`;

    await markJobFailed(
      claimedJob.id,
      {
        errorCode: finalErrorCode,
        errorMessage: finalErrorMessage,
      },
      prisma
    );

    if (reservationLogId) {
      await updateScopedStockReservationStatus({
        prisma,
        logId: reservationLogId,
        status: "FAILED",
        errorMessage: finalErrorMessage,
      }).catch(() => {});
    } else {
      await prisma.postLog.create({
        data: {
          xAccountId,
          postType: JobType.NORMAL_POST,
          originalPostId: null,
          targetHandle: null,
          newPostId: null,
          status: "FAILED",
          replyPosted: true,
          replyContent: `scoped_stock_job:${claimedJob.id}:error:${finalErrorCode}`,
          replyMediaUrls: null,
        },
      }).catch(() => {});
    }

    return {
      executed: true,
      outcome: isUnknownOrTimeout ? "UNKNOWN_HALTED" : "FAILED",
      jobStatus: JobStatus.FAILED,
      errorCode: finalErrorCode,
      errorMessage: finalErrorMessage,
      writeApiCalls,
      readApiCalls,
    };
  } catch (unexpectedErr: any) {
    const errMsg = unexpectedErr?.message || String(unexpectedErr);
    await markJobFailed(
      claimedJob.id,
      {
        errorCode: "MANUAL_VERIFICATION_REQUIRED",
        errorMessage: `予期せぬ例外により自動再送を安全停止しました: ${errMsg}`,
      },
      prisma
    ).catch(() => {});

    if (reservationLogId) {
      await updateScopedStockReservationStatus({
        prisma,
        logId: reservationLogId,
        status: "FAILED",
        errorMessage: errMsg,
      }).catch(() => {});
    }

    return {
      executed: true,
      outcome: "UNKNOWN_HALTED",
      jobStatus: JobStatus.FAILED,
      errorCode: "MANUAL_VERIFICATION_REQUIRED",
      errorMessage: errMsg,
      writeApiCalls,
      readApiCalls,
    };
  }
}
