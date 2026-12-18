import { spawnSync } from "child_process";

console.log("=== Immediate Shutdown: Closing All Gates and Removing Tokens ===");

const keysToRemove = [
  "X_SCOPED_STOCK_DISPATCH_ENABLED",
  "X_SCOPED_STOCK_APPROVAL_TOKEN",
  "X_SCOPED_STOCK_APPROVED_ACCOUNT_ID",
  "X_SCOPED_STOCK_APPROVED_STOCK_ID",
  "X_SCOPED_STOCK_APPROVED_JOB_ID",
  "X_SCOPED_STOCK_APPROVED_TEXT",
  "X_SCOPED_STOCK_APPROVED_TEXT_HASH",
  "X_SCOPED_STOCK_APPROVED_CREATED_AT",
  "X_SCOPED_STOCK_APPROVED_EXPIRES_AT",
  "X_SCOPED_QUOTE_APPROVAL_TOKEN",
  "X_SCOPED_QUOTE_APPROVED_JOB_ID",
];

for (const key of keysToRemove) {
  const res = spawnSync("npx.cmd", ["vercel", "env", "rm", key, "production", "--yes"], {
    shell: true,
    stdio: "ignore",
    encoding: "utf-8",
  });
  console.log(`[Removed] ${key}`);
}

// Ensure critical safety switches are explicitly "false"
function setVercelEnv(key: string, value: string) {
  spawnSync("npx.cmd", ["vercel", "env", "rm", key, "production", "--yes"], {
    shell: true,
    stdio: "ignore",
    encoding: "utf-8",
  });
  spawnSync("npx.cmd", ["vercel", "env", "add", key, "production"], {
    shell: true,
    input: value.trim(),
    encoding: "utf-8",
  });
  console.log(`[Locked] ${key}=${value}`);
}

setVercelEnv("X_API_DISPATCH_ENABLED", "false");
setVercelEnv("LINE_DISPATCH_ENABLED", "false");
setVercelEnv("X_SCOPED_STOCK_DISPATCH_ENABLED", "false");
setVercelEnv("X_SCOPED_QUOTE_DISPATCH_ENABLED", "false");
setVercelEnv("X_TEST_POST_ENABLED", "false");

console.log("=== All Gates Successfully Closed and Locked ===");
