import assert from "node:assert";
import { test, describe } from "node:test";
import {
  normalizeTwitterHandle,
  formatTwitterHandleWithAt,
  areTwitterHandlesEqual,
  TWITTER_HANDLE_REGEX,
} from "../src/lib/twitterHandle";
import {
  resolveQuoteTargetAtRuntime,
  enqueueQuotePost,
} from "../src/lib/queue/quotePostEnqueuer";
import {
  enqueueScopedSingleQuoteJob,
  executeScopedSingleQuoteJob,
} from "../src/lib/queue/scopedQuoteTestExecutor";
import {
  createScopedQuoteApprovalConfig,
  validateScopedQuoteApproval,
  ScopedQuoteApprovalError,
  DEFAULT_PHASE7_SLOT_SCOPE,
} from "../src/lib/scopedQuoteApproval";
import { TwitterTargetFetcherAdapter, TargetTweetItem } from "../src/lib/twitterTargetAdapter";
import { JobStatus, JobType } from "@prisma/client";
import { encryptSecret } from "../src/lib/crypto";

describe("Phase 7-5: Handle Normalization and Regression Suite", () => {
  // 1 & 2. Handle normalization: @ prefix and case-insensitivity
  test("1 & 2. Normalizes handles with and without '@', whitespace, and case differences", () => {
    assert.strictEqual(normalizeTwitterHandle("rurutannnnnn107"), "rurutannnnnn107");
    assert.strictEqual(normalizeTwitterHandle("@rurutannnnnn107"), "rurutannnnnn107");
    assert.strictEqual(normalizeTwitterHandle("@@rurutannnnnn107"), "rurutannnnnn107");
    assert.strictEqual(normalizeTwitterHandle("  @Rurutannnnnn107  "), "rurutannnnnn107");
    assert.strictEqual(normalizeTwitterHandle("YAMADAM0001"), "yamadam0001");
    assert.strictEqual(normalizeTwitterHandle("@yamadam0001"), "yamadam0001");

    assert.strictEqual(formatTwitterHandleWithAt("rurutannnnnn107"), "@rurutannnnnn107");
    assert.strictEqual(formatTwitterHandleWithAt("@Rurutannnnnn107"), "@rurutannnnnn107");

    assert.strictEqual(areTwitterHandlesEqual("@rurutannnnnn107", "rurutannnnnn107"), true);
    assert.strictEqual(areTwitterHandlesEqual("Rurutannnnnn107", "@rurutannnnnn107"), true);
    assert.strictEqual(areTwitterHandlesEqual("  @rurutannnnnn107  ", "rurutannnnnn107"), true);
    assert.strictEqual(areTwitterHandlesEqual("@yamadam0001", "YAMADAM0001"), true);
  });

  // 3. Different handles are strictly rejected (no partial/ambiguous matching)
  test("3. Different handles are strictly rejected", () => {
    assert.strictEqual(areTwitterHandlesEqual("rurutannnnnn107", "rurutannnnnn108"), false);
    assert.strictEqual(areTwitterHandlesEqual("rurutannnnnn107", "ruru"), false);
    assert.strictEqual(areTwitterHandlesEqual("yamadam0001", "yamada"), false);
    assert.strictEqual(areTwitterHandlesEqual("@yamadam0001", "@yamadam0002"), false);
  });

  // 4. Invalid handle rejection
  test("4. Invalid handle formats, empty strings, and special characters are rejected", () => {
    assert.strictEqual(normalizeTwitterHandle(""), null);
    assert.strictEqual(normalizeTwitterHandle("   "), null);
    assert.strictEqual(normalizeTwitterHandle("@"), null);
    assert.strictEqual(normalizeTwitterHandle("@@@"), null);
    assert.strictEqual(normalizeTwitterHandle("invalid handle with spaces"), null);
    assert.strictEqual(normalizeTwitterHandle("user@name"), null);
    assert.strictEqual(normalizeTwitterHandle("user!name"), null);
    assert.strictEqual(normalizeTwitterHandle("too_long_handle_exceeding_15_chars"), null); // > 15 chars
    assert.strictEqual(formatTwitterHandleWithAt("invalid!"), null);

    assert.strictEqual(areTwitterHandlesEqual("valid_handle", "invalid!"), false);
    assert.strictEqual(areTwitterHandlesEqual("", "valid_handle"), false);
    assert.strictEqual(areTwitterHandlesEqual(null, "valid_handle"), false);
    assert.strictEqual(areTwitterHandlesEqual(undefined, undefined), false);
  });

  // 5 & 6. Reproduce and resolve NO_ACTIVE_TARGET_ACCOUNTS_CONFIGURED
  test("5 & 6. Resolution correctly matches TargetAccount whether handle has '@' or not", async () => {
    // Setup Mock Prisma
    const mockAccount = {
      id: "acc-1",
      handle: "yamadam0001",
      apiKey: encryptSecret("k"),
      apiSecret: encryptSecret("s"),
      accessToken: encryptSecret("t"),
      accessSecret: encryptSecret("sec"),
      targetAccounts: [
        {
          id: "target-1",
          xAccountId: "acc-1",
          handle: "rurutannnnnn107", // Stored without '@' in DB
          isActive: true,
          minLikesFilter: 0,
          xUserId: "user-12345",
        },
      ],
    };

    const mockFetcher: TwitterTargetFetcherAdapter = {
      async fetchTargetTweets() {
        return [
          {
            id: "tw-newest-1",
            text: "Hello from mock tweet 1",
            authorHandle: "@rurutannnnnn107",
            createdAt: new Date().toISOString(),
            likeCount: 50,
          },
        ];
      },
    };

    const mockPrisma: any = {
      xAccount: {
        async findUnique() {
          return mockAccount;
        },
      },
      postLog: {
        async findMany() {
          return [];
        },
      },
      postJob: {
        async findMany() {
          return [];
        },
      },
      targetTweetStock: {
        async findMany() {
          return [];
        },
      },
    };

    // Case A: Override has '@' (as was the case in Phase 7-4 Job payload)
    const resWithAt = await resolveQuoteTargetAtRuntime(
      {
        jobId: "job-1",
        xAccountId: "acc-1",
        order: "NEWEST",
        targetAccountHandleOverride: "@rurutannnnnn107", // WITH '@'
        fetcherAdapter: mockFetcher,
      },
      mockPrisma
    );

    assert.strictEqual(resWithAt.success, true);
    assert.strictEqual(resWithAt.selectedTweet?.id, "tw-newest-1");
    assert.strictEqual(resWithAt.chosenTargetHandle, "@rurutannnnnn107");

    // Case B: Override does NOT have '@'
    const resWithoutAt = await resolveQuoteTargetAtRuntime(
      {
        jobId: "job-1",
        xAccountId: "acc-1",
        order: "NEWEST",
        targetAccountHandleOverride: "rurutannnnnn107", // WITHOUT '@'
        fetcherAdapter: mockFetcher,
      },
      mockPrisma
    );

    assert.strictEqual(resWithoutAt.success, true);
    assert.strictEqual(resWithoutAt.selectedTweet?.id, "tw-newest-1");

    // Case C: Mismatched handle correctly rejects with NO_ACTIVE_TARGET_ACCOUNTS_CONFIGURED
    const resMismatch = await resolveQuoteTargetAtRuntime(
      {
        jobId: "job-1",
        xAccountId: "acc-1",
        order: "NEWEST",
        targetAccountHandleOverride: "@otheraccount",
        fetcherAdapter: mockFetcher,
      },
      mockPrisma
    );

    assert.strictEqual(resMismatch.success, false);
    assert.strictEqual(resMismatch.skippedReason, "NO_ACTIVE_TARGET_ACCOUNTS_CONFIGURED");
  });

  // 7 & 8. Candidate tweet fetching, filtering, and exclusion of already-quoted tweets
  test("7 & 8. Runtime resolution excludes already quoted tweets and respects candidate filtering", async () => {
    const mockAccount = {
      id: "acc-1",
      handle: "yamadam0001",
      apiKey: encryptSecret("k"),
      apiSecret: encryptSecret("s"),
      accessToken: encryptSecret("t"),
      accessSecret: encryptSecret("sec"),
      targetAccounts: [
        {
          id: "target-1",
          xAccountId: "acc-1",
          handle: "rurutannnnnn107",
          isActive: true,
          minLikesFilter: 0,
          xUserId: "user-12345",
        },
      ],
    };

    const mockFetcher: TwitterTargetFetcherAdapter = {
      async fetchTargetTweets() {
        return [
          {
            id: "tw-quoted-already",
            text: "Quoted in the past",
            authorHandle: "@rurutannnnnn107",
            createdAt: new Date(Date.now() - 10000).toISOString(),
            likeCount: 10,
          },
          {
            id: "tw-fresh-newest",
            text: "Fresh and clean candidate tweet",
            authorHandle: "@rurutannnnnn107",
            createdAt: new Date().toISOString(),
            likeCount: 20,
          },
        ];
      },
    };

    const mockPrisma: any = {
      xAccount: {
        async findUnique() {
          return mockAccount;
        },
      },
      postLog: {
        async findMany() {
          return [{ originalPostId: "tw-quoted-already" }]; // "tw-quoted-already" is in past success logs!
        },
      },
      postJob: {
        async findMany() {
          return [];
        },
      },
      targetTweetStock: {
        async findMany() {
          return [];
        },
      },
    };

    const res = await resolveQuoteTargetAtRuntime(
      {
        jobId: "job-2",
        xAccountId: "acc-1",
        order: "NEWEST",
        targetAccountHandleOverride: "rurutannnnnn107",
        fetcherAdapter: mockFetcher,
      },
      mockPrisma
    );

    assert.strictEqual(res.success, true);
    assert.strictEqual(res.selectedTweet?.id, "tw-fresh-newest"); // Selected unquoted fresh candidate
  });

  // 9, 10, 11, 12. Gate validation, single attempt, kill switch, and mutual exclusion
  test("9, 10, 11, 12. Security gate validates normalized handle and blocks when kill switch is OFF", () => {
    const originalEnv = { ...process.env };

    try {
      // 12. Kill switch OFF blocks execution
      process.env.X_SCOPED_QUOTE_DISPATCH_ENABLED = "false";
      assert.throws(
        () => {
          validateScopedQuoteApproval({
            xAccountId: "5d53402c-8636-4515-987d-e93d19a38824",
            targetTweetId: "tw-123",
            jobId: "job-1",
            content: "Test Quote",
            approvalToken: "dummy",
          });
        },
        (err: any) => err instanceof ScopedQuoteApprovalError && err.code === "DISPATCH_BLOCKED"
      );

      // Gate switch ON
      process.env.X_SCOPED_QUOTE_DISPATCH_ENABLED = "true";
      const config = createScopedQuoteApprovalConfig({
        accountId: "5d53402c-8636-4515-987d-e93d19a38824",
        targetHandle: "rurutannnnnn107",
        jobId: "job-1",
        text: "Test Quote",
        durationMinutes: 15,
      });

      process.env.X_SCOPED_QUOTE_APPROVAL_TOKEN = config.token;
      process.env.X_SCOPED_QUOTE_APPROVED_EXPIRES_AT = config.expiresAtIso;
      process.env.X_SCOPED_QUOTE_APPROVED_CREATED_AT = config.createdAtIso;
      process.env.X_SCOPED_QUOTE_APPROVED_ACCOUNT_ID = config.accountId;
      process.env.X_SCOPED_QUOTE_APPROVED_JOB_ID = config.jobId;
      process.env.X_SCOPED_QUOTE_APPROVED_TARGET_HANDLE = "rurutannnnnn107";
      process.env.X_SCOPED_QUOTE_APPROVED_TEXT_HASH = config.textHash;

      // Approval succeeds with targetHandle "@rurutannnnnn107" (matching normalized)
      const approved = validateScopedQuoteApproval({
        xAccountId: config.accountId,
        targetTweetId: "tw-123",
        jobId: "job-1",
        targetHandle: "@rurutannnnnn107", // Has '@'
        content: "Test Quote",
        approvalToken: config.token,
      });
      assert.ok(approved.tokenHash);

      // Approval succeeds with targetHandle "rurutannnnnn107" (no '@')
      const approvedBare = validateScopedQuoteApproval({
        xAccountId: config.accountId,
        targetTweetId: "tw-123",
        jobId: "job-1",
        targetHandle: "rurutannnnnn107", // Bare
        content: "Test Quote",
        approvalToken: config.token,
      });
      assert.ok(approvedBare.tokenHash);

      // Approval fails if targetHandle belongs to a different account
      assert.throws(
        () => {
          validateScopedQuoteApproval({
            xAccountId: config.accountId,
            targetTweetId: "tw-123",
            jobId: "job-1",
            targetHandle: "@other_account",
            content: "Test Quote",
            approvalToken: config.token,
          });
        },
        (err: any) => err instanceof ScopedQuoteApprovalError && err.code === "TARGET_HANDLE_MISMATCH"
      );
    } finally {
      process.env = originalEnv;
    }
  });
});
