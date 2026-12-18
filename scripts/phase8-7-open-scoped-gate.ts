import { execSync } from "child_process";
import * as fs from "fs";

const approval = JSON.parse(fs.readFileSync("scripts/phase8_7_approval.json", "utf-8"));

console.log("=== Opening Scoped Stock Dispatch Gate ===");

const envVars = [
  { key: "X_SCOPED_STOCK_DISPATCH_ENABLED", value: "true" },
  { key: "X_SCOPED_STOCK_APPROVAL_TOKEN", value: approval.approvalToken },
  { key: "X_SCOPED_STOCK_APPROVED_ACCOUNT_ID", value: approval.xAccountId },
  { key: "X_SCOPED_STOCK_APPROVED_STOCK_ID", value: approval.stockId },
  { key: "X_SCOPED_STOCK_APPROVED_JOB_ID", value: approval.jobId },
  { key: "X_SCOPED_STOCK_APPROVED_TEXT", value: approval.content },
  { key: "X_SCOPED_STOCK_APPROVED_TEXT_HASH", value: approval.textHash },
  { key: "X_SCOPED_STOCK_APPROVED_CREATED_AT", value: approval.createdAtIso },
  { key: "X_SCOPED_STOCK_APPROVED_EXPIRES_AT", value: approval.expiresAtIso },
];

for (const { key, value } of envVars) {
  try {
    // Remove if exists
    try {
      execSync(`npx.cmd vercel env rm ${key} production --yes`, { stdio: "ignore" });
    } catch (e) {}

    // Add variable
    execSync(`echo "${value}" | npx.cmd vercel env add ${key} production`, { stdio: "inherit" });
    console.log(`[Env Set] ${key}=${key.includes("TOKEN") ? "***" : value}`);
  } catch (err: any) {
    console.error(`Failed to set ${key}:`, err?.message);
    throw err;
  }
}

console.log("=== Scoped Gate Configured Successfully ===");
