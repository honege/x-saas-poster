import fs from "fs";
import path from "path";
import { Client } from "pg";
import assert from "node:assert/strict";

const PROD_BASE_URL = "https://x-driver.toolking.jp";

function getDirectUrl(): string {
  const envPath = path.resolve(".env.supabase.backup");
  const content = fs.readFileSync(envPath, "utf-8");
  const match = content.match(/DIRECT_URL="([^"]+)"/) || content.match(/DATABASE_URL="([^"]+)"/);
  return match![1];
}

async function verifyProduction() {
  console.log("================================================================================");
  console.log("[VERIFICATION] X-Driver Production Deployment Post-Deploy Verification");
  console.log(`[TARGET] Base URL: ${PROD_BASE_URL}`);
  console.log("================================================================================");

  // 1. HTTP GET checks on public pages
  const pages = [
    { path: "/", name: "Top Page" },
    { path: "/login", name: "Login Page" },
    { path: "/register", name: "Register Page" },
    { path: "/pricing", name: "Pricing Page" },
    { path: "/guide", name: "Guide Page" },
    { path: "/terms", name: "Terms Page" },
    { path: "/privacy", name: "Privacy Page" },
  ];

  for (const page of pages) {
    const res = await fetch(`${PROD_BASE_URL}${page.path}`, {
      headers: { "User-Agent": "X-Driver-Verification-Agent/1.0" },
    });
    console.log(`✔ ${page.name} (${page.path}): HTTP Status ${res.status} ${res.statusText}`);
    assert.equal(res.status, 200, `${page.name} must return 200`);
    const text = await res.text();
    assert.ok(text.length > 500, `${page.name} must have valid HTML content`);
  }

  // 2. NextAuth Providers & CSRF endpoints check
  const csrfRes = await fetch(`${PROD_BASE_URL}/api/auth/csrf`);
  const csrfJson = await csrfRes.json();
  console.log(`✔ NextAuth CSRF endpoint: HTTP ${csrfRes.status}, csrfToken present: ${!!csrfJson.csrfToken}`);
  assert.equal(csrfRes.status, 200);
  assert.ok(csrfJson.csrfToken);

  const providersRes = await fetch(`${PROD_BASE_URL}/api/auth/providers`);
  const providersJson = await providersRes.json();
  console.log(`✔ NextAuth Providers endpoint: HTTP ${providersRes.status}, providers: [${Object.keys(providersJson).join(", ")}]`);
  assert.equal(providersRes.status, 200);
  assert.ok(providersJson.credentials, "Credentials provider must be registered");

  // 3. Check Safety Kill Switch on deployed Worker Cron
  // First, verify unauthorized call is blocked with 401
  const unauthCronRes = await fetch(`${PROD_BASE_URL}/api/cron/worker`);
  console.log(`✔ Unauthenticated Cron access blocked: HTTP ${unauthCronRes.status}`);
  assert.equal(unauthCronRes.status, 401);

  // Read CRON_SECRET from backup env (to test authenticated fail-closed behavior)
  const envContent = fs.readFileSync(".env.supabase.backup", "utf-8");
  const cronSecretMatch = envContent.match(/CRON_SECRET="([^"]+)"/);
  if (cronSecretMatch) {
    const cronSecret = cronSecretMatch[1];
    const authCronRes = await fetch(`${PROD_BASE_URL}/api/cron/worker`, {
      headers: { Authorization: `Bearer ${cronSecret}` },
    });
    const authCronJson = await authCronRes.json();
    console.log(`✔ Authenticated Cron Worker Safety Switch Response: HTTP ${authCronRes.status}`);
    console.log(`   - Paused: ${authCronJson.data?.paused}`);
    console.log(`   - Message: ${authCronJson.message}`);
    assert.equal(authCronRes.status, 200);
    assert.equal(authCronJson.data?.paused, true, "Worker dispatch MUST be paused by safety switch in Production");
    assert.ok(authCronJson.message.includes("safely PAUSED"));
  }

  // 4. Verify Database Integrity on Supabase
  const client = new Client({
    connectionString: getDirectUrl(),
    ssl: { rejectUnauthorized: false },
  });
  await client.connect();
  await client.query("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY;");

  const users = await client.query(`SELECT id, email, "subscriptionTier" FROM "User";`);
  const xAccounts = await client.query(`SELECT id, handle, "isActive", "scheduleSlots" FROM "XAccount";`);
  const postLogs = await client.query(`SELECT id, "postType", status FROM "PostLog";`);
  const postJobs = await client.query(`SELECT COUNT(*) as count FROM "PostJob";`);

  console.log(`✔ Supabase Production DB Data Check:`);
  console.log(`   - Users count: ${users.rows.length} (${users.rows[0]?.email})`);
  console.log(`   - XAccounts count: ${xAccounts.rows.length} (${xAccounts.rows[0]?.handle}, Active=${xAccounts.rows[0]?.isActive})`);
  console.log(`   - PostLogs count: ${postLogs.rows.length}`);
  console.log(`   - PostJobs count: ${postJobs.rows[0]?.count} (Expected: 0)`);

  assert.equal(users.rows.length, 1);
  assert.equal(xAccounts.rows.length, 1);
  assert.equal(postLogs.rows.length, 2);
  assert.equal(Number(postJobs.rows[0].count), 0);

  // 5. Test compatibility query simulating Dashboard accounts fetch
  const dashAccounts = await client.query(`
    SELECT "id", "userId", "handle", "apiKey", "isActive", "scheduleSlots", "postIntervalMin"
    FROM "XAccount"
    WHERE "userId" = $1;
  `, [users.rows[0].id]);
  assert.equal(dashAccounts.rows.length, 1);
  console.log(`✔ Dashboard Account query simulation: Succeeded (${dashAccounts.rows[0].handle})`);

  await client.end();
  console.log("================================================================================");
  console.log("✔ PRODUCTION DEPLOYMENT & ENDPOINTS VERIFICATION COMPLETED WITH 100% SUCCESS");
  console.log("✔ ZERO EXTERNAL X API / LINE CALLS MADE");
  console.log("================================================================================");
}

verifyProduction().catch((err) => {
  console.error("✖ VERIFICATION FAILED:", err);
  process.exit(1);
});
