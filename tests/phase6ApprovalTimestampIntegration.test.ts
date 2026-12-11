import test from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import {
  parseApprovalTimestamp,
  createScopedStockApprovalConfig,
  validateScopedStockApproval,
  ScopedStockApprovalError,
  MAX_APPROVAL_DURATION_MS,
  DEFAULT_PHASE6_APPROVED_ACCOUNT_ID,
  DEFAULT_PHASE6_EXPECTED_TEXT,
  DEFAULT_PHASE6_SLOT_SCOPE,
} from "../src/lib/scopedStockApproval";

test("=== PHASE 6-10: Approval Timestamp Format Integration & Safety Verification ===", async (t) => {
  const originalEnv = { ...process.env };

  t.afterEach(() => {
    process.env = { ...originalEnv };
  });

  await t.test("1. parseApprovalTimestamp: ISO 8601文字列の正常パース", () => {
    const isoString = "2026-10-23T00:40:00.000Z";
    const parsed = parseApprovalTimestamp(isoString);
    assert.equal(parsed, Date.parse(isoString));
    assert.ok(typeof parsed === "number");
  });

  await t.test("2. parseApprovalTimestamp: UNIXミリ秒数値文字列の正常パース (Phase 6-9で発生した形式の救済・解釈)", () => {
    const msEpoch = "1792715109000";
    const parsed = parseApprovalTimestamp(msEpoch);
    assert.equal(parsed, 1792715109000);
    assert.ok(typeof parsed === "number");
  });

  await t.test("3. parseApprovalTimestamp: 不正形式（文字列、空欄、NaN、null）の安全なnull返却", () => {
    assert.equal(parseApprovalTimestamp(""), null);
    assert.equal(parseApprovalTimestamp("   "), null);
    assert.equal(parseApprovalTimestamp(null), null);
    assert.equal(parseApprovalTimestamp(undefined), null);
    assert.equal(parseApprovalTimestamp("invalid-date-string"), null);
    assert.equal(parseApprovalTimestamp("NaN"), null);
    assert.equal(parseApprovalTimestamp("-1000"), null);
  });

  await t.test("4. createScopedStockApprovalConfig: ゲート有効化設定の生成仕様整合", () => {
    const testNow = new Date("2026-10-23T09:25:00.000Z");
    const config = createScopedStockApprovalConfig({
      now: testNow,
      durationMinutes: 15,
      accountId: DEFAULT_PHASE6_APPROVED_ACCOUNT_ID,
      stockId: "343b9b88-48ee-4413-ac56-d8ec9fa15d7a",
      jobId: "370035fc-693a-44a7-93be-fa72b9b9a9b7",
      text: DEFAULT_PHASE6_EXPECTED_TEXT,
      slotScope: DEFAULT_PHASE6_SLOT_SCOPE,
    });

    assert.equal(config.createdAtIso, "2026-10-23T09:25:00.000Z");
    assert.equal(config.expiresAtIso, "2026-10-23T09:40:00.000Z");
    assert.ok(config.token.startsWith("stock_"));
    assert.equal(config.durationMinutes, 15);
  });

  await t.test("5. 結合テスト: ゲート有効化設定（ISO 8601正規形式）をサーバー側バリデータに渡して承認成功", () => {
    const baseNow = new Date("2026-10-23T09:25:00.000Z");
    const config = createScopedStockApprovalConfig({
      now: baseNow,
      durationMinutes: 15,
    });

    // Populate process.env exactly as activate-phase6-gate.ts does
    process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "true";
    process.env.X_SCOPED_STOCK_APPROVAL_TOKEN = config.token;
    process.env.X_SCOPED_STOCK_APPROVED_CREATED_AT = config.createdAtIso;
    process.env.X_SCOPED_STOCK_APPROVED_EXPIRES_AT = config.expiresAtIso;
    process.env.X_SCOPED_STOCK_APPROVED_ACCOUNT_ID = config.accountId;
    process.env.X_SCOPED_STOCK_APPROVED_STOCK_ID = config.stockId;
    process.env.X_SCOPED_STOCK_APPROVED_JOB_ID = config.jobId;
    process.env.X_SCOPED_STOCK_APPROVED_TEXT_HASH = config.textHash;
    process.env.X_SCOPED_STOCK_SLOT_SCOPE = config.slotScope;

    // Validate 5 minutes later (during valid window)
    const executionTime = new Date(baseNow.getTime() + 5 * 60 * 1000);
    const validated = validateScopedStockApproval({
      xAccountId: config.accountId,
      stockId: config.stockId,
      jobId: config.jobId,
      content: config.text,
      approvalToken: config.token,
      now: executionTime,
    });

    assert.equal(validated.approvedSlotScope, config.slotScope);
    assert.ok(validated.tokenHash);
  });

  await t.test("6. 結合テスト: 旧形式（ミリ秒数値文字列）が渡された場合でも承認成功（不具合の解消検証）", () => {
    const baseNowMs = Date.now();
    const expiresAtMs = baseNowMs + 15 * 60 * 1000;
    const token = "stock_" + crypto.randomBytes(32).toString("hex");

    process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "true";
    process.env.X_SCOPED_STOCK_APPROVAL_TOKEN = token;
    process.env.X_SCOPED_STOCK_APPROVED_CREATED_AT = String(baseNowMs);
    process.env.X_SCOPED_STOCK_APPROVED_EXPIRES_AT = String(expiresAtMs);
    process.env.X_SCOPED_STOCK_APPROVED_ACCOUNT_ID = DEFAULT_PHASE6_APPROVED_ACCOUNT_ID;
    process.env.X_SCOPED_STOCK_APPROVED_STOCK_ID = "343b9b88-48ee-4413-ac56-d8ec9fa15d7a";
    process.env.X_SCOPED_STOCK_APPROVED_JOB_ID = "370035fc-693a-44a7-93be-fa72b9b9a9b7";
    process.env.X_SCOPED_STOCK_APPROVED_TEXT_HASH = crypto
      .createHash("sha256")
      .update(DEFAULT_PHASE6_EXPECTED_TEXT.trim(), "utf8")
      .digest("hex");
    process.env.X_SCOPED_STOCK_SLOT_SCOPE = DEFAULT_PHASE6_SLOT_SCOPE;

    const executionTime = new Date(baseNowMs + 5 * 60 * 1000);
    const validated = validateScopedStockApproval({
      xAccountId: DEFAULT_PHASE6_APPROVED_ACCOUNT_ID,
      stockId: "343b9b88-48ee-4413-ac56-d8ec9fa15d7a",
      jobId: "370035fc-693a-44a7-93be-fa72b9b9a9b7",
      content: DEFAULT_PHASE6_EXPECTED_TEXT,
      approvalToken: token,
      now: executionTime,
    });

    assert.equal(validated.approvedSlotScope, DEFAULT_PHASE6_SLOT_SCOPE);
  });

  await t.test("7. 安全ガード: 不正な有効期限形式（'not-a-date'）は INVALID_EXPIRES_AT_FORMAT で安全遮断", () => {
    const token = "stock_" + crypto.randomBytes(32).toString("hex");
    process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "true";
    process.env.X_SCOPED_STOCK_APPROVAL_TOKEN = token;
    process.env.X_SCOPED_STOCK_APPROVED_EXPIRES_AT = "not-a-valid-timestamp";

    assert.throws(
      () =>
        validateScopedStockApproval({
          xAccountId: DEFAULT_PHASE6_APPROVED_ACCOUNT_ID,
          stockId: "343b9b88-48ee-4413-ac56-d8ec9fa15d7a",
          jobId: "370035fc-693a-44a7-93be-fa72b9b9a9b7",
          content: DEFAULT_PHASE6_EXPECTED_TEXT,
          approvalToken: token,
          now: new Date(),
        }),
      (err: any) => {
        assert.ok(err instanceof ScopedStockApprovalError);
        assert.equal(err.code, "INVALID_EXPIRES_AT_FORMAT");
        return true;
      }
    );
  });

  await t.test("8. 安全ガード: 期限切れ（now > expiresAt）は APPROVAL_EXPIRED で安全遮断", () => {
    const baseNow = new Date("2026-10-23T09:00:00.000Z");
    const expiresAt = new Date("2026-10-23T09:15:00.000Z");
    const token = "stock_" + crypto.randomBytes(32).toString("hex");

    process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "true";
    process.env.X_SCOPED_STOCK_APPROVAL_TOKEN = token;
    process.env.X_SCOPED_STOCK_APPROVED_EXPIRES_AT = expiresAt.toISOString();

    const afterExpiration = new Date("2026-10-23T09:16:00.000Z");
    assert.throws(
      () =>
        validateScopedStockApproval({
          xAccountId: DEFAULT_PHASE6_APPROVED_ACCOUNT_ID,
          stockId: "343b9b88-48ee-4413-ac56-d8ec9fa15d7a",
          jobId: "370035fc-693a-44a7-93be-fa72b9b9a9b7",
          content: DEFAULT_PHASE6_EXPECTED_TEXT,
          approvalToken: token,
          now: afterExpiration,
        }),
      (err: any) => {
        assert.ok(err instanceof ScopedStockApprovalError);
        assert.equal(err.code, "APPROVAL_EXPIRED");
        return true;
      }
    );
  });

  await t.test("9. 安全ガード: 15分を超える有効期間は EXCEEDS_MAX_DURATION で安全拒否", () => {
    const createdAt = new Date("2026-10-23T09:00:00.000Z");
    const excessiveExpiresAt = new Date("2026-10-23T09:20:00.000Z"); // 20 minutes (exceeds 15)
    const token = "stock_" + crypto.randomBytes(32).toString("hex");

    process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "true";
    process.env.X_SCOPED_STOCK_APPROVAL_TOKEN = token;
    process.env.X_SCOPED_STOCK_APPROVED_CREATED_AT = createdAt.toISOString();
    process.env.X_SCOPED_STOCK_APPROVED_EXPIRES_AT = excessiveExpiresAt.toISOString();

    assert.throws(
      () =>
        validateScopedStockApproval({
          xAccountId: DEFAULT_PHASE6_APPROVED_ACCOUNT_ID,
          stockId: "343b9b88-48ee-4413-ac56-d8ec9fa15d7a",
          jobId: "370035fc-693a-44a7-93be-fa72b9b9a9b7",
          content: DEFAULT_PHASE6_EXPECTED_TEXT,
          approvalToken: token,
          now: new Date("2026-10-23T09:05:00.000Z"),
        }),
      (err: any) => {
        assert.ok(err instanceof ScopedStockApprovalError);
        assert.equal(err.code, "EXCEEDS_MAX_DURATION");
        return true;
      }
    );
  });
});
