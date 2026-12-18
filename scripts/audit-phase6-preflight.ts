import { Client } from "pg";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { decryptSecret } from "../src/lib/crypto";

const BACKUP_DIR = path.resolve("C:/Users/Owner/OneDrive/kaihatu2026.3/supabase-backups");

function getDirectUrl(): string {
  const envPath = path.resolve(".env.supabase.backup");
  const content = fs.readFileSync(envPath, "utf-8");
  const match = content.match(/DIRECT_URL="([^"]+)"/) || content.match(/DATABASE_URL="([^"]+)"/);
  return match![1];
}

function getProductionKey(): string {
  const keyPath = path.join(BACKUP_DIR, "byok_production.key");
  return fs.readFileSync(keyPath, "utf-8").trim();
}

async function main() {
  console.log("=== PHASE 6-2 READ-ONLY PREFLIGHT AUDIT ===");
  const masterKey = getProductionKey();
  const client = new Client({ connectionString: getDirectUrl(), ssl: { rejectUnauthorized: false } });
  await client.connect();
  await client.query("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY;");

  // 1. Target Account
  console.log("\n--- 1. Target Account (@yamadam0001) Audit ---");
  const accountRes = await client.query(`
    SELECT id, "userId", handle, "isActive", "autoReplyEnabled", "normalPostEnabled",
           "apiKey", "apiSecret", "accessToken", "accessSecret", "createdAt", "updatedAt"
    FROM "XAccount"
    WHERE id = '5d53402c-8636-4515-987d-e93d19a38824';
  `);

  if (accountRes.rows.length === 0) {
    console.error("ERROR: @yamadam0001 (5d53402c-8636-4515-987d-e93d19a38824) not found in production!");
    process.exit(1);
  }

  const acc = accountRes.rows[0];
  console.log(`Account ID: ${acc.id}`);
  console.log(`Handle:     ${acc.handle}`);
  console.log(`Active:     ${acc.isActive}`);
  console.log(`NormalPost: ${acc.normalPostEnabled}`);
  console.log(`AutoReply:  ${acc.autoReplyEnabled}`);
  console.log(`Encrypted:  ${acc.apiKey?.startsWith("enc:v1:") && acc.accessToken?.startsWith("enc:v1:")}`);

  // Test decrypt
  try {
    const rawConsumerKey = decryptSecret(acc.apiKey, masterKey);
    const rawAccessToken = decryptSecret(acc.accessToken, masterKey);
    console.log(`Decryption: SUCCESS (consumerKey=${rawConsumerKey.slice(0, 4)}..., accessToken=${rawAccessToken.slice(0, 6)}...)`);
  } catch (e: any) {
    console.error(`Decryption FAILED: ${e.message}`);
    process.exit(1);
  }

  // 2. NormalPostStock table
  console.log("\n--- 2. NormalPostStock Table Audit ---");
  const stockRes = await client.query(`
    SELECT id, "xAccountId", content, "isPosted", "createdAt"
    FROM "NormalPostStock"
    WHERE "xAccountId" = '5d53402c-8636-4515-987d-e93d19a38824'
    ORDER BY "createdAt" DESC
    LIMIT 5;
  `);
  console.log(`Current stocks for @yamadam0001: ${stockRes.rows.length} rows`);
  for (const st of stockRes.rows) {
    console.log(`  - ID: ${st.id}, isPosted: ${st.isPosted}, content: "${st.content}"`);
  }

  // 3. PostJob Queue table
  console.log("\n--- 3. PostJob Queue Audit ---");
  const jobRes = await client.query(`
    SELECT id, "xAccountId", "jobType", status, "scheduledAt", "attemptCount", "maxAttempts", "sourceStockId"
    FROM "PostJob"
    WHERE "xAccountId" = '5d53402c-8636-4515-987d-e93d19a38824'
    ORDER BY "scheduledAt" DESC
    LIMIT 5;
  `);
  console.log(`Current PostJobs for @yamadam0001: ${jobRes.rows.length} rows`);
  for (const j of jobRes.rows) {
    console.log(`  - Job: ${j.id}, type: ${j.jobType}, status: ${j.status}, scheduledAt: ${j.scheduledAt.toISOString()}, attempts: ${j.attemptCount}/${j.maxAttempts}, stockId: ${j.sourceStockId}`);
  }

  // 4. PostLog table
  console.log("\n--- 4. PostLog Audit ---");
  const logRes = await client.query(`
    SELECT id, "xAccountId", "postType", status, "newPostId", "replyContent", "createdAt"
    FROM "PostLog"
    WHERE "xAccountId" = '5d53402c-8636-4515-987d-e93d19a38824'
    ORDER BY "createdAt" DESC
    LIMIT 5;
  `);
  console.log(`Latest PostLogs for @yamadam0001: ${logRes.rows.length} rows`);
  for (const l of logRes.rows) {
    console.log(`  - Log ID: ${l.id}, type: ${l.postType}, status: ${l.status}, tweetId: ${l.newPostId}, content: "${l.replyContent?.slice(0, 50)}"`);
  }

  await client.end();
  console.log("\n=== READ-ONLY AUDIT COMPLETE ===");
}

main().catch((err) => {
  console.error("Audit failed:", err);
  process.exit(1);
});
