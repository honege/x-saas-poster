import { Client } from "pg";
import fs from "fs";
import path from "path";
import { PrismaClient } from "@prisma/client";

function getDirectUrl(): string {
  const envPath = path.resolve(".env.supabase.backup");
  const content = fs.readFileSync(envPath, "utf-8");
  const match = content.match(/DIRECT_URL="([^"]+)"/) || content.match(/DATABASE_URL="([^"]+)"/);
  if (!match) throw new Error("DIRECT_URL / DATABASE_URL not found in .env.supabase.backup");
  return match[1];
}

const TARGET_ACCOUNT_ID = "5d53402c-8636-4515-987d-e93d19a38824";
const TARGET_STOCK_ID = "343b9b88-48ee-4413-ac56-d8ec9fa15d7a";
const TARGET_JOB_ID = "370035fc-693a-44a7-93be-fa72b9b9a9b7";
const EXPECTED_TEXT = "X-Driver 自動投稿テスト #001";

// 2026-10-26 13:30:00 JST = 2026-10-26 04:30:00.000Z UTC
const NEW_SCHEDULED_AT_UTC = "2026-10-26T04:30:00.000Z";

async function main() {
  const nowJst = new Date(Date.now() + 9 * 3600 * 1000).toISOString().replace("Z", "+09:00");
  console.log(`=== PHASE 6-11: RESCHEDULE TARGET JOB TO 13:30 JST (Current: ${nowJst}) ===`);

  const directUrl = getDirectUrl();
  const client = new Client({
    connectionString: directUrl,
    ssl: { rejectUnauthorized: false },
  });
  await client.connect();

  try {
    await client.query("BEGIN;");

    // 1. Verify Target Account
    const accRes = await client.query(
      `SELECT id, handle, "isActive", "normalPostEnabled", "autoReplyEnabled" FROM "XAccount" WHERE id = $1;`,
      [TARGET_ACCOUNT_ID]
    );
    if (accRes.rows.length === 0) {
      throw new Error(`Target account not found: ${TARGET_ACCOUNT_ID}`);
    }
    console.log("1. Account Verified:", accRes.rows[0]);

    // 2. Verify Stock
    const stockRes = await client.query(
      `SELECT id, "xAccountId", content, "isPosted" FROM "NormalPostStock" WHERE id = $1;`,
      [TARGET_STOCK_ID]
    );
    if (stockRes.rows.length === 0) {
      throw new Error(`Target stock not found: ${TARGET_STOCK_ID}`);
    }
    const stock = stockRes.rows[0];
    if (stock.xAccountId !== TARGET_ACCOUNT_ID) {
      throw new Error(`Stock account mismatch: ${stock.xAccountId} vs ${TARGET_ACCOUNT_ID}`);
    }
    if (stock.content.trim() !== EXPECTED_TEXT) {
      throw new Error(`Stock content mismatch: "${stock.content}" vs "${EXPECTED_TEXT}"`);
    }
    if (stock.isPosted !== false) {
      throw new Error(`Stock is already posted: isPosted=${stock.isPosted}`);
    }
    console.log("2. Stock Verified:", stock);

    // 3. Verify Job
    const jobRes = await client.query(
      `SELECT id, "xAccountId", "sourceStockId", "jobType", status, "scheduledAt"::text as prev_scheduled_at_text, "attemptCount", "maxAttempts"
       FROM "PostJob"
       WHERE id = $1
       FOR UPDATE;`,
      [TARGET_JOB_ID]
    );
    if (jobRes.rows.length === 0) {
      throw new Error(`Target job not found: ${TARGET_JOB_ID}`);
    }
    const job = jobRes.rows[0];
    if (job.xAccountId !== TARGET_ACCOUNT_ID) {
      throw new Error(`Job account mismatch: ${job.xAccountId} vs ${TARGET_ACCOUNT_ID}`);
    }
    if (job.sourceStockId !== TARGET_STOCK_ID) {
      throw new Error(`Job sourceStockId mismatch: ${job.sourceStockId} vs ${TARGET_STOCK_ID}`);
    }
    if (job.jobType !== "NORMAL_POST") {
      throw new Error(`Job jobType unexpected: ${job.jobType}`);
    }
    if (job.status !== "PENDING") {
      throw new Error(`Job status is not PENDING: ${job.status}`);
    }
    if (job.attemptCount !== 0) {
      throw new Error(`Job attemptCount is not 0: ${job.attemptCount}`);
    }
    console.log("3. Job Pre-State Verified:", job);

    // 4. Verify PostLog has no history for this job
    const logRes = await client.query(
      `SELECT count(*) as count FROM "PostLog" WHERE "replyContent" LIKE $1;`,
      [`%${TARGET_JOB_ID}%`]
    );
    if (parseInt(logRes.rows[0].count, 10) > 0) {
      throw new Error(`PostLog history exists for job ${TARGET_JOB_ID}`);
    }
    console.log("4. PostLog Verified: 0 execution records for target job.");

    // 5. Update scheduledAt to 2026-10-26T04:30:00.000Z (13:30:00 JST)
    const updateRes = await client.query(
      `UPDATE "PostJob"
       SET "scheduledAt" = $1,
           "updatedAt" = NOW()
       WHERE id = $2
         AND "xAccountId" = $3
         AND "sourceStockId" = $4
         AND status = 'PENDING'
         AND "attemptCount" = 0
       RETURNING id, "xAccountId", "sourceStockId", "jobType", status, "scheduledAt"::text as new_scheduled_at_text, "attemptCount", "updatedAt";`,
      [NEW_SCHEDULED_AT_UTC, TARGET_JOB_ID, TARGET_ACCOUNT_ID, TARGET_STOCK_ID]
    );

    if (updateRes.rowCount !== 1) {
      throw new Error(`Expected exactly 1 row updated, got ${updateRes.rowCount}`);
    }
    console.log("5. Job Rescheduled Successfully:", updateRes.rows[0]);

    await client.query("COMMIT;");
    console.log("\n=== TRANSACTION COMMITTED SUCCESSFULLY ===");
  } catch (err) {
    await client.query("ROLLBACK;");
    console.error("Reschedule failed, rolled back:", err);
    throw err;
  } finally {
    await client.end();
  }

  // 6. Prisma Verification
  const prisma = new PrismaClient({ datasources: { db: { url: directUrl } } });
  const prismaJob = await prisma.postJob.findUnique({ where: { id: TARGET_JOB_ID } });
  console.log("\n--- Prisma Verification ---");
  console.log("Prisma job scheduledAt ISO:", prismaJob?.scheduledAt.toISOString());
  console.log(
    "Prisma job scheduledAt JST:",
    new Date(prismaJob!.scheduledAt.getTime() + 9 * 3600 * 1000).toISOString().replace("Z", "+09:00")
  );
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
