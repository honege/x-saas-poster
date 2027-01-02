import { PrismaClient, JobStatus, JobType, PostJob } from "@prisma/client";
import { TwitterApi } from "twitter-api-v2";
import { prisma as defaultPrisma } from "../prisma";
import {
  checkDueOrStaleJobs,
  claimDueJobs,
  markJobCompleted,
  markJobFailed,
  releaseJobForRetry,
  releaseStaleJobs,
} from "./jobQueueService";
import { JobPayloadSnapshot, isBuzzMeasurementJob } from "./types";
import { PostTestTweetResult } from "../twitter";
import { decryptSecret } from "../crypto";
import { TwitterTargetFetcherAdapter } from "../twitterTargetAdapter";
import { resolveQuoteTargetAtRuntime } from "./quotePostEnqueuer";
import {
  TweetMetricsFetcherAdapter,
  LinePushAdapter,
  enqueueBuzzMeasurementJobs,
  processBuzzMeasurementJob,
} from "../buzzMonitorService";
import { X_API_PRICING } from "../xApiPricing";

import { isXDispatchEnabled } from "../safetySwitch";
import { PostingApiProvider, estimatePostCost } from "../apiProviders/pricing";
import { resolveExternalApiKey } from "../apiProviders/keyResolver";
import { getPosterAdapter } from "../apiProviders/adapters";
import { executeOfficialMediaPostV2 } from "./officialMediaPostHelper";
import { isValidNumericXId } from "../xMediaUploadV2";
import { rewritePostTextWithGemini, getGeminiRewriteModel } from "../ai/geminiRewriteService";

export const DEFAULT_WORKER_TIME_LIMIT_MS = 45000;
export const MIN_JOB_EXECUTION_BUFFER_MS = 5000;
export const VIDEO_JOB_EXECUTION_BUFFER_MS = 30000;
export const MAX_RECONCILIATION_ATTEMPTS = 2;

export interface TwitterPosterAdapter {
  postTweet: (params: {
    apiKey: string;
    apiSecret: string;
    accessToken: string;
    accessSecret: string;
    text: string;
    quoteTweetId?: string;
    mediaUrls?: string[];
    replyToTweetId?: string;
  }, scopedContext?: any) => Promise<{ success: boolean; tweetId?: string; error?: any }>;
  checkRecentPost?: (params: {
    apiKey: string;
    apiSecret: string;
    accessToken: string;
    accessSecret: string;
    text: string;
    quoteTweetId?: string;
    replyToTweetId?: string;
    hasMedia?: boolean;
    sinceTime?: Date;
  }) => Promise<{ found: boolean; tweetId?: string; indeterminate?: boolean }>;
}

export interface WorkerRunOptions {
  workerId?: string;
  maxJobsToProcess?: number;
  timeLimitMs?: number; // Safety timeout in ms (e.g. 45000ms for 60s serverless)
  staleRecoveryMinutes?: number;
  maxStaleJobWindowMs?: number; // Maximum age of scheduled job before auto-skipping (default: 60 min)
  now?: Date;
  posterAdapter?: TwitterPosterAdapter;
  targetFetcher?: TwitterTargetFetcherAdapter;
  metricsFetcher?: TweetMetricsFetcherAdapter;
  lineAdapter?: LinePushAdapter;
  buzzMeasurementTimings?: number[];
  // Isolated test-only hooks for external API adapter verification (never enabled in production)
  externalFetchMock?: (url: string, init?: any) => Promise<any>;
  allowExternalMockDispatchForTest?: boolean;
  // Isolated test-only hooks for Phase 8-39 X API v2 media upload verification
  mediaFetchImpl?: typeof fetch;
  xV2FetchImpl?: typeof fetch;
  xV2SleepImpl?: (ms: number) => Promise<void>;
  mediaEnv?: Record<string, string | undefined>;
  useRealV2MediaFlowForTest?: boolean;
  // Isolated test-only hook for Phase SETTINGS-07 AI rewrite verification
  aiRewriteFetchMock?: typeof fetch;
}

export interface WorkerRunResult {
  workerId: string;
  processedCount: number;
  successCount: number;
  failedCount: number;
  retriedCount: number;
  skippedCount: number;
  staleRecoveredCount: number;
  reconciledCount?: number;
  elapsedMs: number;
  timedOut: boolean;
  jobs: Array<{
    id: string;
    jobType: JobType;
    status: JobStatus;
    tweetId?: string;
    errorCode?: string;
    errorMessage?: string;
  }>;
}

/**
 * Calculates exponential backoff retry time.
 * Attempt 1 -> 5 min
 * Attempt 2 -> 15 min
 * Attempt 3 -> 60 min
 */
export function calculateNextRetryTime(attemptCount: number, baseDate: Date = new Date()): Date {
  const delaysInMinutes = [5, 15, 60];
  const delay = delaysInMinutes[Math.min(attemptCount - 1, delaysInMinutes.length - 1)] || 15;
  return new Date(baseDate.getTime() + delay * 60 * 1000);
}

/**
 * Production Twitter Poster Adapter using official twitter-api-v2
 */
export const defaultRealTwitterPosterAdapter: TwitterPosterAdapter = {
  postTweet: async ({
    apiKey,
    apiSecret,
    accessToken,
    accessSecret,
    text,
    quoteTweetId,
    mediaUrls,
    replyToTweetId,
  }) => {
    if (!isXDispatchEnabled()) {
      return {
        success: false,
        error: {
          code: "DISPATCH_BLOCKED",
          message: "X_API_DISPATCH_ENABLED is false or unset.",
        },
      };
    }

    try {
      const client = new TwitterApi({
        appKey: apiKey.trim(),
        appSecret: apiSecret.trim(),
        accessToken: accessToken.trim(),
        accessSecret: accessSecret.trim(),
      });

      const rwClient = client.readWrite;
      const tweetOptions: any = {};

      if (quoteTweetId?.trim()) {
        tweetOptions.quote_tweet_id = quoteTweetId.trim();
      }

      if (replyToTweetId?.trim()) {
        tweetOptions.reply = { in_reply_to_tweet_id: replyToTweetId.trim() };
      }

      if (mediaUrls && mediaUrls.length > 0) {
        return {
          success: false,
          error: {
            code: "USE_OFFICIAL_MEDIA_V2_FLOW",
            message: "メディア付き投稿はX API v2専用フロー経由で実行してください。",
          },
        };
      }

      const result = await rwClient.v2.tweet(
        text.trim(),
        Object.keys(tweetOptions).length > 0 ? tweetOptions : undefined
      );

      if (result?.data?.id) {
        return {
          success: true,
          tweetId: result.data.id,
        };
      }

      return {
        success: false,
        error: {
          code: "NO_TWEET_ID_RETURNED",
          message: "X API response did not contain tweet ID.",
        },
      };
    } catch (error: any) {
      console.error("[TwitterAdapter] Twitter API post error:", error);
      let httpStatus: number | undefined;
      if (typeof error?.code === "number") httpStatus = error.code;
      else if (typeof error?.status === "number") httpStatus = error.status;
      else if (typeof error?.response?.status === "number") httpStatus = error.response.status;

      const rawMsg = typeof error?.message === "string" ? error.message : String(error);

      let errorCode = "TWITTER_API_ERROR";
      if (httpStatus === 401 || httpStatus === 403) {
        errorCode = "INVALID_CREDENTIALS";
      } else if (httpStatus === 402) {
        errorCode = "PAYMENT_REQUIRED";
      } else if (httpStatus === 429) {
        errorCode = "RATE_LIMIT_EXCEEDED";
      } else if (
        rawMsg.toLowerCase().includes("timeout") ||
        rawMsg.includes("ECONNRESET") ||
        rawMsg.includes("ETIMEDOUT") ||
        rawMsg.includes("socket hang up")
      ) {
        errorCode = "NETWORK_TIMEOUT";
      }

      return {
        success: false,
        error: {
          code: errorCode,
          httpStatus,
          message: rawMsg,
        },
      };
    }
  },

  checkRecentPost: async ({ apiKey, apiSecret, accessToken, accessSecret, text }) => {
    try {
      const client = new TwitterApi({
        appKey: apiKey.trim(),
        appSecret: apiSecret.trim(),
        accessToken: accessToken.trim(),
        accessSecret: accessSecret.trim(),
      });
      const me = await client.v2.me();
      if (!me?.data?.id) return { found: false, indeterminate: true };
      const timeline = await client.v2.userTimeline(me.data.id, {
        max_results: 5,
        "tweet.fields": ["created_at"],
      });
      const tweets = timeline?.data?.data || [];
      const match = tweets.find((t) => t.text.trim() === text.trim());
      if (match) {
        return { found: true, tweetId: match.id };
      }
      return { found: false };
    } catch (e) {
      console.warn("[TwitterAdapter] checkRecentPost failed:", e);
      return { found: false, indeterminate: true };
    }
  },
};

/**
 * Mock adapter for non-billed testing
 */
export const mockTwitterAdapter: TwitterPosterAdapter = {
  postTweet: async ({ text, quoteTweetId, replyToTweetId }) => {
    // Generate deterministic mock tweet ID
    const fakeId = `mock_tw_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    return {
      success: true,
      tweetId: fakeId,
    };
  },
  checkRecentPost: async () => {
    return { found: false };
  },
};

/**
 * Executes a single Worker cycle:
 * 1. Stale processing recovery
 * 2. Atomic claim due jobs (up to limit)
 * 3. Process jobs one by one with execution time guard
 * 4. Record PostLog and transition job status
 */
export async function runJobWorkerCycle(
  options: WorkerRunOptions = {},
  prisma: PrismaClient = defaultPrisma
): Promise<WorkerRunResult> {
  const startTime = Date.now();
  const workerId = options.workerId || `worker_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  const maxJobs = options.maxJobsToProcess ?? 5;
  const timeLimitMs = options.timeLimitMs ?? 45000;
  const now = options.now || new Date();
  const adapter = options.posterAdapter || defaultRealTwitterPosterAdapter;

  const result: WorkerRunResult = {
    workerId,
    processedCount: 0,
    successCount: 0,
    failedCount: 0,
    retriedCount: 0,
    skippedCount: 0,
    staleRecoveredCount: 0,
    reconciledCount: 0,
    elapsedMs: 0,
    timedOut: false,
    jobs: [],
  };

  if (!options.posterAdapter && !options.useRealV2MediaFlowForTest && !isXDispatchEnabled()) {
    console.log(`[SAFETY_HALT] Worker cycle halted: X_API_DISPATCH_ENABLED is false/unset and no posterAdapter provided.`);
    result.elapsedMs = Date.now() - startTime;
    return result;
  }

  // Step 0: O(1) indexed fast-exit check (avoids transactions/updates/account scans when idle)
  const staleMinutes = options.staleRecoveryMinutes ?? 10;
  let precheck = { hasDuePending: true, hasStaleProcessing: true };
  if (typeof (prisma as any)?.postJob?.findFirst === "function") {
    try {
      precheck = await checkDueOrStaleJobs(staleMinutes, now, prisma);
    } catch {
      precheck = { hasDuePending: true, hasStaleProcessing: true };
    }
  }

  if (!precheck.hasDuePending && !precheck.hasStaleProcessing) {
    result.elapsedMs = Date.now() - startTime;
    return result;
  }

  // Step 1: Stale processing recovery (only if stale PROCESSING job actually exists)
  if (precheck.hasStaleProcessing) {
    try {
      result.staleRecoveredCount = await releaseStaleJobs(staleMinutes, now, prisma);
    } catch (err) {
      console.error(`[Worker ${workerId}] Stale recovery failed:`, err);
    }
  }

  // Step 2: Atomic claim due jobs (only if due PENDING exists or stale job was just released)
  let claimedJobs: PostJob[] = [];
  if (precheck.hasDuePending || result.staleRecoveredCount > 0) {
    try {
      claimedJobs = await claimDueJobs(maxJobs, workerId, now, prisma);
    } catch (err) {
      console.error(`[Worker ${workerId}] Claim due jobs failed:`, err);
      result.elapsedMs = Date.now() - startTime;
      return result;
    }
  }

  if (claimedJobs.length === 0) {
    result.elapsedMs = Date.now() - startTime;
    return result;
  }

  // Batch-prefetch only the distinct XAccounts required for the claimed jobs (eliminates N+1 findUnique)
  const prefetchedAccounts = new Map<string, any>();
  const distinctAccountIds = Array.from(new Set(claimedJobs.map((j) => j.xAccountId)));
  if (distinctAccountIds.length > 0 && typeof (prisma as any)?.xAccount?.findMany === "function") {
    try {
      const rows = await prisma.xAccount.findMany({
        where: { id: { in: distinctAccountIds } },
        include: {
          user: {
            select: {
              globalTwitterApisApiKey: true,
              globalTwitterApiIoApiKey: true,
              geminiApiKey: true,
              aiRewriteLevel: true,
            },
          },
        },
      });
      for (const acc of rows) {
        prefetchedAccounts.set(acc.id, acc);
      }
    } catch {
      // Fallback to per-job findUnique in partial test mocks
    }
  }

  // Step 3: Process each claimed job with execution timeout guard
  for (const job of claimedJobs) {
    const payload = job.payload as unknown as JobPayloadSnapshot;

    // Remaining time guard: check if sufficient time is left to process this job
    const elapsed = Date.now() - startTime;
    const remainingMs = timeLimitMs - elapsed;
    const isVideoJob =
      job.jobType === JobType.VIDEO_POST ||
      Boolean(payload.mediaUrls && payload.mediaUrls.some((u) => u.includes(".mp4") || u.includes(".mov")));
    const requiredBufferMs =
      timeLimitMs >= 10000
        ? (isVideoJob ? VIDEO_JOB_EXECUTION_BUFFER_MS : MIN_JOB_EXECUTION_BUFFER_MS)
        : Math.max(1, Math.floor(timeLimitMs * 0.1));

    if (remainingMs < requiredBufferMs) {
      result.timedOut = true;
      console.warn(
        `[Worker ${workerId}] Approaching execution time limit (${remainingMs}ms remaining < ${requiredBufferMs}ms required). Halting before starting job ${job.id}.`
      );
      try {
        await releaseJobForRetry(
          job.id,
          {
            nextRetryAt: new Date(Date.now() + (isVideoJob ? 60 : 30) * 1000),
            errorMessage: isVideoJob
              ? "Worker time limit approaching: video job deferred to fresh cycle"
              : "Worker time limit approaching before processing",
          },
          prisma
        );
      } catch (e) {}
      break;
    }

    result.processedCount++;

    try {
      // 3.0 Stale reservation protection: Prevent blast-out of past jobs when unpausing
      // If job was scheduled more than maxStaleJobWindowMs (default: 60m) ago, skip to prevent bursting old queued posts
      // Exception: do not expire a video job actively resuming X-side transcoding status checks.
      const isResumingVideoTranscode =
        payload.mediaUploadState?.stage === "UPLOADED_PENDING_PROCESSING" &&
        Boolean(payload.mediaUploadState?.mediaId);
      const maxStaleMs = options.maxStaleJobWindowMs ?? 60 * 60 * 1000;
      const jobAgeMs = now.getTime() - job.scheduledAt.getTime();
      if (jobAgeMs > maxStaleMs && !isResumingVideoTranscode) {
        console.warn(
          `[Worker ${workerId}] Skipping stale job ${job.id}: scheduled ${Math.round(jobAgeMs / 60000)}m ago (exceeds ${Math.round(maxStaleMs / 60000)}m window).`
        );
        await markJobFailed(
          job.id,
          {
            errorCode: "EXPIRED_STALE_JOB",
            errorMessage: `予約時刻から${Math.round(jobAgeMs / 60000)}分経過したため、連投・一斉送信防止のため自動スキップされました。`,
          },
          prisma
        );

        result.skippedCount++;
        result.jobs.push({
          id: job.id,
          jobType: job.jobType,
          status: JobStatus.FAILED,
          errorCode: "EXPIRED_STALE_JOB",
          errorMessage: "予約時刻超過による自動スキップ",
        });
        continue;
      }

      // 3.1 Use batch-prefetched account credentials (with findUnique fallback for mock clients)
      const account =
        prefetchedAccounts.get(job.xAccountId) ??
        (await prisma.xAccount.findUnique({
          where: { id: job.xAccountId },
          include: {
            user: {
              select: {
                globalTwitterApisApiKey: true,
                globalTwitterApiIoApiKey: true,
                geminiApiKey: true,
                aiRewriteLevel: true,
              },
            },
          },
        }));

      if (!account) {
        await markJobFailed(job.id, {
          errorCode: "ACCOUNT_NOT_FOUND",
          errorMessage: "Xアカウントが存在しません。",
        }, prisma);
        result.failedCount++;
        continue;
      }

      // 3.1.0 Daily count JST reset check
      const todayJst = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Tokyo" });
      if (account.lastPostDate !== todayJst) {
        try {
          await prisma.xAccount.update({
            where: { id: account.id },
            data: {
              dailyPostCount: 0,
              lastPostDate: todayJst,
            },
          });
          account.dailyPostCount = 0;
          account.lastPostDate = todayJst;
        } catch (e) {
          console.warn(`[Worker] Failed to reset dailyPostCount for ${account.handle}:`, e);
        }
      }

      // Check posting API provider (OFFICIAL vs TWITTER_APIS vs TWITTERAPI_IO)
      const apiProvider = (account.postingApiProvider || "OFFICIAL") as PostingApiProvider;

      if (apiProvider === "TWITTER_APIS" || apiProvider === "TWITTERAPI_IO") {
        // 1. Resolve account-level -> user-global API key
        const resolvedExternalKey = resolveExternalApiKey(apiProvider, account, account.user);
        const providerLabel = apiProvider === "TWITTER_APIS" ? "TwitterAPIs" : "TwitterAPI.io";
        const missingKeyCode =
          apiProvider === "TWITTER_APIS"
            ? "TWITTER_APIS_KEY_NOT_CONFIGURED"
            : "TWITTERAPI_IO_KEY_NOT_CONFIGURED";

        if (resolvedExternalKey.source === "NONE" || !resolvedExternalKey.encryptedKey) {
          await markJobFailed(
            job.id,
            {
              errorCode: missingKeyCode,
              errorMessage: `${providerLabel}のAPIキーが設定されていません。`,
            },
            prisma
          );

          await prisma.postLog
            .create({
              data: {
                xAccountId: account.id,
                postType: job.jobType,
                newPostId: null,
                status: "FAILED",
                apiProvider,
                apiCostUsd: 0,
                replyContent: `${providerLabel} APIキー未設定のため送信停止`,
              },
            })
            .catch(() => {});

          result.failedCount++;
          result.jobs.push({
            id: job.id,
            jobType: job.jobType,
            status: JobStatus.FAILED,
            errorCode: missingKeyCode,
            errorMessage: `${providerLabel}のAPIキーが設定されていません。`,
          });
          continue;
        }

        // 2. Standard account / schedule / stock double-posting guards (shared parity with OFFICIAL)
        if (!account.isActive) {
          await markJobFailed(
            job.id,
            {
              errorCode: "ACCOUNT_INACTIVE",
              errorMessage: "アカウントが無効化（isActive=false）されているため自動スキップされました。",
            },
            prisma
          );
          result.skippedCount++;
          result.jobs.push({
            id: job.id,
            jobType: job.jobType,
            status: JobStatus.FAILED,
            errorCode: "ACCOUNT_INACTIVE",
            errorMessage: "アカウント無効化によるスキップ",
          });
          continue;
        }

        if ((job.jobType === JobType.NORMAL_POST || job.jobType === JobType.VIDEO_POST) && !account.normalPostEnabled) {
          await markJobFailed(
            job.id,
            {
              errorCode: "ACCOUNT_AUTO_POST_DISABLED",
              errorMessage: "アカウントの通常自動投稿がOFFに設定されているため自動スキップされました。",
            },
            prisma
          );
          result.skippedCount++;
          result.jobs.push({
            id: job.id,
            jobType: job.jobType,
            status: JobStatus.FAILED,
            errorCode: "ACCOUNT_AUTO_POST_DISABLED",
            errorMessage: "アカウント自動投稿OFFによるスキップ",
          });
          continue;
        }

        if ((job.jobType as any) === JobType.QUOTE_POST && !options.allowExternalMockDispatchForTest) {
          await markJobFailed(
            job.id,
            {
              errorCode: "QUOTE_POST_SUSPENDED",
              errorMessage: "自動引用機能は現在保留中のため送信は安全に遮断されます。",
            },
            prisma
          );
          result.skippedCount++;
          result.jobs.push({
            id: job.id,
            jobType: job.jobType,
            status: JobStatus.FAILED,
            errorCode: "QUOTE_POST_SUSPENDED",
            errorMessage: "自動引用機能保留によるスキップ",
          });
          continue;
        }

        if (account.dailyApiLimit && account.dailyPostCount >= account.dailyApiLimit) {
          await markJobFailed(
            job.id,
            {
              errorCode: "DAILY_LIMIT_EXCEEDED",
              errorMessage: `1日の投稿上限（${account.dailyApiLimit}回）に達しているため自動スキップされました。`,
            },
            prisma
          );
          result.skippedCount++;
          result.jobs.push({
            id: job.id,
            jobType: job.jobType,
            status: JobStatus.FAILED,
            errorCode: "DAILY_LIMIT_EXCEEDED",
            errorMessage: "1日の投稿上限超過によるスキップ",
          });
          continue;
        }

        // Double posting guard (stock already posted)
        if (job.sourceStockId) {
          const existingStock = await prisma.normalPostStock.findUnique({
            where: { id: job.sourceStockId },
          });
          if (existingStock && existingStock.isPosted) {
            await markJobCompleted(job.id, { publishedTweetId: "ALREADY_POSTED_SKIPPED" }, new Date(), prisma);
            result.skippedCount++;
            result.jobs.push({
              id: job.id,
              jobType: job.jobType,
              status: JobStatus.COMPLETED,
              tweetId: "ALREADY_POSTED_SKIPPED",
            });
            continue;
          }
        }

        // Phase 8-39 Guard: External APIs do NOT support media auto-posting.
        // NEVER fall back to OFFICIAL API and NEVER strip media to post text-only; preserve stock!
        if (payload.mediaUrls && payload.mediaUrls.length > 0) {
          const mediaErrMsg = `${providerLabel}では画像・動画付き自動投稿は未対応です。公式APIへの自動切替およびテキストのみでの送信は行わず、ストックを保持しました。`;
          await markJobFailed(
            job.id,
            {
              errorCode: "EXTERNAL_API_MEDIA_UNSUPPORTED",
              errorMessage: mediaErrMsg,
            },
            prisma
          );

          await prisma.postLog
            .create({
              data: {
                xAccountId: account.id,
                postType: job.jobType,
                newPostId: null,
                status: "FAILED",
                apiProvider,
                apiCostUsd: 0,
                replyContent: mediaErrMsg.slice(0, 200),
              },
            })
            .catch(() => {});

          result.failedCount++;
          result.jobs.push({
            id: job.id,
            jobType: job.jobType,
            status: JobStatus.FAILED,
            errorCode: "EXTERNAL_API_MEDIA_UNSUPPORTED",
            errorMessage: mediaErrMsg,
          });
          continue;
        }

        // 3. Execute through Unified External Provider Adapter
        // In production (allowExternalMockDispatchForTest is false/unset), the adapter immediately
        // enforces EXTERNAL_API_SESSION_GUARD_UNRESOLVED before any network call or secret decryption.
        const externalKeyForAdapter = options.allowExternalMockDispatchForTest
          ? decryptSecret(resolvedExternalKey.encryptedKey)
          : resolvedExternalKey.encryptedKey;

        const extQuoteId = job.jobType === JobType.QUOTE_POST ? (payload.targetTweetId || undefined) : undefined;
        const extReplyId =
          job.jobType === JobType.NORMAL_REPLY || job.jobType === JobType.BUZZ_REPLY
            ? (payload.targetTweetId || undefined)
            : undefined;

        const externalAdapter = getPosterAdapter(apiProvider);
        const extResult = await externalAdapter.post({
          xAccountId: account.id,
          text: payload.content,
          replyToTweetId: extReplyId,
          quoteTweetId: extQuoteId,
          mediaUrls: payload.mediaUrls,
          jobId: job.id,
          credentials: {
            externalApiKey: externalKeyForAdapter,
          },
          fetchMock: options.externalFetchMock,
          allowMockExecution: Boolean(options.allowExternalMockDispatchForTest),
        });

        if (extResult.outcome === "SUCCESS" && extResult.postId) {
          await markJobCompleted(job.id, { publishedTweetId: extResult.postId }, new Date(), prisma);

          if (prisma.xAccount?.update) {
            await prisma.xAccount
              .update({
                where: { id: account.id },
                data: {
                  dailyPostCount: { increment: 1 },
                  lastPostDate: todayJst,
                },
              })
              .catch(() => {});
          }

          await prisma.postLog
            .create({
              data: {
                xAccountId: account.id,
                postType: job.jobType,
                originalPostId: extQuoteId || extReplyId || null,
                targetHandle: payload.targetHandle || null,
                newPostId: extResult.postId,
                status: "SUCCESS",
                apiProvider,
                apiCostUsd: extResult.costEstimatedUsd,
                replyContent: payload.replyContent || null,
                replyMediaUrls: payload.replyMediaUrls ? payload.replyMediaUrls.join(",") : null,
              },
            })
            .catch((e) => console.error(`[Worker] Failed to create PostLog:`, e));

          if (job.sourceStockId) {
            await prisma.normalPostStock
              .update({
                where: { id: job.sourceStockId },
                data: { isPosted: true },
              })
              .catch(() => {});
          }

          result.successCount++;
          result.jobs.push({
            id: job.id,
            jobType: job.jobType,
            status: JobStatus.COMPLETED,
            tweetId: extResult.postId,
          });
          continue;
        }

        // Failure or Indeterminate: NEVER treat unknown outcome as success, NEVER consume stock
        const extErrCode = extResult.errorCode || "EXTERNAL_API_POST_FAILED";
        const extErrMsg = extResult.errorMessage || `${providerLabel} 投稿失敗`;

        if (extErrCode === "EXTERNAL_API_SESSION_GUARD_UNRESOLVED") {
          console.warn(
            `[Worker ${workerId}] Account @${account.handle} configured for ${providerLabel}, but unofficial session auth guard is unresolved. Blocking dispatch.`
          );
        }

        const shouldTerminate =
          extResult.outcome === "INDETERMINATE" ||
          extResult.isTerminal ||
          !extResult.retryable ||
          job.attemptCount >= job.maxAttempts;

        if (shouldTerminate) {
          await markJobFailed(
            job.id,
            {
              errorCode: extErrCode,
              errorMessage: extErrMsg,
            },
            prisma
          );

          await prisma.postLog
            .create({
              data: {
                xAccountId: account.id,
                postType: job.jobType,
                originalPostId: extQuoteId || extReplyId || null,
                targetHandle: payload.targetHandle || null,
                newPostId: null,
                status: "FAILED",
                apiProvider,
                apiCostUsd: 0,
                replyContent:
                  extErrCode === "EXTERNAL_API_SESSION_GUARD_UNRESOLVED"
                    ? `${providerLabel}安全ガード待機（セッション認証リスク未解決）`
                    : extErrMsg.slice(0, 200),
              },
            })
            .catch(() => {});

          result.failedCount++;
          result.jobs.push({
            id: job.id,
            jobType: job.jobType,
            status: JobStatus.FAILED,
            errorCode: extErrCode,
            errorMessage: extErrMsg,
          });
        } else {
          const nextRetry = calculateNextRetryTime(job.attemptCount, new Date());
          await releaseJobForRetry(
            job.id,
            {
              nextRetryAt: nextRetry,
              errorCode: extErrCode,
              errorMessage: extErrMsg,
            },
            prisma
          );
          result.retriedCount++;
          result.jobs.push({
            id: job.id,
            jobType: job.jobType,
            status: JobStatus.PENDING,
            errorCode: extErrCode,
            errorMessage: `Retry scheduled at ${nextRetry.toISOString()}: ${extErrMsg}`,
          });
        }
        continue;
      }

      if (!account.apiKey || !account.apiSecret || !account.accessToken || !account.accessSecret) {
        // Unrecoverable missing credentials
        await markJobFailed(job.id, {
          errorCode: "MISSING_CREDENTIALS",
          errorMessage: "XアカウントまたはAPI認証キーが存在しません。",
        }, prisma);

        result.failedCount++;
        result.jobs.push({
          id: job.id,
          jobType: job.jobType,
          status: JobStatus.FAILED,
          errorCode: "MISSING_CREDENTIALS",
          errorMessage: "XアカウントまたはAPI認証キーが存在しません。",
        });
        continue;
      }

      // 3.1.0 Account Active Guard
      if (!account.isActive) {
        console.warn(`[Worker ${workerId}] Account @${account.handle} is inactive (isActive=false). Skipping job ${job.id}.`);
        await markJobFailed(job.id, {
          errorCode: "ACCOUNT_INACTIVE",
          errorMessage: "アカウントが無効化（isActive=false）されているため自動スキップされました。",
        }, prisma);
        result.skippedCount++;
        result.jobs.push({
          id: job.id,
          jobType: job.jobType,
          status: JobStatus.FAILED,
          errorCode: "ACCOUNT_INACTIVE",
          errorMessage: "アカウント無効化によるスキップ",
        });
        continue;
      }

      // 3.1.0-b Account-level Normal Auto-Post Switch Re-verification Guard
      if (job.jobType === JobType.NORMAL_POST && !account.normalPostEnabled) {
        console.warn(`[Worker ${workerId}] Account @${account.handle} has normalPostEnabled=false. Skipping job ${job.id}.`);
        await markJobFailed(job.id, {
          errorCode: "ACCOUNT_AUTO_POST_DISABLED",
          errorMessage: "アカウントの通常自動投稿がOFFに設定されているため自動スキップされました。",
        }, prisma);
        result.skippedCount++;
        result.jobs.push({
          id: job.id,
          jobType: job.jobType,
          status: JobStatus.FAILED,
          errorCode: "ACCOUNT_AUTO_POST_DISABLED",
          errorMessage: "アカウント自動投稿OFFによるスキップ",
        });
        continue;
      }

      // 3.1.0-c Quote Post Suspension Guard (Enterprise-only limitation)
      if ((job.jobType as any) === JobType.QUOTE_POST) {
        console.warn(`[Worker ${workerId}] Quote post job ${job.id} blocked: Quote posts require Enterprise plan and are strictly suspended.`);
        await markJobFailed(job.id, {
          errorCode: "QUOTE_POST_SUSPENDED",
          errorMessage: "自動引用機能は現在保留中（Enterprise専用仕様）のため、全体ゲートON時でも送信は安全に遮断されます。",
        }, prisma);
        result.skippedCount++;
        result.jobs.push({
          id: job.id,
          jobType: job.jobType,
          status: JobStatus.FAILED,
          errorCode: "QUOTE_POST_SUSPENDED",
          errorMessage: "自動引用機能保留によるスキップ",
        });
        continue;
      }

      // 3.1.1 Daily API limit guard
      if (account.dailyApiLimit && account.dailyPostCount >= account.dailyApiLimit) {
        console.warn(`[Worker ${workerId}] Account ${account.handle} reached dailyApiLimit (${account.dailyPostCount}/${account.dailyApiLimit}). Skipping job.`);
        await markJobFailed(job.id, {
          errorCode: "DAILY_LIMIT_EXCEEDED",
          errorMessage: `1日の投稿上限（${account.dailyApiLimit}回）に達しているため自動スキップされました。`,
        }, prisma);
        result.skippedCount++;
        result.jobs.push({
          id: job.id,
          jobType: job.jobType,
          status: JobStatus.FAILED,
          errorCode: "DAILY_LIMIT_EXCEEDED",
          errorMessage: "1日の投稿上限超過によるスキップ",
        });
        continue;
      }

      // Decrypt credentials safely (supports both encrypted enc:v1: and plaintext legacy)
      const rawApiKey = decryptSecret(account.apiKey);
      const rawApiSecret = decryptSecret(account.apiSecret);
      const rawAccessToken = decryptSecret(account.accessToken);
      const rawAccessSecret = decryptSecret(account.accessSecret);

      // 3.2 Double posting guard: Check if PostLog with this idempotency / sourceStock already succeeded
      if (job.sourceStockId) {
        const existingStock = await prisma.normalPostStock.findUnique({
          where: { id: job.sourceStockId },
        });
        if (existingStock && existingStock.isPosted) {
          // Already posted, skip
          await markJobCompleted(job.id, { publishedTweetId: "ALREADY_POSTED_SKIPPED" }, new Date(), prisma);
          result.skippedCount++;
          result.jobs.push({
            id: job.id,
            jobType: job.jobType,
            status: JobStatus.COMPLETED,
            tweetId: "ALREADY_POSTED_SKIPPED",
          });
          continue;
        }
      }

      // 3.2.1 Handle Buzz Measurement Job (メトリクス監視・測定 & LINE通知専用Job)
      if (isBuzzMeasurementJob(job)) {
        const buzzResult = await processBuzzMeasurementJob({
          job,
          account,
          now,
          metricsFetcher: options.metricsFetcher,
          lineAdapter: options.lineAdapter,
        }, prisma);

        if (!buzzResult.success || buzzResult.status === "UNKNOWN") {
          const isUnknown = buzzResult.status === "UNKNOWN";
          const errCode = isUnknown ? "LINE_DELIVERY_UNKNOWN" : "METRICS_FETCH_FAILED";
          const errMsg = buzzResult.error || (isUnknown ? "LINE通知の通信切断・結果不明のため次回再送待機" : "X API metrics fetch failed");
          const nextRetry = calculateNextRetryTime(job.attemptCount, now);
          await releaseJobForRetry(job.id, {
            nextRetryAt: nextRetry,
            errorCode: errCode,
            errorMessage: errMsg,
          }, prisma);
          result.retriedCount++;
          result.jobs.push({
            id: job.id,
            jobType: job.jobType,
            status: JobStatus.PENDING,
            errorCode: errCode,
            errorMessage: errMsg,
          });
          continue;
        }

        await markJobCompleted(job.id, {}, now, prisma);
        result.successCount++;
        result.jobs.push({
          id: job.id,
          jobType: job.jobType,
          status: JobStatus.COMPLETED,
        });
        continue;
      }


      // 3.2.2 Runtime Quote Target Resolution (引用投稿の実行時刻直前取得)
      if (job.jobType === JobType.QUOTE_POST && (payload.resolveAtRuntime || !payload.targetTweetId)) {
        // Ensure comment is set, or resolve from CommentStock
        if (!payload.content || payload.content.trim().length === 0) {
          if (prisma.commentStock?.findMany) {
            const activeComments = await prisma.commentStock.findMany({
              where: { xAccountId: account.id, isActive: true },
            });
            if (activeComments && activeComments.length > 0) {
              const picked = activeComments[Math.floor(Math.random() * activeComments.length)];
              payload.content = picked.content.trim();
            } else {
              await markJobFailed(job.id, {
                errorCode: "NO_ACTIVE_COMMENT_STOCK_AVAILABLE",
                errorMessage: "有効な引用用コメントストックが登録されていないためスキップしました",
              }, prisma);
              await prisma.postLog.create({
                data: {
                  xAccountId: account.id,
                  postType: job.jobType,
                  targetHandle: payload.targetHandle || null,
                  newPostId: null,
                  status: "SKIPPED",
                  replyContent: "有効なコメントストックなし",
                },
              }).catch(() => {});
              result.skippedCount++;
              result.jobs.push({
                id: job.id,
                jobType: job.jobType,
                status: JobStatus.FAILED,
                errorCode: "NO_ACTIVE_COMMENT_STOCK_AVAILABLE",
              });
              continue;
            }
          }
        }

        const resolveRes = await resolveQuoteTargetAtRuntime({
          jobId: job.id,
          xAccountId: account.id,
          order: payload.order || (payload.extra?.order as any) || "NEWEST",
          targetAccountHandleOverride: payload.targetAccountHandleOverride,
          fetcherAdapter: options.targetFetcher,
        }, prisma);

        if (!resolveRes.success || !resolveRes.selectedTweet) {
          // Safe skip on API failure or candidate depletion: DO NOT call postTweet!
          await markJobFailed(job.id, {
            errorCode: "TARGET_FETCH_SKIPPED",
            errorMessage: resolveRes.skippedReason || "引用元ツイートの直前取得に失敗したためスキップしました",
          }, prisma);

          await prisma.postLog.create({
            data: {
              xAccountId: account.id,
              postType: job.jobType,
              targetHandle: resolveRes.chosenTargetHandle || payload.targetHandle || null,
              newPostId: null,
              status: "SKIPPED",
              replyContent: `引用元直前取得スキップ: ${resolveRes.skippedReason}`,
            },
          }).catch(() => {});

          result.skippedCount++;
          result.jobs.push({
            id: job.id,
            jobType: job.jobType,
            status: JobStatus.FAILED,
            errorCode: "TARGET_FETCH_SKIPPED",
            errorMessage: resolveRes.skippedReason,
          });
          continue;
        }

        // Freeze confirmed snapshot into DB and disable further re-selection
        payload.targetTweetId = resolveRes.selectedTweet.id;
        payload.targetHandle = resolveRes.chosenTargetHandle;
        payload.resolveAtRuntime = false; // Frozen!
        payload.extra = {
          ...(payload.extra || {}),
          targetTweetText: resolveRes.selectedTweet.text,
          targetTweetCreatedAt: resolveRes.selectedTweet.createdAt,
          resolvedAt: new Date().toISOString(),
          readCostUsd: resolveRes.readCostUsd,
          writeCostUsd: X_API_PRICING.POST_CREATE_NORMAL_USD,
        };

        await prisma.postJob.update({
          where: { id: job.id },
          data: { payload: payload as any },
        });
      }

      // 3.2.2 Phase SETTINGS-07: Optional Gemini AI Rewrite for NORMAL_POST / VIDEO_POST (0 extra X API calls)
      if (
        (job.jobType === JobType.NORMAL_POST || job.jobType === JobType.VIDEO_POST) &&
        typeof payload.content === "string" &&
        payload.content.trim().length > 0
      ) {
        const aiMeta = payload as any;
        if (aiMeta.aiRewriteStatus === "REWRITTEN" && typeof aiMeta.rewrittenContent === "string" && aiMeta.rewrittenContent.trim().length > 0) {
          // Reuse already-generated text on retry / media resume (zero duplicate generation)
          payload.content = aiMeta.rewrittenContent;
        } else if (aiMeta.aiRewriteStatus) {
          // Prior ATTEMPTING (crash mid-flight) / FAILED_* / SKIPPED_* -> NEVER regenerate, fall back to original
        } else if (account.autoAiRewriteEnabled) {
          const encGeminiKey = account.user?.geminiApiKey ? String(account.user.geminiApiKey).trim() : "";
          const aiModel = getGeminiRewriteModel();
          if (!encGeminiKey) {
            aiMeta.aiRewriteStatus = "SKIPPED_NO_KEY";
            aiMeta.aiRewriteModel = aiModel;
            if (typeof prisma.postJob?.update === "function") {
              await prisma.postJob.update({
                where: { id: job.id },
                data: { payload: payload as any },
              }).catch(() => {});
            }
          } else {
            // Persist ATTEMPTING before external call so mid-flight crash never causes duplicate billing
            aiMeta.aiRewriteStatus = "ATTEMPTING";
            aiMeta.aiRewriteAttemptedAt = new Date().toISOString();
            aiMeta.aiRewriteModel = aiModel;
            if (typeof prisma.postJob?.update === "function") {
              await prisma.postJob.update({
                where: { id: job.id },
                data: { payload: payload as any },
              }).catch(() => {});
            }

            let rawGeminiKey = "";
            try {
              rawGeminiKey = decryptSecret(encGeminiKey);
            } catch {
              rawGeminiKey = "";
            }

            const rewriteRes = await rewritePostTextWithGemini({
              originalText: payload.content,
              apiKey: rawGeminiKey,
              level: account.user?.aiRewriteLevel ?? "standard",
              model: aiModel,
              fetchImpl: options.aiRewriteFetchMock,
            });

            aiMeta.aiRewriteStatus = rewriteRes.status;
            aiMeta.aiRewriteModel = rewriteRes.model;
            if (rewriteRes.errorReason) {
              aiMeta.aiRewriteErrorReason = rewriteRes.errorReason;
            }
            if (rewriteRes.usedRewrite) {
              aiMeta.rewrittenContent = rewriteRes.content;
              payload.content = rewriteRes.content;
            }

            if (typeof prisma.postJob?.update === "function") {
              await prisma.postJob.update({
                where: { id: job.id },
                data: { payload: payload as any },
              }).catch(() => {});
            }

            // Re-check latest account state & global kill-switch after AI call before posting to X
            if (!isXDispatchEnabled()) {
              await markJobFailed(job.id, {
                errorCode: "DISPATCH_BLOCKED",
                errorMessage: "AIリライト完了後に全体送信停止ガードを検知したため送信を中止しました。",
              }, prisma);
              result.skippedCount++;
              continue;
            }
            if (typeof prisma.xAccount?.findUnique === "function") {
              const latestAcc = await prisma.xAccount.findUnique({
                where: { id: account.id },
                select: { isActive: true, normalPostEnabled: true },
              }).catch(() => null);
              if (latestAcc && (!latestAcc.isActive || !latestAcc.normalPostEnabled)) {
                await markJobFailed(job.id, {
                  errorCode: !latestAcc.isActive ? "ACCOUNT_INACTIVE" : "ACCOUNT_AUTO_POST_DISABLED",
                  errorMessage: "AIリライト完了後にアカウント停止または自動投稿OFFを検知したため送信を中止しました。",
                }, prisma);
                result.skippedCount++;
                continue;
              }
            }
          }
        }
      }

      const quoteId = job.jobType === JobType.QUOTE_POST ? (payload.targetTweetId || undefined) : undefined;
      const replyId = (job.jobType === JobType.NORMAL_REPLY || job.jobType === JobType.BUZZ_REPLY) ? (payload.targetTweetId || undefined) : undefined;

      // 3.2.3 Guard against accidental BUZZ_REPLY tweet posting
      if (job.jobType === JobType.BUZZ_REPLY) {
        // Guard A: Account selfReplyMode NOTIFY_ONLY strictly prohibits posting replies to X
        if (account.selfReplyMode === "NOTIFY_ONLY") {
          await markJobCompleted(job.id, { publishedTweetId: "NOTIFY_ONLY_MODE_SKIPPED" }, now, prisma);
          result.skippedCount++;
          result.jobs.push({
            id: job.id,
            jobType: job.jobType,
            status: JobStatus.COMPLETED,
            tweetId: "NOTIFY_ONLY_MODE_SKIPPED",
          });
          continue;
        }

        // Guard B: If content is internal tag or missing, NEVER post to X
        if (!payload.content || payload.content.startsWith("[BuzzMeasure]")) {
          await markJobFailed(job.id, {
            errorCode: "INVALID_REPLY_CONTENT",
            errorMessage: "自己リプライ用の本文が指定されていないため安全にスキップしました",
          }, prisma);
          result.skippedCount++;
          result.jobs.push({
            id: job.id,
            jobType: job.jobType,
            status: JobStatus.FAILED,
            errorCode: "INVALID_REPLY_CONTENT",
          });
          continue;
        }
      }

      // 3.3 Reconciliation check: If this job previously had a network timeout/disconnect, verify if it was actually posted!
      if (
        job.errorCode === "RECONCILIATION_REQUIRED" ||
        job.errorMessage?.includes("RECONCILIATION_REQUIRED") ||
        job.errorMessage?.includes("ECONNRESET") ||
        job.errorMessage?.includes("ETIMEDOUT")
      ) {
        if (adapter.checkRecentPost) {
          try {
            const recentCheck = await adapter.checkRecentPost({
              apiKey: rawApiKey,
              apiSecret: rawApiSecret,
              accessToken: rawAccessToken,
              accessSecret: rawAccessSecret,
              text: payload.content,
              quoteTweetId: quoteId,
              replyToTweetId: replyId,
              hasMedia: Boolean(payload.mediaUrls && payload.mediaUrls.length > 0),
              sinceTime: job.scheduledAt,
            });

            if (recentCheck.found && recentCheck.tweetId) {
              await markJobCompleted(job.id, { publishedTweetId: recentCheck.tweetId }, new Date(), prisma);

              await prisma.postLog.create({
                data: {
                  xAccountId: account.id,
                  postType: job.jobType,
                  originalPostId: quoteId || replyId || null,
                  targetHandle: payload.targetHandle || null,
                  newPostId: recentCheck.tweetId,
                  status: "SUCCESS",
                  apiProvider: account.postingApiProvider || "OFFICIAL",
                  replyContent: payload.replyContent || null,
                  replyMediaUrls: payload.replyMediaUrls ? payload.replyMediaUrls.join(",") : null,
                },
              }).catch((e) => console.error(`[Worker] Failed to create PostLog:`, e));

              if (job.sourceStockId) {
                await prisma.normalPostStock.update({
                  where: { id: job.sourceStockId },
                  data: { isPosted: true },
                }).catch((e) => {});
              }

              result.successCount++;
              result.reconciledCount = (result.reconciledCount || 0) + 1;
              result.jobs.push({
                id: job.id,
                jobType: job.jobType,
                status: JobStatus.COMPLETED,
                tweetId: recentCheck.tweetId,
              });
              continue; // Prevent duplicate posting!
            } else {
              // Not found yet (or indeterminate) -> X eventual consistency indexing delay
              const currentReconAttempts = ((payload.extra?.reconciliationAttempts as number) || 0) + 1;
              if (currentReconAttempts < MAX_RECONCILIATION_ATTEMPTS) {
                payload.extra = {
                  ...(payload.extra || {}),
                  reconciliationAttempts: currentReconAttempts,
                };
                const nextRetry = new Date(Date.now() + 2 * 60 * 1000); // Wait 2 minutes for X index
                await prisma.postJob.update({
                  where: { id: job.id },
                  data: {
                    status: JobStatus.PENDING,
                    errorCode: "RECONCILIATION_REQUIRED",
                    errorMessage: `X側反映遅延を想定し再照合待機中 (試行 ${currentReconAttempts}/${MAX_RECONCILIATION_ATTEMPTS}回目)`,
                    nextRetryAt: nextRetry,
                    payload: payload as any,
                    lockedAt: null,
                    workerId: null,
                  },
                });
                result.retriedCount++;
                result.jobs.push({
                  id: job.id,
                  jobType: job.jobType,
                  status: JobStatus.PENDING,
                  errorCode: "RECONCILIATION_REQUIRED",
                  errorMessage: `X側反映遅延を想定し再照合待機中 (次回: ${nextRetry.toISOString()})`,
                });
                continue; // Do NOT prematurely re-post!
              } else {
                // Maximum reconciliation attempts reached without finding tweet.
                // Stop automated retry to guarantee NO duplicate post!
                await markJobFailed(job.id, {
                  errorCode: "MANUAL_VERIFICATION_REQUIRED",
                  errorMessage: "通信切断後の照合確認上限に達しましたが投稿の存否を確定できませんでした。二重投稿防止のため自動再送を停止しました。Xアカウントのタイムラインを手動確認してください。",
                }, prisma);

                await prisma.postLog.create({
                  data: {
                    xAccountId: account.id,
                    postType: job.jobType,
                    originalPostId: quoteId || replyId || null,
                    targetHandle: payload.targetHandle || null,
                    newPostId: null,
                    status: "FAILED",
                    apiProvider: account.postingApiProvider || "OFFICIAL",
                  },
                }).catch((e) => {});

                result.failedCount++;
                result.jobs.push({
                  id: job.id,
                  jobType: job.jobType,
                  status: JobStatus.FAILED,
                  errorCode: "MANUAL_VERIFICATION_REQUIRED",
                  errorMessage: "照合不能のため自動再送を停止しました（要手動確認）。",
                });
                continue; // Never post tweet!
              }
            }
          } catch (reconcileErr) {
            console.warn(`[Worker ${workerId}] Reconciliation check exception, deferring safely:`, reconcileErr);
            const nextRetry = new Date(Date.now() + 60 * 1000);
            await releaseJobForRetry(job.id, {
              nextRetryAt: nextRetry,
              errorCode: "RECONCILIATION_REQUIRED",
              errorMessage: `照合チェック通信例外: ${String(reconcileErr)}`,
            }, prisma).catch(() => {});
            result.retriedCount++;
            continue;
          }
        }
      }

      // 3.4 Execute posting via Adapter (or Phase 8-39 Official X API v2 Media Pipeline)
      const hasMediaAttachments = Boolean(payload.mediaUrls && payload.mediaUrls.length > 0);
      const shouldUseOfficialV2MediaPipeline =
        hasMediaAttachments && (!options.posterAdapter || Boolean(options.useRealV2MediaFlowForTest));

      if (shouldUseOfficialV2MediaPipeline) {
        // Recovery guard: if a previous attempt succeeded on X but DB commit threw, NEVER re-post!
        const pendingSyncTweetId =
          payload.mediaUploadState?.stage === "POST_SUCCEEDED_DB_SYNC_PENDING" &&
          isValidNumericXId(payload.mediaUploadState?.publishedTweetId)
            ? payload.mediaUploadState.publishedTweetId
            : null;

        let mediaOutcome: Awaited<ReturnType<typeof executeOfficialMediaPostV2>>;
        if (pendingSyncTweetId) {
          mediaOutcome = {
            status: "SUCCESS",
            tweetId: pendingSyncTweetId,
            mediaIds: payload.mediaUploadState?.mediaIds || [],
          };
        } else {
          mediaOutcome = await executeOfficialMediaPostV2({
            xAccountId: account.id,
            userId: account.userId,
            sourceStockId: job.sourceStockId,
            credentials: {
              apiKey: rawApiKey,
              apiSecret: rawApiSecret,
              accessToken: rawAccessToken,
              accessSecret: rawAccessSecret,
            },
            text: payload.content,
            mediaUrls: payload.mediaUrls || [],
            quoteTweetId: quoteId,
            replyToTweetId: replyId,
            existingState: payload.mediaUploadState,
            remainingWorkerBudgetMs: Math.max(5000, timeLimitMs - (Date.now() - startTime)),
            env: options.mediaEnv,
            mediaFetchImpl: options.mediaFetchImpl,
            xV2Deps: {
              fetchImpl: options.xV2FetchImpl,
              sleepImpl: options.xV2SleepImpl,
              nowImpl: () => now.getTime(),
            },
          });
        }

        // 3.4-a Video processing still in progress on X: persist state & yield cleanly without blocking Worker
        if (mediaOutcome.status === "PENDING_VIDEO_PROCESSING") {
          const nextPayload: JobPayloadSnapshot = {
            ...payload,
            mediaUploadState: mediaOutcome.mediaUploadState,
          };
          await prisma.postJob.update({
            where: { id: job.id },
            data: {
              status: JobStatus.PENDING,
              payload: nextPayload as any,
              nextRetryAt: mediaOutcome.nextRetryAt,
              errorCode: "VIDEO_PROCESSING_PENDING",
              errorMessage: mediaOutcome.message,
              lockedAt: null,
              workerId: null,
              // Do not burn failure retry attempts during legitimate X video transcoding waits
              attemptCount: Math.max(0, job.attemptCount - 1),
            },
          });
          result.retriedCount++;
          result.jobs.push({
            id: job.id,
            jobType: job.jobType,
            status: JobStatus.PENDING,
            errorCode: "VIDEO_PROCESSING_PENDING",
            errorMessage: mediaOutcome.message,
          });
          continue;
        }

        // 3.4-b Indeterminate outcome after POST /2/tweets: NEVER blind-resend!
        if (mediaOutcome.status === "INDETERMINATE") {
          const nextPayload: JobPayloadSnapshot = {
            ...payload,
            mediaUploadState: mediaOutcome.mediaUploadState,
          };
          const nextRetry = new Date(now.getTime() + 2 * 60 * 1000);
          await prisma.postJob.update({
            where: { id: job.id },
            data: {
              status: JobStatus.PENDING,
              payload: nextPayload as any,
              nextRetryAt: nextRetry,
              errorCode: "RECONCILIATION_REQUIRED",
              errorMessage: mediaOutcome.errorMessage,
              lockedAt: null,
              workerId: null,
            },
          });
          result.retriedCount++;
          result.jobs.push({
            id: job.id,
            jobType: job.jobType,
            status: JobStatus.PENDING,
            errorCode: "RECONCILIATION_REQUIRED",
            errorMessage: mediaOutcome.errorMessage,
          });
          continue;
        }

        // 3.4-c Success: strictly require valid numeric Post ID & atomic DB commit
        if (mediaOutcome.status === "SUCCESS" && isValidNumericXId(mediaOutcome.tweetId)) {
          const currentProvider = (account.postingApiProvider || "OFFICIAL") as PostingApiProvider;
          const estimatedLogCost = estimatePostCost(currentProvider, {
            hasUrl: Boolean(payload.content && /https?:\/\//i.test(payload.content)),
            isQuote: Boolean(quoteId),
            isReply: Boolean(replyId),
          });
          const completedAt = new Date();

          const commitSuccess = async (tx: any) => {
            await tx.postJob.update({
              where: { id: job.id },
              data: {
                status: JobStatus.COMPLETED,
                publishedTweetId: mediaOutcome.tweetId,
                completedAt,
                lockedAt: null,
                workerId: null,
                errorCode: null,
                errorMessage: null,
              },
            });

            if (tx.xAccount?.update) {
              await tx.xAccount.update({
                where: { id: account.id },
                data: {
                  dailyPostCount: { increment: 1 },
                  lastPostDate: todayJst,
                },
              });
            }

            await tx.postLog.create({
              data: {
                xAccountId: account.id,
                postType: job.jobType,
                originalPostId: quoteId || replyId || null,
                targetHandle: payload.targetHandle || null,
                newPostId: mediaOutcome.tweetId,
                status: "SUCCESS",
                apiProvider: currentProvider,
                apiCostUsd: estimatedLogCost,
                replyContent: payload.replyContent || null,
                replyMediaUrls: payload.replyMediaUrls ? payload.replyMediaUrls.join(",") : null,
              },
            });

            if (job.sourceStockId) {
              await tx.normalPostStock.update({
                where: { id: job.sourceStockId },
                data: { isPosted: true },
              });
            }
          };

          try {
            if (typeof (prisma as any).$transaction === "function") {
              await (prisma as any).$transaction(async (tx: any) => {
                await commitSuccess(tx);
              });
            } else {
              await commitSuccess(prisma);
            }
          } catch (dbCommitErr: any) {
            // Post already succeeded on X! NEVER resend tweet — persist publishedTweetId for safe DB sync.
            console.error(
              `[Worker ${workerId}] Post succeeded on X (tweetId=${mediaOutcome.tweetId}) but DB commit failed:`,
              dbCommitErr?.message || dbCommitErr
            );
            const syncPayload: JobPayloadSnapshot = {
              ...payload,
              mediaUploadState: {
                xAccountId: account.id,
                sourceStockId: job.sourceStockId || undefined,
                mediaType: payload.mediaUrls?.some((u) => u.toLowerCase().endsWith(".mp4"))
                  ? "VIDEO"
                  : "IMAGE",
                mediaUrls: payload.mediaUrls || [],
                mediaIds: mediaOutcome.mediaIds,
                stage: "POST_SUCCEEDED_DB_SYNC_PENDING",
                publishedTweetId: mediaOutcome.tweetId,
                updatedAt: new Date().toISOString(),
              },
            };
            await prisma.postJob
              .update({
                where: { id: job.id },
                data: {
                  status: JobStatus.FAILED,
                  publishedTweetId: mediaOutcome.tweetId,
                  payload: syncPayload as any,
                  errorCode: "POST_SUCCEEDED_DB_UPDATE_FAILED",
                  errorMessage: `X投稿は成功（Post ID: ${mediaOutcome.tweetId}）しましたがDB更新に失敗しました。二重投稿防止のため再送しません。`,
                  lockedAt: null,
                  workerId: null,
                },
              })
              .catch(() => {});

            result.failedCount++;
            result.jobs.push({
              id: job.id,
              jobType: job.jobType,
              status: JobStatus.FAILED,
              tweetId: mediaOutcome.tweetId,
              errorCode: "POST_SUCCEEDED_DB_UPDATE_FAILED",
              errorMessage: "X投稿成功後のDB更新失敗（自動再送停止）",
            });
            continue;
          }

          if (
            account.autoReplyEnabled &&
            (job.jobType === JobType.NORMAL_POST || job.jobType === JobType.QUOTE_POST)
          ) {
            const buzzTimings = options.buzzMeasurementTimings || [1, 5, 15];
            await enqueueBuzzMeasurementJobs(
              {
                xAccountId: account.id,
                publishedTweetId: mediaOutcome.tweetId,
                publishedAt: now,
                timingsMinutes: buzzTimings,
                threshold: account.replyThreshold ?? 1000,
                likesThreshold: account.replyThreshold ?? 1000,
              },
              prisma
            ).catch(() => {});
          }

          result.successCount++;
          result.jobs.push({
            id: job.id,
            jobType: job.jobType,
            status: JobStatus.COMPLETED,
            tweetId: mediaOutcome.tweetId,
          });
          continue;
        }

        // 3.4-d Media or Post Failure: NEVER consume stock, respect 429 Retry-After
        const mediaErrCode =
          mediaOutcome.status === "FAILED" ? mediaOutcome.errorCode : "INVALID_TWEET_ID_RETURNED";
        const mediaErrMsg =
          mediaOutcome.status === "FAILED"
            ? mediaOutcome.errorMessage
            : "有効な数値Post IDが返却されなかったため失敗扱いとしました。";
        const isMediaRetryable = mediaOutcome.status === "FAILED" && mediaOutcome.retryable;

        if (!isMediaRetryable || job.attemptCount >= job.maxAttempts) {
          await markJobFailed(
            job.id,
            {
              errorCode: mediaErrCode,
              errorMessage: mediaErrMsg,
            },
            prisma
          );

          await prisma.postLog
            .create({
              data: {
                xAccountId: account.id,
                postType: job.jobType,
                originalPostId: quoteId || replyId || null,
                targetHandle: payload.targetHandle || null,
                newPostId: null,
                status: "FAILED",
                apiProvider: account.postingApiProvider || "OFFICIAL",
                apiCostUsd: 0,
                replyContent: mediaErrMsg.slice(0, 200),
              },
            })
            .catch(() => {});

          result.failedCount++;
          result.jobs.push({
            id: job.id,
            jobType: job.jobType,
            status: JobStatus.FAILED,
            errorCode: mediaErrCode,
            errorMessage: mediaErrMsg,
          });
        } else {
          const retryAfterSecs =
            mediaOutcome.status === "FAILED" ? mediaOutcome.retryAfterSeconds : undefined;
          const nextRetry = retryAfterSecs
            ? new Date(now.getTime() + retryAfterSecs * 1000)
            : calculateNextRetryTime(job.attemptCount, now);
          await releaseJobForRetry(
            job.id,
            {
              nextRetryAt: nextRetry,
              errorCode: mediaErrCode,
              errorMessage: mediaErrMsg,
            },
            prisma
          );
          result.retriedCount++;
          result.jobs.push({
            id: job.id,
            jobType: job.jobType,
            status: JobStatus.PENDING,
            errorCode: mediaErrCode,
            errorMessage: `Retry scheduled at ${nextRetry.toISOString()}: ${mediaErrMsg}`,
          });
        }
        continue;
      }

      let postResult: { success: boolean; tweetId?: string; error?: any };

      postResult = await adapter.postTweet({
        apiKey: rawApiKey,
        apiSecret: rawApiSecret,
        accessToken: rawAccessToken,
        accessSecret: rawAccessSecret,
        text: payload.content,
        quoteTweetId: quoteId,
        mediaUrls: payload.mediaUrls,
        replyToTweetId: replyId,
      });

      // 3.5 Handle Success
      if (postResult.success && postResult.tweetId) {
        await markJobCompleted(job.id, { publishedTweetId: postResult.tweetId }, new Date(), prisma);

        // Increment daily post count for account
        if (prisma.xAccount?.update) {
          await prisma.xAccount.update({
            where: { id: account.id },
            data: {
              dailyPostCount: { increment: 1 },
              lastPostDate: todayJst,
            },
          }).catch((e) => console.warn(`[Worker] Failed to increment dailyPostCount:`, e));
        }

        // Record PostLog with separated read and write costs if quote post
        const readCost = payload.extra?.readCostUsd;
        const writeCost = payload.extra?.writeCostUsd;
        const costNote = readCost !== undefined ? `[Costs] read:$${readCost}, write:$${writeCost}` : null;

        const currentProvider = (account.postingApiProvider || "OFFICIAL") as PostingApiProvider;
        const estimatedLogCost = estimatePostCost(currentProvider, {
          hasUrl: Boolean(payload.content && /https?:\/\//i.test(payload.content)),
          isQuote: Boolean(quoteId),
          isReply: Boolean(replyId),
        });

        await prisma.postLog.create({
          data: {
            xAccountId: account.id,
            postType: job.jobType,
            originalPostId: quoteId || replyId || null,
            targetHandle: payload.targetHandle || null,
            newPostId: postResult.tweetId,
            status: "SUCCESS",
            apiProvider: currentProvider,
            apiCostUsd: estimatedLogCost,
            replyContent: payload.replyContent || costNote,
            replyMediaUrls: payload.replyMediaUrls ? payload.replyMediaUrls.join(",") : null,
          },
        }).catch((e) => console.error(`[Worker] Failed to create PostLog:`, e));

        // Mark stock as posted if applicable
        if (job.sourceStockId) {
          await prisma.normalPostStock.update({
            where: { id: job.sourceStockId },
            data: { isPosted: true },
          }).catch((e) => {});
        }

        // If buzz monitoring is enabled, enqueue individual measurement jobs for specific post-publication timings (1m, 5m, 15m)
        if (account.autoReplyEnabled && (job.jobType === JobType.NORMAL_POST || job.jobType === JobType.QUOTE_POST)) {
          const buzzTimings = options.buzzMeasurementTimings || [1, 5, 15];
          await enqueueBuzzMeasurementJobs({
            xAccountId: account.id,
            publishedTweetId: postResult.tweetId,
            publishedAt: now,
            timingsMinutes: buzzTimings,
            threshold: account.replyThreshold ?? 1000,
            likesThreshold: account.replyThreshold ?? 1000,
          }, prisma).catch((e) => console.warn(`[Worker] Failed to enqueue buzz measurement jobs:`, e));
        }

        result.successCount++;
        result.jobs.push({
          id: job.id,
          jobType: job.jobType,
          status: JobStatus.COMPLETED,
          tweetId: postResult.tweetId,
        });
      } else {
        // 3.6 Handle Failure & Decide Retry
        const errObj = postResult.error;
        const rawErrMsg = errObj?.message || "Post execution failed";
        let errCode = errObj?.errorCode || errObj?.code || "POST_FAILED";
        let errMsg = rawErrMsg;

        const isNetworkTimeoutOrDisconnect =
          errCode === "NETWORK_TIMEOUT" ||
          errCode === "NETWORK_ERROR" ||
          errCode === "ETIMEDOUT" ||
          errCode === "ECONNRESET" ||
          errCode === "SOCKET_HANG_UP" ||
          errCode === "RECONCILIATION_REQUIRED" ||
          String(rawErrMsg).toLowerCase().includes("timeout") ||
          String(rawErrMsg).toLowerCase().includes("econnreset") ||
          String(rawErrMsg).toLowerCase().includes("socket hang up");

        if (isNetworkTimeoutOrDisconnect) {
          errCode = "RECONCILIATION_REQUIRED";
          errMsg = `通信切断またはタイムアウトが発生しました。二重投稿防止のため次回実行時に照合確認を行います (${rawErrMsg})`;
        }

        // Terminal errors that should NOT be retried
        const isTerminal =
          errCode === "INVALID_CREDENTIALS" ||
          errCode === "PAYMENT_REQUIRED" ||
          errCode === "WRITE_PERMISSION_DENIED" ||
          errCode === "BAD_REQUEST";

        if (isTerminal || job.attemptCount >= job.maxAttempts) {
          await markJobFailed(job.id, {
            errorCode: String(errCode),
            errorMessage: String(errMsg),
          }, prisma);

          await prisma.postLog.create({
            data: {
              xAccountId: account.id,
              postType: job.jobType,
              originalPostId: quoteId || replyId || null,
              targetHandle: payload.targetHandle || null,
              newPostId: null,
              status: "FAILED",
              apiProvider: account.postingApiProvider || "OFFICIAL",
            },
          }).catch((e) => {});

          result.failedCount++;
          result.jobs.push({
            id: job.id,
            jobType: job.jobType,
            status: JobStatus.FAILED,
            errorCode: String(errCode),
            errorMessage: String(errMsg),
          });
        } else {
          // Recoverable error: Schedule Exponential Backoff Retry with errorCode preserved
          const nextRetry = calculateNextRetryTime(job.attemptCount, new Date());
          await releaseJobForRetry(job.id, {
            nextRetryAt: nextRetry,
            errorCode: String(errCode),
            errorMessage: String(errMsg),
          }, prisma);

          result.retriedCount++;
          result.jobs.push({
            id: job.id,
            jobType: job.jobType,
            status: JobStatus.PENDING,
            errorCode: String(errCode),
            errorMessage: `Retry scheduled at ${nextRetry.toISOString()}: ${errMsg}`,
          });
        }
      }

    } catch (jobErr: any) {
      console.error(`[Worker ${workerId}] Error processing job ${job.id}:`, jobErr);
      await markJobFailed(job.id, {
        errorCode: "UNHANDLED_EXCEPTION",
        errorMessage: jobErr?.message || "Unhandled worker exception",
      }, prisma).catch(() => {});

      result.failedCount++;
      result.jobs.push({
        id: job.id,
        jobType: job.jobType,
        status: JobStatus.FAILED,
        errorCode: "UNHANDLED_EXCEPTION",
        errorMessage: jobErr?.message || "Unhandled worker exception",
      });
    }
  }

  result.elapsedMs = Date.now() - startTime;
  return result;
}
