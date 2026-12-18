import { spawnSync } from "child_process";
import * as fs from "fs";

function setVercelEnv(key: string, value: string) {
  // First remove
  spawnSync("npx.cmd", ["vercel", "env", "rm", key, "production", "--yes"], {
    shell: true,
    stdio: "ignore",
    encoding: "utf-8",
  });

  // Then add via stdin
  const res = spawnSync("npx.cmd", ["vercel", "env", "add", key, "production"], {
    shell: true,
    input: value.trim(),
    encoding: "utf-8",
  });

  console.log(`[setVercelEnv] ${key}=${key.includes("TOKEN") ? "***" : value.trim()}: status=${res.status}`);
  if (res.status !== 0) {
    console.error(`stderr:`, res.stderr);
  }
}

const approval = JSON.parse(fs.readFileSync("scripts/phase8_7_approval.json", "utf-8"));

console.log("=== Setting Precise Vercel Production Environment Variables ===");

setVercelEnv("X_SCOPED_STOCK_DISPATCH_ENABLED", "true");
setVercelEnv("X_SCOPED_STOCK_APPROVAL_TOKEN", approval.approvalToken);
setVercelEnv("X_SCOPED_STOCK_APPROVED_ACCOUNT_ID", approval.xAccountId);
setVercelEnv("X_SCOPED_STOCK_APPROVED_STOCK_ID", approval.stockId);
setVercelEnv("X_SCOPED_STOCK_APPROVED_JOB_ID", approval.jobId);
setVercelEnv("X_SCOPED_STOCK_APPROVED_TEXT", approval.content);
setVercelEnv("X_SCOPED_STOCK_APPROVED_TEXT_HASH", approval.textHash);
setVercelEnv("X_SCOPED_STOCK_APPROVED_CREATED_AT", approval.createdAtIso);
setVercelEnv("X_SCOPED_STOCK_APPROVED_EXPIRES_AT", approval.expiresAtIso);

console.log("=== All Vars Configured. Pulling to Verify... ===");

const pullRes = spawnSync("npx.cmd", ["vercel", "env", "pull", ".env.test_pull", "--yes", "--environment=production"], {
  shell: true,
  encoding: "utf-8",
});

if (fs.existsSync(".env.test_pull")) {
  const pulled = fs.readFileSync(".env.test_pull", "utf-8");
  fs.unlinkSync(".env.test_pull");

  for (const line of pulled.split("\n")) {
    if (line.includes("X_SCOPED_STOCK")) {
      console.log("PULLED:", line.trim());
    }
  }
} else {
  console.error("Pull failed:", pullRes.stderr);
}
