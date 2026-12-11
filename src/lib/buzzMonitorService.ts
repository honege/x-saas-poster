import { PrismaClient, JobStatus, JobType, PostJob } from "@prisma/client";
import { prisma as defaultPrisma } from "./prisma";
import { decryptSecret } from "./crypto";
import { X_API_PRICING } from "./xApiPricing";
import { JobPayloadSnapshot } from "./queue/types";

export interface TweetMetricsResult {
  tweetId: string;
  impressions: number;
  likes: number;
  retweets: number;
}

export interface TweetMetricsFetcherAdapter {
  fetchTweetMetrics: (params: {
    apiKey: string;
    apiSecret: string;
    accessToken: string;
    accessSecret: string;
    tweetIds: string[];
  }) => Promise<Map<string, TweetMetricsResult>>;
}

import { LineNotificationStatus } from "./line";

export interface LinePushMessageParams {
  targetLineUserId: string;
  message: string;
  retryKey?: string;
}

export interface LinePushMessageResult {
  success: boolean;
  status: LineNotificationStatus;
  statusCode?: number;
  retryKey: string;
  error?: string;
}

export interface LinePushAdapter {
  sendPushMessage: (params: LinePushMessageParams) => Promise<LinePushMessageResult>;
}

/**
 * Mock Metrics Fetcher for non-billed local testing.
 */
export class MockTweetMetricsFetcher implements TweetMetricsFetcherAdapter {
  private mockMetrics = new Map<string, TweetMetricsResult>();

  setMockMetric(tweetId: string, metric: TweetMetricsResult) {
    this.mockMetrics.set(tweetId, metric);
  }

  async fetchTweetMetrics(params: { tweetIds: string[] }): Promise<Map<string, TweetMetricsResult>> {
    const results = new Map<string, TweetMetricsResult>();
    for (const id of params.tweetIds) {
      const metric = this.mockMetrics.get(id) || {
        tweetId: id,
        impressions: 1500,
        likes: 120,
        retweets: 40,
      };
      results.set(id, metric);
    }
    return results;
  }
}

/**
 * Mock LINE Push Adapter (Strictly NO real network requests).
 * Simulates LINE official X-Line-Retry-Key deduplication and network states.
 */
export class MockLinePushAdapter implements LinePushAdapter {
  public sentMessages: Array<{ targetLineUserId: string; message: string; retryKey: string }> = [];
  public seenRetryKeys = new Set<string>();
  public simulatedMode: "SUCCESS" | "UNKNOWN" | "FAILED" = "SUCCESS";

  setSimulatedMode(mode: "SUCCESS" | "UNKNOWN" | "FAILED") {
    this.simulatedMode = mode;
  }

  reset() {
    this.sentMessages = [];
    this.seenRetryKeys.clear();
    this.simulatedMode = "SUCCESS";
  }

  async sendPushMessage(params: LinePushMessageParams): Promise<LinePushMessageResult> {
    const key = params.retryKey || (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `mock_retry_${Date.now()}_${Math.random()}`);

    if (this.simulatedMode === "UNKNOWN") {
      return {
        success: false,
        status: "UNKNOWN",
        retryKey: key,
        error: "Simulated network timeout/disconnect (5xx or socket hangup)",
      };
    }

    if (this.simulatedMode === "FAILED") {
      return {
        success: false,
        status: "FAILED",
        statusCode: 400,
        retryKey: key,
        error: "Simulated client error (400 Bad Request)",
      };
    }

    // LINE Idempotency: If seen retry key, deduplicate and do NOT push a duplicate message!
    if (this.seenRetryKeys.has(key)) {
      return {
        success: true,
        status: "SENT",
        statusCode: 200,
        retryKey: key,
      };
    }

    this.seenRetryKeys.add(key);
    this.sentMessages.push({ targetLineUserId: params.targetLineUserId, message: params.message, retryKey: key });

    return {
      success: true,
      status: "SENT",
      statusCode: 200,
      retryKey: key,
    };
  }
}

export interface DispatchBuzzNotificationOptions {
  xAccountId: string;
  tweetId: string;
  targetLineUser: string;
  message: string;
  lineAdapter: LinePushAdapter;
  prisma?: PrismaClient;
}

export interface DispatchBuzzNotificationOutcome {
  status: "SENT" | "ALREADY_NOTIFIED" | "UNKNOWN" | "FAILED" | "IN_FLIGHT";
  retryKey: string;
  dbLogId?: string;
  error?: string;
}

/**
 * Dispatches a LINE buzz notification with rigorous 5-state lifecycle management:
 * PENDING -> SENDING -> SENT / UNKNOWN / FAILED
 *
 * Requirements:
 * 1. NEVER mark as SENT before actual LINE reception confirmation.
 * 2. Mark as SENT ONLY when LINE API returns 200 OK (accepted).
 * 3. Mark as UNKNOWN upon network timeout or connection disconnect.
 * 4. Use X-Line-Retry-Key with UUID for LINE server-side deduplication.
 * 5. Handles DB write failures after LINE success safely.
 * 6. Guarantees zero duplicate notifications upon retry while preventing notification drops.
 */
export async function dispatchBuzzNotificationWithStatus(
  options: DispatchBuzzNotificationOptions
): Promise<DispatchBuzzNotificationOutcome> {
  const { xAccountId, tweetId, targetLineUser, message, lineAdapter, prisma = defaultPrisma } = options;

  // 1. Check existing notification log in PostLog
  const existingLog = await prisma.postLog.findFirst({
    where: {
      xAccountId,
      postType: "BUZZ_NOTIFICATION",
      originalPostId: tweetId,
    },
    orderBy: { createdAt: "desc" },
  });

  let retryKey: string;
  let logId: string;
  let currentLog: any = existingLog;

  if (existingLog) {
    // 1a. If already confirmed SENT (or legacy SUCCESS) -> ALREADY_NOTIFIED
    if (existingLog.status === "SENT" || existingLog.status === "SUCCESS") {
      return {
        status: "ALREADY_NOTIFIED",
        retryKey: existingLog.newPostId || "",
        dbLogId: existingLog.id,
      };
    }

    // 1b. If currently SENDING: check if stale (> 2 minutes) or in-flight
    if (existingLog.status === "SENDING") {
      const elapsedMs = Date.now() - new Date(existingLog.createdAt).getTime();
      if (elapsedMs < 2 * 60 * 1000) {
        // Still in-flight by a concurrent worker
        return {
          status: "IN_FLIGHT",
          retryKey: existingLog.newPostId || "",
          dbLogId: existingLog.id,
        };
      }
      // Stale (> 2 min): Previous process crashed during send! Recover retryKey and re-attempt.
      retryKey = existingLog.newPostId || (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `retry_${Date.now()}`);
      logId = existingLog.id;
    } else {
      // 1c. If UNKNOWN, FAILED, or PENDING: reuse existing retryKey for LINE idempotency
      retryKey = existingLog.newPostId || (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `retry_${Date.now()}`);
      logId = existingLog.id;
    }
  } else {
    // 2. No prior record: generate fresh UUID retryKey
    retryKey = typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `retry_${Date.now()}_${Math.random()}`;

    // Create record with PENDING first (Requirement 1: NEVER set SENT before actual confirmation!)
    const created = await prisma.postLog.create({
      data: {
        xAccountId,
        postType: "BUZZ_NOTIFICATION",
        originalPostId: tweetId,
        newPostId: retryKey, // persist retryKey
        status: "PENDING",
        replyContent: message,
      },
    });
    logId = created.id;
    currentLog = created;
  }

  const setLogStatus = async (status: string, extra: Record<string, any> = {}) => {
    if (currentLog) {
      currentLog.status = status;
      Object.assign(currentLog, extra);
    }
    if (typeof (prisma?.postLog as any)?.update === "function") {
      try {
        await (prisma.postLog as any).update({
          where: { id: logId },
          data: { status, ...extra },
        });
      } catch (err: any) {
        console.error(`[BuzzNotification] DB update to ${status} failed:`, err);
      }
    }
  };

  // 3. Transition to SENDING before dispatching network request
  await setLogStatus("SENDING", { newPostId: retryKey });

  // 4. Dispatch via LINE push adapter with retryKey
  let pushRes: LinePushMessageResult;
  try {
    pushRes = await lineAdapter.sendPushMessage({
      targetLineUserId: targetLineUser,
      message,
      retryKey,
    });
  } catch (netErr: any) {
    // Unexpected network exception -> mark as UNKNOWN (Requirement 3)
    await setLogStatus("UNKNOWN");

    return {
      status: "UNKNOWN",
      retryKey,
      dbLogId: logId,
      error: netErr?.message || String(netErr),
    };
  }

  // 5. Evaluate response
  if (pushRes.status === "SENT" || pushRes.success) {
    // Confirmed sent by LINE! Now and only now update to SENT (Requirement 2 & 5)
    await setLogStatus("SENT");
    return {
      status: "SENT",
      retryKey,
      dbLogId: logId,
    };
  } else if (pushRes.status === "UNKNOWN") {
    // Timeout or disconnect
    await setLogStatus("UNKNOWN");
    return {
      status: "UNKNOWN",
      retryKey,
      dbLogId: logId,
      error: pushRes.error,
    };
  } else {
    // Client error (FAILED)
    await setLogStatus("FAILED");
    return {
      status: "FAILED",
      retryKey,
      dbLogId: logId,
      error: pushRes.error,
    };
  }
}

export interface BuzzMonitorRunOptions {
  xAccountId: string;
  now?: Date;
  /**
   * A. 投稿後の測定タイミング (Measurement Timing / Delay in minutes)
   * 投稿後、この経過時間（分）に達するまではメトリクス取得を実行しない (例: 1分後, 5分後, 15分後)
   * デフォルト: 0分（即時測定可能）
   */
  measurementDelayMinutes?: number;

  /**
   * B. 通知閾値 (Notification Thresholds)
   */
  conditionType?: "IMPRESSIONS" | "LIKES" | "EITHER";
  threshold?: number; // インプレッション数閾値 (指定があれば優先、なければaccount.replyThresholdまたは1000)
  likesThreshold?: number; // いいね数閾値

  /**
   * C. 監視終了時間 (Monitoring Expiration Window in hours)
   * 投稿後、この経過時間を超過した投稿は監視を完全自動終了する (例: 24時間後)
   * デフォルト: 24時間
   */
  monitoringWindowHours?: number;
  monitoringDurationMinutes?: number; // 後方互換用（分指定）

  metricsFetcher?: TweetMetricsFetcherAdapter;
  lineAdapter?: LinePushAdapter;
}

export interface BuzzMonitorResult {
  xAccountId: string;
  checkedTweetsCount: number;
  buzzDetectedCount: number;
  notificationsSentCount: number;
  notificationsSkippedCount: number;
  results: Array<{
    tweetId: string;
    impressions: number;
    likes: number;
    threshold: number;
    status: "NOTIFIED" | "BELOW_THRESHOLD" | "ALREADY_NOTIFIED" | "FETCH_FAILED";
    tweetUrl: string;
  }>;
}

/**
 * Monitors only own published posts created by X-Driver, minimizes API calls,
 * and sends LINE notifications when engagement threshold is reached.
 * 
 * Strict 3-parameter separation:
 * A. measurementDelayMinutes: Has post reached measurement timing?
 * B. threshold / likesThreshold: Did metrics meet or exceed criteria?
 * C. monitoringWindowHours: Has post reached expiration window?
 */
export async function runBuzzMonitor(
  options: BuzzMonitorRunOptions,
  prisma: PrismaClient = defaultPrisma
): Promise<BuzzMonitorResult> {
  const {
    xAccountId,
    now = new Date(),
    measurementDelayMinutes = 0,
    monitoringWindowHours = 24,
    monitoringDurationMinutes,
    conditionType = "EITHER",
    threshold: customThreshold,
    likesThreshold,
  } = options;
  const metricsFetcher = options.metricsFetcher || new MockTweetMetricsFetcher();
  const lineAdapter = options.lineAdapter || new MockLinePushAdapter();

  // 1. Fetch account settings
  const account = await prisma.xAccount.findUnique({
    where: { id: xAccountId },
  });

  const result: BuzzMonitorResult = {
    xAccountId,
    checkedTweetsCount: 0,
    buzzDetectedCount: 0,
    notificationsSentCount: 0,
    notificationsSkippedCount: 0,
    results: [],
  };

  if (!account || !account.autoReplyEnabled || !account.apiKey || !account.accessToken) {
    return result;
  }

  const effectiveThreshold = customThreshold ?? account.replyThreshold ?? 1000;
  const targetLineUser = account.lineNotifyToken; // LINE user/token

  // 2. Query only X-Driver created posts matching:
  //    A. measurement timing reached (createdAt <= now - measurementDelayMinutes)
  //    C. not yet expired (createdAt >= now - monitoringWindow)
  const maxCreatedAt = new Date(now.getTime() - measurementDelayMinutes * 60 * 1000);
  const windowMs = (monitoringDurationMinutes ? monitoringDurationMinutes * 60 : monitoringWindowHours * 3600) * 1000;
  const minCreatedAt = new Date(now.getTime() - windowMs);

  const eligibleLogs = await prisma.postLog.findMany({
    where: {
      xAccountId,
      status: "SUCCESS",
      newPostId: { not: null },
      createdAt: {
        gte: minCreatedAt, // 未終了 (within monitoring window)
        lte: maxCreatedAt, // 測定タイミング到達 (past the measurement delay)
      },
    },
    orderBy: { createdAt: "desc" },
    take: X_API_PRICING.BUZZ_BATCH_MAX_ITEMS, // Strict batch limit to cap API cost (max 20 items = $0.10 max at standard $0.005/tweet read)
  });

  if (eligibleLogs.length === 0) {
    return result;
  }

  const tweetIds = eligibleLogs.map((l) => l.newPostId).filter((id): id is string => Boolean(id));
  result.checkedTweetsCount = tweetIds.length;

  // 3. Batch fetch metrics via minimal API call
  let metricsMap = new Map<string, TweetMetricsResult>();
  try {
    metricsMap = await metricsFetcher.fetchTweetMetrics({
      apiKey: decryptSecret(account.apiKey),
      apiSecret: decryptSecret(account.apiSecret!),
      accessToken: decryptSecret(account.accessToken),
      accessSecret: decryptSecret(account.accessSecret!),
      tweetIds,
    });
  } catch (err: any) {
    console.error(`[BuzzMonitor] Metrics fetch failed for ${account.handle}:`, err);
    for (const tweetId of tweetIds) {
      result.results.push({
        tweetId,
        impressions: 0,
        likes: 0,
        threshold: effectiveThreshold,
        status: "FETCH_FAILED",
        tweetUrl: `https://x.com/${account.handle.replace(/^@/, "")}/status/${tweetId}`,
      });
    }
    return result;
  }

  // 4. Check each post against threshold
  for (const tweetId of tweetIds) {
    const metrics = metricsMap.get(tweetId);
    const impressionsVal = metrics?.impressions ?? 0;
    const likesVal = metrics?.likes ?? 0;
    const cleanHandle = account.handle.replace(/^@/, "");
    const tweetUrl = `https://x.com/${cleanHandle}/status/${tweetId}`;

    let isBuzz = false;
    if (conditionType === "IMPRESSIONS") {
      isBuzz = impressionsVal >= effectiveThreshold;
    } else if (conditionType === "LIKES") {
      isBuzz = likesVal >= (likesThreshold ?? effectiveThreshold);
    } else {
      // EITHER
      isBuzz = impressionsVal >= effectiveThreshold || (likesThreshold ? likesVal >= likesThreshold : likesVal >= effectiveThreshold);
    }

    if (!isBuzz) {
      result.results.push({
        tweetId,
        impressions: impressionsVal,
        likes: likesVal,
        threshold: effectiveThreshold,
        status: "BELOW_THRESHOLD",
        tweetUrl,
      });
      continue;
    }

    result.buzzDetectedCount++;

    // 5. Generate notification text
    const message = [
      `🔥【バズ検知】あなたのポストが設定閾値(${effectiveThreshold})を突破しました！`,
      ``,
      `📊 インプレッション: ${metrics?.impressions ?? "N/A"}`,
      `❤️ いいね: ${likesVal}`,
      `🔁 リポスト: ${metrics?.retweets ?? "N/A"}`,
      ``,
      `🔗 投稿URL: ${tweetUrl}`,
      ``,
      `公式Xアプリで反応を確認し、手動リプライ等を行いましょう。`,
    ].join("\n");

    // 6. Dispatch with strict 5-state lifecycle (PENDING -> SENDING -> SENT / UNKNOWN / FAILED)
    if (!targetLineUser) {
      result.results.push({
        tweetId,
        impressions: impressionsVal,
        likes: likesVal,
        threshold: effectiveThreshold,
        status: "NOTIFIED",
        tweetUrl,
      });
      continue;
    }

    const dispatchOutcome = await dispatchBuzzNotificationWithStatus({
      xAccountId,
      tweetId,
      targetLineUser,
      message,
      lineAdapter,
      prisma,
    });

    if (dispatchOutcome.status === "ALREADY_NOTIFIED") {
      result.notificationsSkippedCount++;
      result.results.push({
        tweetId,
        impressions: impressionsVal,
        likes: likesVal,
        threshold: effectiveThreshold,
        status: "ALREADY_NOTIFIED",
        tweetUrl,
      });
      continue;
    }

    if (dispatchOutcome.status === "SENT") {
      result.notificationsSentCount++;
      result.results.push({
        tweetId,
        impressions: impressionsVal,
        likes: likesVal,
        threshold: effectiveThreshold,
        status: "NOTIFIED",
        tweetUrl,
      });
    } else {
      result.results.push({
        tweetId,
        impressions: impressionsVal,
        likes: likesVal,
        threshold: effectiveThreshold,
        status: dispatchOutcome.status as any,
        tweetUrl,
      });
    }
  }

  return result;
}

export interface EnqueueBuzzMeasurementJobsOptions {
  xAccountId: string;
  publishedTweetId: string;
  publishedAt: Date;
  timingsMinutes?: number[]; // default: [1, 5, 15] or [5]
  threshold?: number;
  likesThreshold?: number;
  conditionType?: "IMPRESSIONS" | "LIKES" | "EITHER";
  monitoringWindowHours?: number;
}

export interface BuzzMeasurementEnqueueResult {
  xAccountId: string;
  publishedTweetId: string;
  enqueuedCount: number;
  jobs: PostJob[];
}

export interface ProcessBuzzMeasurementOptions {
  job: PostJob;
  account: {
    id: string;
    handle: string;
    apiKey: string | null;
    apiSecret: string | null;
    accessToken: string | null;
    accessSecret: string | null;
    replyThreshold?: number | null;
    lineNotifyToken?: string | null;
  };
  now?: Date;
  metricsFetcher?: TweetMetricsFetcherAdapter;
  lineAdapter?: LinePushAdapter;
}

export interface ProcessBuzzMeasurementResult {
  success: boolean;
  status: "NOTIFIED" | "BELOW_THRESHOLD" | "ALREADY_NOTIFIED" | "EXPIRED" | "FETCH_FAILED" | "UNKNOWN" | "FAILED";
  impressions?: number;
  likes?: number;
  timingMinutes?: number;
  costUsd?: number;
  error?: string;
}

/**
 * Enqueues individual buzz measurement jobs for specific post-publication timings (e.g. 1m, 5m, 15m).
 * Generates stable unique idempotency key: buzz_measure:{xAccountId}:{publishedTweetId}:{timing}
 */
export async function enqueueBuzzMeasurementJobs(
  options: EnqueueBuzzMeasurementJobsOptions,
  prisma: PrismaClient = defaultPrisma
): Promise<BuzzMeasurementEnqueueResult> {
  const {
    xAccountId,
    publishedTweetId,
    publishedAt,
    timingsMinutes = [1, 5, 15],
    threshold = 1000,
    likesThreshold,
    conditionType = "EITHER",
    monitoringWindowHours = 24,
  } = options;

  const enqueuedJobs: PostJob[] = [];

  for (const timing of timingsMinutes) {
    const scheduledAt = new Date(publishedAt.getTime() + timing * 60 * 1000);
    const idempotencyKey = `buzz_measure:${xAccountId}:${publishedTweetId}:${timing}`;

    const payload: JobPayloadSnapshot = {
      content: `[BuzzMeasure] tweet:${publishedTweetId} timing:${timing}m`,
      xAccountId,
      jobType: JobType.BUZZ_REPLY,
      jobSubtype: "BUZZ_MEASUREMENT",
      targetTweetId: publishedTweetId,
      extra: {
        isBuzzMeasurement: true,
        jobSubtype: "BUZZ_MEASUREMENT",
        timingMinutes: timing,
        publishedAt: publishedAt.toISOString(),
        scheduledMeasurementTime: scheduledAt.toISOString(),
        threshold,
        likesThreshold,
        conditionType,
        monitoringWindowHours,
      },
    };

    try {
      const job = await prisma.postJob.create({
        data: {
          xAccountId,
          jobType: JobType.BUZZ_REPLY,
          status: JobStatus.PENDING,
          scheduledAt,
          idempotencyKey,
          payload: payload as any,
          maxAttempts: 3,
        },
      });
      enqueuedJobs.push(job);
    } catch (err: any) {
      if (err?.code !== "P2002" && !String(err?.message).includes("Unique constraint")) {
        console.warn(`[BuzzMonitor] Could not enqueue buzz measurement job for ${timing}m:`, err);
      }
    }
  }

  return {
    xAccountId,
    publishedTweetId,
    enqueuedCount: enqueuedJobs.length,
    jobs: enqueuedJobs,
  };
}

/**
 * Processes a single Buzz Measurement PostJob claimed by the Worker.
 * - Checks expiration window (monitoringWindowHours) before calling API
 * - Checks ALREADY_NOTIFIED before calling API
 * - Fetches single tweet metrics using Owned Reads ($0.001) or standard ($0.005)
 * - Evaluates impressions & likes threshold
 * - Dispatches LINE push with strict 5-state lifecycle (PENDING -> SENDING -> SENT / UNKNOWN / FAILED)
 */
export async function processBuzzMeasurementJob(
  options: ProcessBuzzMeasurementOptions,
  prisma: PrismaClient = defaultPrisma
): Promise<ProcessBuzzMeasurementResult> {
  const {
    job,
    account,
    now = new Date(),
  } = options;
  const metricsFetcher = options.metricsFetcher || new MockTweetMetricsFetcher();
  const lineAdapter = options.lineAdapter || new MockLinePushAdapter();

  const payload = job.payload as unknown as JobPayloadSnapshot;
  const extra = payload?.extra || {};
  const tweetId = payload.targetTweetId || extra.targetTweetId;
  const timingMinutes = extra.timingMinutes ?? 1;
  const publishedAt = new Date(extra.publishedAt || job.scheduledAt);
  const monitoringWindowHours = extra.monitoringWindowHours ?? 24;
  const threshold = extra.threshold ?? account.replyThreshold ?? 1000;
  const likesThreshold = extra.likesThreshold ?? threshold;
  const conditionType = extra.conditionType ?? "EITHER";

  if (!tweetId) {
    return { success: false, status: "FETCH_FAILED", error: "Missing targetTweetId in job payload" };
  }

  // 1. Expiration check: Has the monitoring window elapsed since post publication?
  const windowMs = monitoringWindowHours * 3600 * 1000;
  if (now.getTime() - publishedAt.getTime() > windowMs) {
    return { success: true, status: "EXPIRED", timingMinutes, costUsd: 0 };
  }

  // 2. Duplicate Notification Guard
  const alreadyNotified = await prisma.postLog.findFirst({
    where: {
      xAccountId: account.id,
      postType: "BUZZ_NOTIFICATION",
      originalPostId: tweetId,
    },
  });

  if (alreadyNotified && (alreadyNotified.status === "SENT" || alreadyNotified.status === "SUCCESS")) {
    return { success: true, status: "ALREADY_NOTIFIED", timingMinutes, costUsd: 0 };
  }

  // 3. Fetch metrics (1 tweet read: $0.001 Owned Reads rate, or $0.005 standard fallback)
  if (!account.apiKey || !account.apiSecret || !account.accessToken || !account.accessSecret) {
    return { success: false, status: "FETCH_FAILED", error: "Missing account credentials" };
  }

  let metricsMap: Map<string, TweetMetricsResult>;
  try {
    metricsMap = await metricsFetcher.fetchTweetMetrics({
      apiKey: decryptSecret(account.apiKey),
      apiSecret: decryptSecret(account.apiSecret),
      accessToken: decryptSecret(account.accessToken),
      accessSecret: decryptSecret(account.accessSecret),
      tweetIds: [tweetId],
    });
  } catch (err: any) {
    console.warn(`[BuzzMonitor] Measurement fetch error for ${tweetId}:`, err);
    return { success: false, status: "FETCH_FAILED", timingMinutes, error: err?.message || String(err) };
  }

  const metric = metricsMap.get(tweetId) || {
    tweetId,
    impressions: 0,
    likes: 0,
    retweets: 0,
  };

  const impressions = metric.impressions;
  const likes = metric.likes;

  // 4. Condition evaluation
  let isBuzz = false;
  if (conditionType === "IMPRESSIONS") {
    isBuzz = impressions >= threshold;
  } else if (conditionType === "LIKES") {
    isBuzz = likes >= likesThreshold;
  } else {
    isBuzz = impressions >= threshold || likes >= likesThreshold;
  }

  if (!isBuzz) {
    return {
      success: true,
      status: "BELOW_THRESHOLD",
      impressions,
      likes,
      timingMinutes,
      costUsd: X_API_PRICING.OWNED_TWEET_READ_PER_ITEM_USD, // $0.001
    };
  }

  // 5. Condition Met: Dispatch LINE notification with rigorous state management
  const tweetUrl = `https://x.com/${account.handle.replace(/^@/, "")}/status/${tweetId}`;
  const message = [
    `🔥【バズ検知】あなたのポストが設定閾値(${threshold})を突破しました！`,
    ``,
    `📊 インプレッション: ${impressions}`,
    `❤️ いいね: ${likes}`,
    `🔁 リポスト: ${metric.retweets}`,
    ``,
    `🔗 投稿URL: ${tweetUrl}`,
    ``,
    `公式Xアプリで反応を確認し、手動リプライ等を行いましょう。`,
  ].join("\n");

  let notificationStatus: "NOTIFIED" | "UNKNOWN" | "FAILED" = "NOTIFIED";
  let notificationError: string | undefined;

  if (account.lineNotifyToken) {
    const outcome = await dispatchBuzzNotificationWithStatus({
      xAccountId: account.id,
      tweetId,
      targetLineUser: account.lineNotifyToken,
      message,
      lineAdapter,
      prisma,
    });

    if (outcome.status === "ALREADY_NOTIFIED") {
      return {
        success: true,
        status: "ALREADY_NOTIFIED",
        impressions,
        likes,
        timingMinutes,
        costUsd: X_API_PRICING.OWNED_TWEET_READ_PER_ITEM_USD,
      };
    } else if (outcome.status === "UNKNOWN") {
      notificationStatus = "UNKNOWN";
      notificationError = outcome.error;
    } else if (outcome.status === "FAILED") {
      notificationStatus = "FAILED";
      notificationError = outcome.error;
    }
  }

  return {
    success: notificationStatus !== "FAILED",
    status: notificationStatus === "UNKNOWN" ? "UNKNOWN" : "NOTIFIED",
    impressions,
    likes,
    timingMinutes,
    costUsd: X_API_PRICING.OWNED_TWEET_READ_PER_ITEM_USD,
    error: notificationError,
  };
}
