import test from "node:test";
import assert from "node:assert/strict";
import {
  isXDispatchEnabled,
  isLineDispatchEnabled,
  DispatchBlockedError,
} from "../src/lib/safetySwitch";
import {
  postNormalTweet,
  postQuoteTweet,
  postSelfReply,
  postTestTweet,
  verifyXCredentials,
  fetchTargetTweets,
} from "../src/lib/twitter";
import { sendLineNotify } from "../src/lib/line";
import { runJobWorkerCycle } from "../src/lib/queue/workerService";
import { PrismaClient, JobStatus } from "@prisma/client";

test("X-Driver Safety Dispatch Switch Verification Suite", async (t) => {
  const originalXEnv = process.env.X_API_DISPATCH_ENABLED;
  const originalLineEnv = process.env.LINE_DISPATCH_ENABLED;

  t.afterEach(() => {
    if (originalXEnv !== undefined) {
      process.env.X_API_DISPATCH_ENABLED = originalXEnv;
    } else {
      delete process.env.X_API_DISPATCH_ENABLED;
    }

    if (originalLineEnv !== undefined) {
      process.env.LINE_DISPATCH_ENABLED = originalLineEnv;
    } else {
      delete process.env.LINE_DISPATCH_ENABLED;
    }
  });

  await t.test("1. Fail Closed Validation: False when unset, empty, or non-true", () => {
    delete process.env.X_API_DISPATCH_ENABLED;
    assert.equal(isXDispatchEnabled(), false, "Must default to false when undefined");

    process.env.X_API_DISPATCH_ENABLED = "";
    assert.equal(isXDispatchEnabled(), false, "Must be false when empty string");

    process.env.X_API_DISPATCH_ENABLED = "false";
    assert.equal(isXDispatchEnabled(), false, "Must be false when 'false'");

    process.env.X_API_DISPATCH_ENABLED = "0";
    assert.equal(isXDispatchEnabled(), false, "Must be false when '0'");

    process.env.X_API_DISPATCH_ENABLED = "null";
    assert.equal(isXDispatchEnabled(), false, "Must be false when 'null'");

    process.env.X_API_DISPATCH_ENABLED = "true";
    assert.equal(isXDispatchEnabled(), true, "Must be true only when explicitly 'true'");

    process.env.X_API_DISPATCH_ENABLED = "  TRUE  ";
    assert.equal(isXDispatchEnabled(), true, "Must be true when case-insensitive 'TRUE'");
  });

  await t.test("2. LINE Switch Fail Closed Validation", () => {
    delete process.env.LINE_DISPATCH_ENABLED;
    assert.equal(isLineDispatchEnabled(), false, "Must default to false when undefined");

    process.env.LINE_DISPATCH_ENABLED = "false";
    assert.equal(isLineDispatchEnabled(), false, "Must be false when 'false'");

    process.env.LINE_DISPATCH_ENABLED = "true";
    assert.equal(isLineDispatchEnabled(), true, "Must be true only when explicitly 'true'");
  });

  await t.test("3. Real posting gateways throw DispatchBlockedError when X switch is false", async () => {
    delete process.env.X_API_DISPATCH_ENABLED; // Unset = false

    await assert.rejects(
      async () => {
        await postNormalTweet("dummy_key", "dummy_sec", "dummy_token", "dummy_tsec", "Test text");
      },
      (err: any) => {
        assert.equal(err instanceof DispatchBlockedError, true);
        assert.equal(err.code, "DISPATCH_BLOCKED");
        return true;
      }
    );

    await assert.rejects(
      async () => {
        await postQuoteTweet("dummy_key", "dummy_sec", "dummy_token", "dummy_tsec", "123456", "Quote text");
      },
      (err: any) => {
        assert.equal(err instanceof DispatchBlockedError, true);
        assert.equal(err.code, "DISPATCH_BLOCKED");
        return true;
      }
    );

    await assert.rejects(
      async () => {
        await postSelfReply("dummy_key", "dummy_sec", "dummy_token", "dummy_tsec", "123456", "Reply text");
      },
      (err: any) => {
        assert.equal(err instanceof DispatchBlockedError, true);
        assert.equal(err.code, "DISPATCH_BLOCKED");
        return true;
      }
    );
  });

  await t.test("4. postTestTweet safely blocks without calling X API when switch is false", async () => {
    delete process.env.X_API_DISPATCH_ENABLED;

    const res = await postTestTweet({
      apiKey: "test_key",
      apiSecret: "test_sec",
      accessToken: "test_tok",
      accessSecret: "test_tsec",
      text: "Manual test tweet content",
    });

    assert.equal(res.success, false);
    assert.equal(res.errorCode, "DISPATCH_BLOCKED");
    assert.ok(res.errorMessage?.includes("安全キルスイッチ"));
  });

  await t.test("5. verifyXCredentials safely blocks without calling X API when switch is false", async () => {
    delete process.env.X_API_DISPATCH_ENABLED;

    const res = await verifyXCredentials({
      apiKey: "test_key",
      apiSecret: "test_sec",
      accessToken: "test_tok",
      accessSecret: "test_tsec",
      expectedHandle: "@test_user",
    });

    assert.equal(res.success, false);
    assert.equal(res.errorCode, "DISPATCH_BLOCKED");
    assert.ok(res.errorMessage?.includes("安全キルスイッチ"));
  });

  await t.test("6. fetchTargetTweets returns empty array without outbound request when switch is false", async () => {
    delete process.env.X_API_DISPATCH_ENABLED;

    const tweets = await fetchTargetTweets("elonmusk", 100);
    assert.deepEqual(tweets, []);
  });

  await t.test("7. sendLineNotify blocks real push without network request when LINE switch is false", async () => {
    delete process.env.LINE_DISPATCH_ENABLED;

    const res = await sendLineNotify("U1234567890", "Test buzz notification");
    assert.equal(res.success, false);
    assert.equal(res.status, "FAILED");
    assert.equal(res.statusCode, 403);
    assert.ok(res.error?.includes("LINE_DISPATCH_DISABLED"));
  });

  await t.test("8. runJobWorkerCycle without adapter halts before claiming or mutating any jobs", async () => {
    delete process.env.X_API_DISPATCH_ENABLED;

    const mockJobs = [
      { id: "j1", status: JobStatus.PENDING, scheduledAt: new Date(Date.now() - 5000) },
    ];

    let claimCalled = false;
    const mockPrisma: any = {
      postJob: {
        findMany: async () => {
          claimCalled = true;
          return mockJobs;
        },
      },
    };

    const res = await runJobWorkerCycle({}, mockPrisma);
    assert.equal(res.processedCount, 0);
    assert.equal(res.successCount, 0);
    assert.equal(claimCalled, false, "Must not claim any jobs when dispatch is disabled and no adapter provided");
  });

  await t.test("9. OfficialXApiTargetFetcher safely blocks outbound calls when switch is false", async () => {
    delete process.env.X_API_DISPATCH_ENABLED;
    delete process.env.X_TEST_READ_ENABLED;
    const { OfficialXApiTargetFetcher } = await import("../src/lib/twitterTargetAdapter");
    const { ScopedQuoteApprovalError } = await import("../src/lib/scopedQuoteApproval");
    const fetcher = new OfficialXApiTargetFetcher();
    await assert.rejects(
      async () => {
        await fetcher.fetchTargetTweets({
          handle: "elonmusk",
          apiKey: "fake_key",
          apiSecret: "fake_secret",
          accessToken: "fake_token",
          accessSecret: "fake_secret",
        });
      },
      (err: any) => {
        assert.ok(err instanceof ScopedQuoteApprovalError);
        assert.strictEqual(err.code, "DISPATCH_BLOCKED");
        return true;
      }
    );
  });
});
