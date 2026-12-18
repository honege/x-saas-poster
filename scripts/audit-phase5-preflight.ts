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

function sha256Prefix(val: string | null): string {
  if (val === null || val === undefined) return "null";
  return crypto.createHash("sha256").update(val).digest("hex").slice(0, 16);
}

async function main() {
  console.log("=== PHASE 5-1 READ-ONLY AUDIT ===");
  const masterKey = getProductionKey();
  const client = new Client({ connectionString: getDirectUrl(), ssl: { rejectUnauthorized: false } });
  await client.connect();
  await client.query("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY;");

  // 1. All XAccounts
  console.log("\n--- 1. XAccount Records ---");
  const accountsRes = await client.query(`
    SELECT id, "userId", handle, "isActive", "autoReplyEnabled", "normalPostEnabled",
           "apiKey", "apiSecret", "accessToken", "accessSecret", "createdAt", "updatedAt"
    FROM "XAccount"
    ORDER BY "createdAt" ASC;
  `);

  console.log(`Total XAccounts: ${accountsRes.rows.length}`);
  const decryptedAccounts: any[] = [];

  for (const acc of accountsRes.rows) {
    const isEnc = {
      apiKey: acc.apiKey?.startsWith("enc:v1:"),
      apiSecret: acc.apiSecret?.startsWith("enc:v1:"),
      accessToken: acc.accessToken?.startsWith("enc:v1:"),
      accessSecret: acc.accessSecret?.startsWith("enc:v1:")
    };

    let dec: any = {};
    try {
      dec.apiKey = acc.apiKey ? decryptSecret(acc.apiKey, masterKey) : null;
      dec.apiSecret = acc.apiSecret ? decryptSecret(acc.apiSecret, masterKey) : null;
      dec.accessToken = acc.accessToken ? decryptSecret(acc.accessToken, masterKey) : null;
      dec.accessSecret = acc.accessSecret ? decryptSecret(acc.accessSecret, masterKey) : null;
    } catch (e: any) {
      dec.error = e.message;
    }

    // Extract user ID from accessToken if OAuth 1.0a format (<user_id>-<token>)
    let tokenUserId = "N/A";
    if (dec.accessToken && dec.accessToken.includes("-")) {
      tokenUserId = dec.accessToken.split("-")[0];
    }

    console.log({
      id: acc.id,
      handle: acc.handle,
      isActive: acc.isActive,
      autoReplyEnabled: acc.autoReplyEnabled,
      normalPostEnabled: acc.normalPostEnabled,
      isEncrypted: isEnc,
      decryptedLengths: {
        apiKey: dec.apiKey?.length,
        apiSecret: dec.apiSecret?.length,
        accessToken: dec.accessToken?.length,
        accessSecret: dec.accessSecret?.length
      },
      apiKeyHash: sha256Prefix(dec.apiKey),
      apiSecretHash: sha256Prefix(dec.apiSecret),
      accessTokenHash: sha256Prefix(dec.accessToken),
      tokenUserIdPrefix: tokenUserId,
      createdAt: acc.createdAt
    });

    decryptedAccounts.push({
      handle: acc.handle,
      id: acc.id,
      apiKey: dec.apiKey,
      apiSecret: dec.apiSecret,
      accessToken: dec.accessToken
    });
  }

  // 2. Comparison between accounts (e.g. @iroiro0029 vs others)
  if (decryptedAccounts.length > 1) {
    console.log("\n--- 2. App Consumer Key Match Analysis ---");
    const acc1 = decryptedAccounts[0];
    const acc2 = decryptedAccounts[1];
    console.log(`Comparing ${acc1.handle} and ${acc2.handle}:`);
    console.log(`apiKey Match: ${acc1.apiKey === acc2.apiKey}`);
    console.log(`apiSecret Match: ${acc1.apiSecret === acc2.apiSecret}`);
  } else {
    console.log("\n--- 2. Single Account Detected (No other XAccounts in DB) ---");
  }

  // 3. PostJob Audit (Pending/Processing Jobs)
  console.log("\n--- 3. PostJob (Queue) Audit ---");
  const jobStatsRes = await client.query(`
    SELECT status, count(*) as count
    FROM "PostJob"
    GROUP BY status;
  `);
  console.log("PostJob Counts by Status:", jobStatsRes.rows);

  const pendingJobs = await client.query(`
    SELECT id, "xAccountId", "jobType", status, "scheduledAt", "idempotencyKey", "attemptCount"
    FROM "PostJob"
    WHERE status IN ('PENDING', 'PROCESSING')
    ORDER BY "scheduledAt" ASC
    LIMIT 10;
  `);
  console.log(`Pending / Processing Jobs Count: ${pendingJobs.rows.length}`);
  if (pendingJobs.rows.length > 0) {
    console.log(pendingJobs.rows);
  }

  // 4. PostLog Recent Activity
  console.log("\n--- 4. PostLog Audit ---");
  const postLogRes = await client.query(`
    SELECT id, "xAccountId", "postType", "newPostId", status, "replyPosted", "createdAt",
           LEFT("replyContent", 80) as reply_content_preview
    FROM "PostLog"
    ORDER BY "createdAt" DESC
    LIMIT 5;
  `);
  console.log("Recent PostLogs:", postLogRes.rows);

  // 5. TargetTweetStock & NormalPostStock
  console.log("\n--- 5. Stock Status ---");
  const stockRes = await client.query(`
    SELECT 
      (SELECT count(*) FROM "NormalPostStock" WHERE "isPosted" = false) as unposted_normal_stocks,
      (SELECT count(*) FROM "TargetTweetStock" WHERE "isQuoted" = false) as unquoted_target_stocks;
  `);
  console.log("Unposted Stocks:", stockRes.rows[0]);

  await client.end();
}

main().catch(err => {
  console.error("Audit error:", err);
  process.exit(1);
});
