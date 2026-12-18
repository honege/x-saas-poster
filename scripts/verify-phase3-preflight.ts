import { Client } from "pg";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import assert from "node:assert/strict";
import { decryptSecret } from "../src/lib/crypto";

const BACKUP_DIR = path.resolve("C:/Users/Owner/OneDrive/kaihatu2026.3/supabase-backups");
const PROD_BASE_URL = "https://x-driver.toolking.jp";

function getDirectUrl(): string {
  const envPath = path.resolve(".env.supabase.backup");
  const content = fs.readFileSync(envPath, "utf-8");
  const match = content.match(/DIRECT_URL="([^"]+)"/) || content.match(/DATABASE_URL="([^"]+)"/);
  return match![1];
}

function getDatabaseUrl(): string {
  const envPath = path.resolve(".env.supabase.backup");
  const content = fs.readFileSync(envPath, "utf-8");
  const match = content.match(/DATABASE_URL="([^"]+)"/);
  return match ? match[1] : getDirectUrl();
}

function getProductionKey(): string {
  const keyPath = path.join(BACKUP_DIR, "byok_production.key");
  return fs.readFileSync(keyPath, "utf-8").trim();
}

function sha256(val: string | null): string {
  if (val === null || val === undefined) return "null";
  return crypto.createHash("sha256").update(val).digest("hex");
}

async function verifyPhase3Preflight() {
  console.log("================================================================================");
  console.log("[PHASE 3 PART 1] Post-Encryption Production Readiness & Read-Only Audit");
  console.log("================================================================================");

  const masterKey = getProductionKey();
  assert.equal(masterKey.length, 64, "Key must be 64-hex chars");
  console.log("✔ BYOK_ENCRYPTION_KEY validated (32-byte AES-256 key).");

  // 1. Check Supabase DB Connections (Both Direct and Pooler)
  console.log("\n--- 1. Supabase Connection Tests ---");
  const directClient = new Client({ connectionString: getDirectUrl(), ssl: { rejectUnauthorized: false } });
  await directClient.connect();
  await directClient.query("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY;");
  console.log("✔ Direct Connection (port 5432) connected and set to READ ONLY.");

  const poolerClient = new Client({ connectionString: getDatabaseUrl(), ssl: { rejectUnauthorized: false } });
  await poolerClient.connect();
  await poolerClient.query("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY;");
  console.log("✔ Pooler Connection (port 6543) connected and set to READ ONLY.");

  // 2. Comprehensive API Key Decryption & Residue Audit
  console.log("\n--- 2. API Key Encryption & Decryption Audit ---");
  const accountRes = await directClient.query(`
    SELECT id, "userId", handle, "isActive", "scheduleSlots", "apiKey", "apiSecret", "accessToken", "accessSecret", "updatedAt"
    FROM "XAccount"
    WHERE handle = '@iroiro0029';
  `);
  assert.equal(accountRes.rows.length, 1, "Target account @iroiro0029 must exist");
  const acc = accountRes.rows[0];

  console.log(`✔ Target Account: ID=${acc.id}, Handle=${acc.handle}, Active=${acc.isActive}`);

  const keyAudit = [
    { name: "apiKey", enc: acc.apiKey, expectedHash: "3094d667471a509b", len: 25 },
    { name: "apiSecret", enc: acc.apiSecret, expectedHash: "53890e0dd59cf278", len: 50 },
    { name: "accessToken", enc: acc.accessToken, expectedHash: "f8566883ee40b4f4", len: 50 },
    { name: "accessSecret", enc: acc.accessSecret, expectedHash: "b6c14f4e7e68ff76", len: 45 },
  ];

  for (const item of keyAudit) {
    // A. Check that plaintext does NOT exist in DB
    assert.ok(item.enc, `${item.name} must exist`);
    assert.ok(item.enc.startsWith("enc:v1:"), `${item.name} MUST start with enc:v1: (Plaintext residue forbidden)`);
    assert.ok(!item.enc.includes(item.expectedHash), "Hash must not be in ciphertext");

    const parts = item.enc.slice("enc:v1:".length).split(":");
    assert.equal(parts.length, 3, `${item.name} must have 3 segments (iv:tag:cipher)`);

    // B. Decrypt using production key
    const decrypted = decryptSecret(item.enc, masterKey);
    const decryptedHash = sha256(decrypted);

    assert.equal(decrypted.length, item.len, `${item.name} decrypted length must match original length`);
    assert.ok(decryptedHash.startsWith(item.expectedHash), `${item.name} hash must match baseline`);

    console.log(`✔ ${item.name}: Form=enc:v1: (3 segments) -> Decrypted Length=${decrypted.length}, SHA256=${decryptedHash.slice(0, 16)}... (100% MATCH)`);
  }
  console.log("✔ Zero plaintext API keys remain in database. All 4 keys properly encrypted with AES-256-GCM.");

  // 3. User & Authentication State in Supabase
  console.log("\n--- 3. User & Session Verification in Supabase ---");
  const userRes = await directClient.query(`
    SELECT id, email, "emailVerified", "subscriptionTier", (password IS NOT NULL) as has_password, "createdAt"
    FROM "User";
  `);
  assert.equal(userRes.rows.length, 1);
  const user = userRes.rows[0];
  console.log(`✔ User: Email=${user.email}, ID=${user.id}, Tier=${user.subscriptionTier}, HasPassword=${user.has_password}`);

  const oauthAccounts = await directClient.query(`
    SELECT id, "userId", provider, "providerAccountId"
    FROM "Account"
    WHERE "userId" = $1;
  `, [user.id]);
  console.log(`✔ OAuth Accounts: ${oauthAccounts.rows.length} records`);

  const sessions = await directClient.query(`
    SELECT id, "userId", expires
    FROM "Session"
    WHERE "userId" = $1;
  `, [user.id]);
  console.log(`✔ Active DB Sessions: ${sessions.rows.length} records`);

  // 4. Verification of App Screens (DB Read Queries Simulation)
  console.log("\n--- 4. App Screens DB Read Query Simulation ---");

  // A. Dashboard / Accounts overview
  const dashQuery = await directClient.query(`
    SELECT id, handle, "isActive", "dailyPostCount", "dailyApiLimit", "updatedAt"
    FROM "XAccount"
    WHERE "userId" = $1;
  `, [user.id]);
  assert.equal(dashQuery.rows.length, 1);
  console.log(`✔ Dashboard Account List Query: OK (Returned ${dashQuery.rows[0].handle})`);

  // B. Account Settings / Schedule Slots
  const settingsQuery = await directClient.query(`
    SELECT id, handle, "scheduleSlots", "postIntervalMin", "postIntervalMax", "autoReplyEnabled", "replyThreshold"
    FROM "XAccount"
    WHERE id = $1;
  `, [acc.id]);
  assert.equal(settingsQuery.rows.length, 1);
  console.log(`✔ Account Settings Query: OK (ScheduleSlots: ${settingsQuery.rows[0].scheduleSlots === null ? "null (default fallback active)" : "set"})`);

  // C. NormalPostStock (CSV Stocks)
  const stockQuery = await directClient.query(`
    SELECT COUNT(*) as count FROM "NormalPostStock" WHERE "xAccountId" = $1;
  `, [acc.id]);
  console.log(`✔ NormalPostStock Query: OK (Stock count: ${stockQuery.rows[0].count})`);

  // D. TargetAccount (Quote Targets)
  const targetQuery = await directClient.query(`
    SELECT COUNT(*) as count FROM "TargetAccount" WHERE "xAccountId" = $1;
  `, [acc.id]);
  console.log(`✔ TargetAccount Query: OK (Target count: ${targetQuery.rows[0].count})`);

  // E. TargetTweetStock
  const tweetStockQuery = await directClient.query(`
    SELECT COUNT(*) as count FROM "TargetTweetStock" WHERE "xAccountId" = $1;
  `, [acc.id]);
  console.log(`✔ TargetTweetStock Query: OK (TweetStock count: ${tweetStockQuery.rows[0].count})`);

  // F. PostLog (Execution logs)
  const logQuery = await directClient.query(`
    SELECT id, "postType", status, "createdAt" 
    FROM "PostLog" 
    WHERE "xAccountId" = $1 
    ORDER BY "createdAt" DESC;
  `, [acc.id]);
  console.log(`✔ PostLog Query: OK (${logQuery.rows.length} logs found)`);

  // G. PostJob (Queue)
  const queueQuery = await directClient.query(`
    SELECT id, "jobType", status, "scheduledAt" 
    FROM "PostJob" 
    WHERE "xAccountId" = $1;
  `, [acc.id]);
  console.log(`✔ PostJob Query: OK (${queueQuery.rows.length} jobs in queue)`);

  // 5. HTTP Endpoints & Live Vercel Production Checks
  console.log("\n--- 5. Live Vercel Production Public Endpoints ---");
  const endpoints = [
    { path: "/", name: "Top Landing Page" },
    { path: "/login", name: "Login Screen" },
    { path: "/register", name: "Registration Screen" },
    { path: "/guide", name: "Guide Screen" },
    { path: "/terms", name: "Terms Screen" },
    { path: "/privacy", name: "Privacy Screen" },
    { path: "/api/auth/csrf", name: "NextAuth CSRF Token" },
    { path: "/api/auth/providers", name: "NextAuth Providers" },
  ];

  for (const ep of endpoints) {
    const res = await fetch(`${PROD_BASE_URL}${ep.path}`, {
      headers: { "User-Agent": "X-Driver-Preflight-Check/1.0" },
      redirect: "manual",
    });
    console.log(`✔ ${ep.name} (${ep.path}): HTTP ${res.status} ${res.statusText}`);
    assert.equal(res.status, 200, `${ep.name} must return 200`);
  }

  // 6. Test Unauthenticated Access to Protected Pages (Expect Redirect to /login)
  console.log("\n--- 6. Protected Page Authentication Guard Check ---");
  const protectedPages = [
    "/pricing",
    "/dashboard",
    `/dashboard/settings/${acc.id}`,
    `/dashboard/accounts/${acc.id}/queue`,
    `/dashboard/accounts/${acc.id}/stock`,
    `/dashboard/accounts/${acc.id}/logs`,
  ];

  for (const p of protectedPages) {
    const res = await fetch(`${PROD_BASE_URL}${p}`, {
      headers: { "User-Agent": "X-Driver-Preflight-Check/1.0" },
      redirect: "manual",
    });
    const location = res.headers.get("location");
    // NextAuth / Middleware redirects unauthenticated requests with 307 or 302 to /login
    const isRedirect = res.status === 307 || res.status === 302;
    console.log(`✔ Protected Page (${p}): HTTP ${res.status} -> Redirect to: ${location || "none"}`);
    assert.ok(isRedirect, `${p} must redirect unauthenticated requests`);
    assert.ok(location?.includes("/login"), `${p} must redirect to /login`);
  }

  // Clean up
  await directClient.end();
  await poolerClient.end();

  console.log("\n================================================================================");
  console.log("✔ PHASE 3 PART 1 READ-ONLY AUDIT PASSED 100%");
  console.log("✔ ZERO DATABASE WRITES / ZERO EXTERNAL X API CALLS");
  console.log("================================================================================");
}

verifyPhase3Preflight().catch((err) => {
  console.error("✖ PHASE 3 PART 1 AUDIT FAILED:", err);
  process.exit(1);
});
