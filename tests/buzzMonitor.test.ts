import assert from "node:assert";
import { test, describe } from "node:test";
import {
  runBuzzMonitor,
  MockTweetMetricsFetcher,
  MockLinePushAdapter,
} from "../src/lib/buzzMonitorService";

describe("X-Driver Phase 7: Buzz Monitoring & LINE Notification Tests", () => {
  const createMockDb = () => {
    const state = {
      xAccounts: [
        {
          id: "acc-1",
          userId: "user-1",
          handle: "@mycreator",
          apiKey: "k1",
          apiSecret: "s1",
          accessToken: "t1",
          accessSecret: "as1",
          autoReplyEnabled: true,
          replyThreshold: 1000,
          lineNotifyToken: "U1234567890abcdef",
        },
      ],
      postLogs: [
        {
          id: "log-1",
          xAccountId: "acc-1",
          postType: "NORMAL_POST",
          newPostId: "tw-viral-100",
          status: "SUCCESS",
          createdAt: new Date(),
        },
        {
          id: "log-2",
          xAccountId: "acc-1",
          postType: "NORMAL_POST",
          newPostId: "tw-quiet-200",
          status: "SUCCESS",
          createdAt: new Date(),
        },
      ] as any[],
    };

    const mockPrisma: any = {
      xAccount: {
        findUnique: async ({ where }: any) => state.xAccounts.find((a) => a.id === where.id) || null,
      },
      postLog: {
        findMany: async ({ where }: any) => {
          return state.postLogs.filter((l) => {
            if (where.xAccountId && l.xAccountId !== where.xAccountId) return false;
            if (where.status && l.status !== where.status) return false;
            if (where.newPostId?.not === null && !l.newPostId) return false;
            if (where.createdAt?.gte && l.createdAt < where.createdAt.gte) return false;
            return true;
          });
        },
        findFirst: async ({ where }: any) => {
          return (
            state.postLogs.find((l) => {
              if (where.xAccountId && l.xAccountId !== where.xAccountId) return false;
              if (where.postType && l.postType !== where.postType) return false;
              if (where.originalPostId && l.originalPostId !== where.originalPostId) return false;
              return true;
            }) || null
          );
        },
        create: async ({ data }: any) => {
          const log = { id: `log_${Date.now()}_${Math.random()}`, ...data, createdAt: new Date() };
          state.postLogs.push(log);
          return log;
        },
      },
    };

    return { state, mockPrisma };
  };

  test("Test 1: インプレッションが閾値(1000)以上の投稿を検知し、LINE通知が送信されPostLogに記録される", async () => {
    const { state, mockPrisma } = createMockDb();
    const mockFetcher = new MockTweetMetricsFetcher();
    const mockLine = new MockLinePushAdapter();

    mockFetcher.setMockMetric("tw-viral-100", {
      tweetId: "tw-viral-100",
      impressions: 2500,
      likes: 320,
      retweets: 95,
    });
    mockFetcher.setMockMetric("tw-quiet-200", {
      tweetId: "tw-quiet-200",
      impressions: 300,
      likes: 15,
      retweets: 2,
    });

    const result = await runBuzzMonitor(
      {
        xAccountId: "acc-1",
        metricsFetcher: mockFetcher,
        lineAdapter: mockLine,
      },
      mockPrisma
    );

    assert.strictEqual(result.checkedTweetsCount, 2);
    assert.strictEqual(result.buzzDetectedCount, 1);
    assert.strictEqual(result.notificationsSentCount, 1);

    // Verify LINE message details
    assert.strictEqual(mockLine.sentMessages.length, 1);
    assert.strictEqual(mockLine.sentMessages[0].targetLineUserId, "U1234567890abcdef");
    assert.ok(mockLine.sentMessages[0].message.includes("2500"));
    assert.ok(mockLine.sentMessages[0].message.includes("https://x.com/mycreator/status/tw-viral-100"));

    // Verify duplicate guard record in PostLog
    const notificationLog = state.postLogs.find((l) => l.postType === "BUZZ_NOTIFICATION");
    assert.ok(notificationLog);
    assert.strictEqual(notificationLog.originalPostId, "tw-viral-100");
  });

  test("Test 2: 二重通知防止 - 既に通知済みの投稿は次回実行時にスキップされる", async () => {
    const { state, mockPrisma } = createMockDb();
    const mockFetcher = new MockTweetMetricsFetcher();
    const mockLine = new MockLinePushAdapter();

    // Pre-insert notification log for tw-viral-100
    state.postLogs.push({
      id: "log-already-alerted",
      xAccountId: "acc-1",
      postType: "BUZZ_NOTIFICATION",
      originalPostId: "tw-viral-100",
      status: "SUCCESS",
    });

    mockFetcher.setMockMetric("tw-viral-100", {
      tweetId: "tw-viral-100",
      impressions: 5000,
      likes: 600,
      retweets: 150,
    });
    mockFetcher.setMockMetric("tw-quiet-200", {
      tweetId: "tw-quiet-200",
      impressions: 200,
      likes: 10,
      retweets: 1,
    });

    const result = await runBuzzMonitor(
      {
        xAccountId: "acc-1",
        metricsFetcher: mockFetcher,
        lineAdapter: mockLine,
      },
      mockPrisma
    );

    assert.strictEqual(result.buzzDetectedCount, 1);
    assert.strictEqual(result.notificationsSentCount, 0);
    assert.strictEqual(result.notificationsSkippedCount, 1);
    assert.strictEqual(mockLine.sentMessages.length, 0); // No message sent
  });
});
