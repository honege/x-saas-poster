import test from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import {
  createScopedStockApprovalConfig,
  computeStockTextHash,
  validateScopedStockApproval,
  ScopedStockApprovalError,
} from "../src/lib/scopedStockApproval";

test("Phase 8-7 Scoped Approval: validates exact account, stock, job, text and expiration", () => {
  const accountId = "8bdb8ad0-8eed-44ba-b8c9-042615e5608c";
  const stockId = "ea810f43-0903-4d30-b027-9fe5b1cbc412";
  const jobId = "job_test_phase8_7_001";
  const content = "レジで噛む😇たった一言なのに帰るまで反省してる😂💀";

  const now = new Date();
  const config = createScopedStockApprovalConfig({
    now,
    durationMinutes: 10,
    accountId,
    stockId,
    jobId,
    text: content,
  });

  // Setup environment variables
  process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "true";
  process.env.X_SCOPED_STOCK_APPROVAL_TOKEN = config.token;
  process.env.X_SCOPED_STOCK_APPROVED_ACCOUNT_ID = accountId;
  process.env.X_SCOPED_STOCK_APPROVED_STOCK_ID = stockId;
  process.env.X_SCOPED_STOCK_APPROVED_JOB_ID = jobId;
  process.env.X_SCOPED_STOCK_APPROVED_TEXT = content;
  process.env.X_SCOPED_STOCK_APPROVED_TEXT_HASH = config.textHash;
  process.env.X_SCOPED_STOCK_APPROVED_EXPIRES_AT = config.expiresAtIso;
  process.env.X_SCOPED_STOCK_APPROVED_CREATED_AT = config.createdAtIso;

  // 1. Valid case
  const validation = validateScopedStockApproval({
    xAccountId: accountId,
    stockId,
    jobId,
    content,
    approvalToken: config.token,
    now,
  });
  assert.ok(validation.tokenHash);

  // 2. Mismatch Account ID -> BLOCKED
  assert.throws(() => {
    validateScopedStockApproval({
      xAccountId: "different_account_id",
      stockId,
      jobId,
      content,
      approvalToken: config.token,
      now,
    });
  }, (err: any) => err.code === "ACCOUNT_ID_MISMATCH");

  // 3. Mismatch Stock ID -> BLOCKED
  assert.throws(() => {
    validateScopedStockApproval({
      xAccountId: accountId,
      stockId: "different_stock_id",
      jobId,
      content,
      approvalToken: config.token,
      now,
    });
  }, (err: any) => err.code === "STOCK_ID_MISMATCH");

  // 4. Mismatch Job ID -> BLOCKED
  assert.throws(() => {
    validateScopedStockApproval({
      xAccountId: accountId,
      stockId,
      jobId: "different_job_id",
      content,
      approvalToken: config.token,
      now,
    });
  }, (err: any) => err.code === "JOB_ID_MISMATCH");

  // 5. Mismatch Content (even slight change in emoji) -> BLOCKED
  assert.throws(() => {
    validateScopedStockApproval({
      xAccountId: accountId,
      stockId,
      jobId,
      content: "レジで噛む😌たった一言なのに帰るまで反省してる😂💀", // 😇 -> 😌 changed
      approvalToken: config.token,
      now,
    });
  }, (err: any) => err.code === "CONTENT_HASH_MISMATCH");

  // 6. Expired token -> BLOCKED
  const futureDate = new Date(now.getTime() + 15 * 60 * 1000 + 1000); // 15m 1s later
  assert.throws(() => {
    validateScopedStockApproval({
      xAccountId: accountId,
      stockId,
      jobId,
      content,
      approvalToken: config.token,
      now: futureDate,
    });
  }, (err: any) => err.code === "APPROVAL_EXPIRED");

  // 7. Kill switch OFF -> BLOCKED
  process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = "false";
  assert.throws(() => {
    validateScopedStockApproval({
      xAccountId: accountId,
      stockId,
      jobId,
      content,
      approvalToken: config.token,
      now,
    });
  }, (err: any) => err.code === "DISPATCH_BLOCKED");

  // Cleanup
  delete process.env.X_SCOPED_STOCK_DISPATCH_ENABLED;
  delete process.env.X_SCOPED_STOCK_APPROVAL_TOKEN;
  delete process.env.X_SCOPED_STOCK_APPROVED_ACCOUNT_ID;
  delete process.env.X_SCOPED_STOCK_APPROVED_STOCK_ID;
  delete process.env.X_SCOPED_STOCK_APPROVED_JOB_ID;
  delete process.env.X_SCOPED_STOCK_APPROVED_TEXT;
  delete process.env.X_SCOPED_STOCK_APPROVED_TEXT_HASH;
  delete process.env.X_SCOPED_STOCK_APPROVED_EXPIRES_AT;
  delete process.env.X_SCOPED_STOCK_APPROVED_CREATED_AT;
});
