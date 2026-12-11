import test from "node:test";
import assert from "node:assert/strict";
import { JobType, JobStatus, PostJob } from "@prisma/client";
import {
  dispatchBuzzNotificationWithStatus,
  processBuzzMeasurementJob,
  enqueueBuzzMeasurementJobs,
  MockLinePushAdapter,
  MockTweetMetricsFetcher,
  LinePushMessageParams,
  LinePushMessageResult,
} from "../src/lib/buzzMonitorService";
import { runJobWorkerCycle, TwitterPosterAdapter } from "../src/lib/queue/workerService";
import { isBuzzMeasurementJob, JobPayloadSnapshot } from "../src/lib/queue/types";

test("X-Driver Phase 16: LINE Notification 5-State & Buzz Job Segregation Reliability Suite", async (t) => {
  // ------------------------------------------------------------------
  // Helper to create an isolated mock database with in-memory tables
  // ------------------------------------------------------------------
  function createTestDb() {
    const state = {
      accounts: [
        {
          id: "acc_line_test_01",
          handle: "@line_creator",
          apiKey: "enc:test_key",
          apiSecret: "enc:test_secret",
          accessToken: "enc:test_token",
          accessSecret: "enc:test_token_secret",
          autoReplyEnabled: true,
          replyThreshold: 1000,
          selfReplyMode: "NOTIFY_ONLY",
          lineNotifyToken: "LINE_USER_TARGET_9999",
        },
      ],
      postLogs: [] as any[],
      postJobs: [] as any[],
    };

    const mockPrisma: any = {
      xAccount: {
        findUnique: async ({ where }: any) => state.accounts.find((a) => a.id === where.id) || null,
        findMany: async () => state.accounts,
      },
      postLog: {
        findMany: async ({ where }: any) => {
          return state.postLogs.filter((l) => {
            if (where?.xAccountId && l.xAccountId !== where.xAccountId) return false;
            if (where?.postType && l.postType !== where.postType) return false;
            if (where?.originalPostId && l.originalPostId !== where.originalPostId) return false;
            return true;
          });
        },
        findFirst: async ({ where }: any) => {
          return (
            state.postLogs.find((l) => {
              if (where?.xAccountId && l.xAccountId !== where.xAccountId) return false;
              if (where?.postType && l.postType !== where.postType) return false;
              if (where?.originalPostId && l.originalPostId !== where.originalPostId) return false;
              return true;
            }) || null
          );
        },
        create: async ({ data }: any) => {
          const l = {
            id: `log_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
            createdAt: new Date(),
            ...data,
          };
          state.postLogs.push(l);
          return l;
        },
        update: async ({ where, data }: any) => {
          const l = state.postLogs.find((x) => x.id === where.id);
          if (l) Object.assign(l, data);
          return l;
        },
      },
      postJob: {
        create: async ({ data }: any) => {
          const j = {
            id: `job_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
            status: JobStatus.PENDING,
            attemptCount: 0,
            maxAttempts: 3,
            createdAt: new Date(),
            ...data,
          };
          state.postJobs.push(j);
          return j;
        },
        findUnique: async ({ where }: any) => state.postJobs.find((j) => j.id === where.id) || null,
        findFirst: async () => null,
        findMany: async ({ where, take }: any) => {
          return state.postJobs
            .filter((j) => {
              if (where?.xAccountId && j.xAccountId !== where.xAccountId) return false;
              if (where?.status && typeof where.status === "string" && j.status !== where.status) return false;
              if (where?.status?.in && !where.status.in.includes(j.status)) return false;
              if (where?.scheduledAt?.lte && j.scheduledAt > where.scheduledAt.lte) return false;
              if (where?.lockedAt?.lte && (!j.lockedAt || j.lockedAt > where.lockedAt.lte)) return false;
              return true;
            })
            .slice(0, take || undefined);
        },
        update: async ({ where, data }: any) => {
          const j = state.postJobs.find((x) => x.id === where.id);
          if (j) Object.assign(j, data);
          return j;
        },
        updateMany: async ({ where, data }: any) => {
          let count = 0;
          for (const j of state.postJobs) {
            let match = true;
            if (where?.id && j.id !== where.id) match = false;
            if (where?.id?.in && !where.id.in.includes(j.id)) match = false;
            if (where?.status && typeof where.status === "string" && j.status !== where.status) match = false;
            if (where?.status?.in && !where.status.in.includes(j.status)) match = false;
            if (match) {
              Object.assign(j, data);
              count++;
            }
          }
          return { count };
        },
      },
      $transaction: async (cb: any) => {
        if (typeof cb === "function") {
          return cb(mockPrisma);
        }
        return Promise.all(cb);
      },
      normalPostStock: {
        findUnique: async () => null,
        update: async () => ({}),
      },
    };

    return { state, mockPrisma };
  }

  // ------------------------------------------------------------------
  // 1. 状態マシンの厳密性 (PENDING -> SENDING -> SENT) 検証
  // ------------------------------------------------------------------
  await t.test("1. LINE通知状態マシン: 送信前PENDING/SENDING -> 受付確認後SENTへの厳密遷移", async () => {
    const { state, mockPrisma } = createTestDb();
    const lineAdapter = new MockLinePushAdapter();

    let capturedStateDuringSend: string | null = null;
    // Intercept lineAdapter to verify status in DB while request is in-flight
    const originalSend = lineAdapter.sendPushMessage.bind(lineAdapter);
    lineAdapter.sendPushMessage = async (params: LinePushMessageParams): Promise<LinePushMessageResult> => {
      // Inspect PostLog in DB while in-flight
      const inFlightLog = state.postLogs.find((l) => l.originalPostId === "tw-101");
      capturedStateDuringSend = inFlightLog?.status || null;
      return originalSend(params);
    };

    const outcome = await dispatchBuzzNotificationWithStatus({
      xAccountId: "acc_line_test_01",
      tweetId: "tw-101",
      targetLineUser: "LINE_USER_TARGET_9999",
      message: "🔥 バズ検知通知",
      lineAdapter,
      prisma: mockPrisma,
    });

    // 1. Must never be SENT while sending
    assert.equal(capturedStateDuringSend, "SENDING", "Status during push must be SENDING (never SENT before response)");

    // 2. Must be SENT only after response is confirmed
    assert.equal(outcome.status, "SENT");
    const finalLog = state.postLogs.find((l) => l.originalPostId === "tw-101");
    assert.ok(finalLog);
    assert.equal(finalLog.status, "SENT", "Status after response must be SENT");
    assert.ok(finalLog.newPostId, "RetryKey must be persisted in newPostId");
  });

  // ------------------------------------------------------------------
  // 2. 通信切断・タイムアウト時の UNKNOWN 状態管理
  // ------------------------------------------------------------------
  await t.test("2. 通信切断・タイムアウト時に安易にFAILEDやSENTにせず UNKNOWN として記録", async () => {
    const { state, mockPrisma } = createTestDb();
    const lineAdapter = new MockLinePushAdapter();
    lineAdapter.setSimulatedMode("UNKNOWN"); // Simulate socket hang up / ETIMEDOUT

    const outcome = await dispatchBuzzNotificationWithStatus({
      xAccountId: "acc_line_test_01",
      tweetId: "tw-timeout-202",
      targetLineUser: "LINE_USER_TARGET_9999",
      message: "🔥 バズ検知通知",
      lineAdapter,
      prisma: mockPrisma,
    });

    assert.equal(outcome.status, "UNKNOWN");
    const log = state.postLogs.find((l) => l.originalPostId === "tw-timeout-202");
    assert.ok(log);
    assert.equal(log.status, "UNKNOWN", "Disconnect must be recorded as UNKNOWN");
    assert.ok(log.newPostId, "Retry key must be preserved for subsequent idempotent resend");
  });

  // ------------------------------------------------------------------
  // 3. X-Line-Retry-Key 重複排除仕様を活用した安全な再送
  // ------------------------------------------------------------------
  await t.test("3. LINE公式 X-Line-Retry-Key 重複排除: UNKNOWN後の再送で同一キー送信 & 二重配信防止", async () => {
    const { state, mockPrisma } = createTestDb();
    const lineAdapter = new MockLinePushAdapter();

    // Step A: First attempt encounters network disconnect
    lineAdapter.setSimulatedMode("UNKNOWN");
    const outcome1 = await dispatchBuzzNotificationWithStatus({
      xAccountId: "acc_line_test_01",
      tweetId: "tw-retry-303",
      targetLineUser: "LINE_USER_TARGET_9999",
      message: "🔥 バズ検知通知",
      lineAdapter,
      prisma: mockPrisma,
    });
    assert.equal(outcome1.status, "UNKNOWN");
    const initialRetryKey = outcome1.retryKey;

    // Step B: Network recovers; re-attempt with recovered retryKey
    lineAdapter.setSimulatedMode("SUCCESS");
    const outcome2 = await dispatchBuzzNotificationWithStatus({
      xAccountId: "acc_line_test_01",
      tweetId: "tw-retry-303",
      targetLineUser: "LINE_USER_TARGET_9999",
      message: "🔥 バズ検知通知",
      lineAdapter,
      prisma: mockPrisma,
    });

    assert.equal(outcome2.status, "SENT");
    assert.equal(outcome2.retryKey, initialRetryKey, "Retry must reuse the EXACT same X-Line-Retry-Key UUID");

    // Total actual delivered messages on LINE side must be exactly 1
    assert.equal(lineAdapter.sentMessages.length, 1, "LINE must deliver exactly 1 message (no duplicate)");

    // Step C: Third attempt after confirmed SENT must be cleanly skipped
    const outcome3 = await dispatchBuzzNotificationWithStatus({
      xAccountId: "acc_line_test_01",
      tweetId: "tw-retry-303",
      targetLineUser: "LINE_USER_TARGET_9999",
      message: "🔥 バズ検知通知",
      lineAdapter,
      prisma: mockPrisma,
    });
    assert.equal(outcome3.status, "ALREADY_NOTIFIED");
    assert.equal(lineAdapter.sentMessages.length, 1, "Must remain exactly 1 message");
  });

  // ------------------------------------------------------------------
  // 4. 送信成功後のDB記録失敗耐性 (Self-Healing via Retry-Key)
  // ------------------------------------------------------------------
  await t.test("4. 送信成功後のDB記録失敗耐性: DB更新エラー時も同一RetryKeyによりLINE側で重複配信排除", async () => {
    const { state, mockPrisma } = createTestDb();
    const lineAdapter = new MockLinePushAdapter();

    // Pre-create a record stuck in SENDING with an existing retryKey (simulating crash / DB write error after send)
    const stuckRetryKey = "uuid-retry-key-already-sent-404";
    state.postLogs.push({
      id: "log-stuck-sending",
      xAccountId: "acc_line_test_01",
      postType: "BUZZ_NOTIFICATION",
      originalPostId: "tw-db-fail-404",
      newPostId: stuckRetryKey,
      status: "SENDING",
      createdAt: new Date(Date.now() - 3 * 60 * 1000), // 3 minutes ago (stale, recovery eligible)
    });

    // Mark retryKey as already seen by LINE (because LINE previously received it, but client DB crashed)
    lineAdapter.seenRetryKeys.add(stuckRetryKey);

    // Recovery run: dispatchBuzzNotificationWithStatus detects stale SENDING and retries with same key
    const outcome = await dispatchBuzzNotificationWithStatus({
      xAccountId: "acc_line_test_01",
      tweetId: "tw-db-fail-404",
      targetLineUser: "LINE_USER_TARGET_9999",
      message: "🔥 バズ検知通知",
      lineAdapter,
      prisma: mockPrisma,
    });

    assert.equal(outcome.status, "SENT");
    assert.equal(outcome.retryKey, stuckRetryKey);

    // LINE server deduplication prevented duplicate message delivery
    assert.equal(lineAdapter.sentMessages.length, 0, "No new message added because LINE server deduplicated via Retry-Key");

    // Local DB is recovered to SENT
    const recoveredLog = state.postLogs.find((l) => l.id === "log-stuck-sending");
    assert.equal(recoveredLog.status, "SENT");
  });

  // ------------------------------------------------------------------
  // 5. バズ測定Job種別整理 (BUZZ_MEASUREMENT vs BUZZ_AUTO_REPLY)
  // ------------------------------------------------------------------
  await t.test("5. バズ測定Job種別整理: isBuzzMeasurementJobが測定と自己返信を完全に分離", async () => {
    // 5.1 Buzz measurement job snapshot
    const measurementJob = {
      jobType: JobType.BUZZ_REPLY,
      payload: {
        jobSubtype: "BUZZ_MEASUREMENT",
        content: "[BuzzMeasure] tweet:123 timing:1m",
        extra: { isBuzzMeasurement: true },
      },
    };
    assert.equal(isBuzzMeasurementJob(measurementJob), true, "Measurement job must be identified as true");

    // 5.2 Legacy / Actual buzz reply job snapshot
    const autoReplyJob = {
      jobType: JobType.BUZZ_REPLY,
      payload: {
        jobSubtype: "BUZZ_AUTO_REPLY",
        content: "詳細はこちらの固定ツイートをチェック！ https://example.com",
        extra: { isBuzzMeasurement: false },
      },
    };
    assert.equal(isBuzzMeasurementJob(autoReplyJob), false, "Auto-reply job must not be identified as measurement");

    // 5.3 Normal post
    const normalJob = {
      jobType: JobType.NORMAL_POST,
      payload: { content: "通常投稿テキスト" },
    };
    assert.equal(isBuzzMeasurementJob(normalJob), false);
  });

  // ------------------------------------------------------------------
  // 6. Worker内でのX投稿誤発動完全防止ガード検証
  // ------------------------------------------------------------------
  await t.test("6. Worker安全性: BUZZ_MEASUREMENT JobはTwitter postTweetを100%呼び出さない", async () => {
    const { state, mockPrisma } = createTestDb();

    let postTweetCallCount = 0;
    const mockPoster: TwitterPosterAdapter = {
      postTweet: async () => {
        postTweetCallCount++;
        return { success: true, tweetId: "tw-unintended-post" };
      },
      checkRecentPost: async () => ({ found: false }),
    };

    const metricsFetcher = new MockTweetMetricsFetcher();
    const lineAdapter = new MockLinePushAdapter();

    // Enqueue a buzz measurement job
    const enqueueRes = await enqueueBuzzMeasurementJobs(
      {
        xAccountId: "acc_line_test_01",
        publishedTweetId: "tw-measure-target-505",
        publishedAt: new Date(Date.now() - 5 * 60 * 1000),
        timingsMinutes: [1],
        threshold: 1000,
      },
      mockPrisma
    );
    assert.equal(enqueueRes.enqueuedCount, 1);

    // Mock metrics below threshold (no buzz)
    metricsFetcher.setMockMetric("tw-measure-target-505", {
      tweetId: "tw-measure-target-505",
      impressions: 400,
      likes: 20,
      retweets: 5,
    });

    // Run Worker Cycle
    const workerRes = await runJobWorkerCycle(
      {
        workerId: "test_worker_measure",
        now: new Date(),
        posterAdapter: mockPoster,
        metricsFetcher,
        lineAdapter,
      },
      mockPrisma
    );

    assert.equal(workerRes.processedCount, 1);
    assert.equal(workerRes.successCount, 1);

    // Absolute Guarantee: postTweet MUST NOT have been called!
    assert.equal(postTweetCallCount, 0, "BUZZ_MEASUREMENT Job must NEVER call Twitter postTweet!");
  });

  // ------------------------------------------------------------------
  // 7. selfReplyMode: NOTIFY_ONLY 時に自己返信Jobが誤ってXに投稿されないことの検証
  // ------------------------------------------------------------------
  await t.test("7. Worker安全性: NOTIFY_ONLY設定下でBUZZ_REPLYはXに投稿されず安全にスキップされる", async () => {
    const { state, mockPrisma } = createTestDb();

    let postTweetCallCount = 0;
    const mockPoster: TwitterPosterAdapter = {
      postTweet: async () => {
        postTweetCallCount++;
        return { success: true, tweetId: "tw-unintended-reply" };
      },
      checkRecentPost: async () => ({ found: false }),
    };

    // Account is in NOTIFY_ONLY mode
    state.accounts[0].selfReplyMode = "NOTIFY_ONLY";

    // Create an old-style BUZZ_REPLY job with plain reply content (not measurement)
    state.postJobs.push({
      id: "job-buzz-reply-legacy",
      xAccountId: "acc_line_test_01",
      jobType: JobType.BUZZ_REPLY,
      status: JobStatus.PENDING,
      scheduledAt: new Date(Date.now() - 5 * 60 * 1000),
      idempotencyKey: "idem-legacy-reply-1",
      payload: {
        content: "フォローして最新情報をチェック！",
        xAccountId: "acc_line_test_01",
        jobType: JobType.BUZZ_REPLY,
        targetTweetId: "tw-parent-777",
      },
    });

    const workerRes = await runJobWorkerCycle(
      {
        workerId: "test_worker_reply_guard",
        now: new Date(),
        posterAdapter: mockPoster,
      },
      mockPrisma
    );

    assert.equal(postTweetCallCount, 0, "Must NEVER call postTweet when account selfReplyMode is NOTIFY_ONLY");
    assert.equal(workerRes.skippedCount, 1, "Job must be skipped safely");
    const job = state.postJobs.find((j) => j.id === "job-buzz-reply-legacy");
    assert.equal(job.status, JobStatus.COMPLETED);
    assert.equal(job.publishedTweetId, "NOTIFY_ONLY_MODE_SKIPPED");
  });
});
