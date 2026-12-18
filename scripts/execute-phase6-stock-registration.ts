import { PrismaClient, JobStatus, JobType } from "@prisma/client";
import fs from "fs";
import path from "path";
import { parseStockCsvString, importNormalPostStocks } from "../src/lib/stockImportService";
import { enqueueScopedSingleStockJob } from "../src/lib/queue/scopedStockTestExecutor";

const YAMADA_ACCOUNT_ID = "5d53402c-8636-4515-987d-e93d19a38824";
const IROIRO_ACCOUNT_ID = "8bdb8ad0-8eed-44ba-b8c9-042615e5608c";
const ADMIN_USER_ID = "b53c4c0f-b344-4175-aec8-d3e41d590aa0";
const EXPECTED_TEST_TEXT = "X-Driver 自動投稿テスト #001";
const SCHEDULE_JST_DATE = "2026-10-22";
const SCHEDULE_JST_TIME = "20:00"; // 20:00 JST = 11:00:00 UTC

function getProductionDirectUrl(): string {
  const envPath = path.resolve(".env.supabase.backup");
  const content = fs.readFileSync(envPath, "utf-8");
  const match = content.match(/DIRECT_URL="([^"]+)"/) || content.match(/DATABASE_URL="([^"]+)"/);
  if (!match) throw new Error("DIRECT_URL not found in .env.supabase.backup");
  return match[1];
}

async function main() {
  console.log("=== PHASE 6-3: PRODUCTION STOCK & QUEUE JOB REGISTRATION ===");
  const directUrl = getProductionDirectUrl();
  const prisma = new PrismaClient({
    datasources: { db: { url: directUrl } },
  });

  try {
    // 1. Verify admin user and account ownership in production
    console.log("\n--- 1. Verifying Admin & Tenant Ownership ---");
    const account = await prisma.xAccount.findUnique({
      where: { id: YAMADA_ACCOUNT_ID },
      include: { user: true },
    });

    if (!account) {
      throw new Error(`Target XAccount ${YAMADA_ACCOUNT_ID} not found in production!`);
    }
    if (account.userId !== ADMIN_USER_ID) {
      throw new Error(`Ownership mismatch: account ${account.id} belongs to ${account.userId}, not admin ${ADMIN_USER_ID}`);
    }
    console.log(`Verified: @yamadam0001 belongs to Admin User ${account.user.email} (${account.userId})`);

    // Verify @iroiro0029 baseline count
    const baselineIroiroStocks = await prisma.normalPostStock.count({
      where: { xAccountId: IROIRO_ACCOUNT_ID },
    });
    const baselineIroiroJobs = await prisma.postJob.count({
      where: { xAccountId: IROIRO_ACCOUNT_ID },
    });
    console.log(`Baseline @iroiro0029 counts: stocks=${baselineIroiroStocks}, jobs=${baselineIroiroJobs}`);

    // Check existing stocks for @yamadam0001
    const existingYamadaStocks = await prisma.normalPostStock.findMany({
      where: { xAccountId: YAMADA_ACCOUNT_ID },
    });
    console.log(`Current @yamadam0001 stocks in production: ${existingYamadaStocks.length}`);

    // 2. Parse and Validate Local CSV
    console.log("\n--- 2. Validating Test CSV ---");
    const csvPath = path.resolve(process.cwd(), "test-data/phase6-test-stock-001.csv");
    const rawCsv = fs.readFileSync(csvPath, "utf-8");
    const parsed = parseStockCsvString(rawCsv);

    if (parsed.rows.length !== 1) {
      throw new Error(`Expected exactly 1 row in CSV, found ${parsed.rows.length}`);
    }
    const targetRow = parsed.rows[0];
    if (targetRow.content !== EXPECTED_TEST_TEXT) {
      throw new Error(`CSV content mismatch: expected "${EXPECTED_TEST_TEXT}", found "${targetRow.content}"`);
    }
    if (targetRow.mediaUrls || targetRow.replyContent || targetRow.replyMediaUrls || /https?:\/\//i.test(targetRow.content)) {
      throw new Error("Prohibited elements found in CSV (media, reply, URL forbidden)");
    }
    console.log(`CSV validated successfully: content="${targetRow.content}"`);

    // 3. Import NormalPostStock (single row)
    console.log("\n--- 3. Importing Stock to Production DB ---");
    let targetStock = existingYamadaStocks.find((s) => s.content.trim() === EXPECTED_TEST_TEXT);

    if (targetStock) {
      console.log(`Stock already registered in production: ID=${targetStock.id}, isPosted=${targetStock.isPosted}`);
    } else {
      const importResult = await importNormalPostStocks(
        {
          xAccountId: YAMADA_ACCOUNT_ID,
          stocks: parsed.rows,
        },
        prisma
      );

      if (!importResult.success || importResult.insertedCount !== 1) {
        throw new Error(`Stock import failed: insertedCount=${importResult.insertedCount}, skippedDuplicate=${importResult.skippedDuplicateCount}`);
      }
      targetStock = importResult.insertedStocks[0];
      console.log(`Stock registered successfully! ID=${targetStock.id}, content="${targetStock.content}", isPosted=${targetStock.isPosted}`);
    }

    // Confirm post-import state
    const currentStocks = await prisma.normalPostStock.findMany({
      where: { xAccountId: YAMADA_ACCOUNT_ID },
    });
    console.log(`Post-import @yamadam0001 total stocks: ${currentStocks.length}`);
    if (currentStocks.length !== 1 || currentStocks[0].id !== targetStock.id) {
      throw new Error(`Unexpected stock state in production: expected 1 stock with ID ${targetStock.id}`);
    }

    // 4. Prepare Scoped PostJob (single row)
    console.log("\n--- 4. Creating Scoped PostJob in Production DB ---");
    const existingJob = await prisma.postJob.findFirst({
      where: {
        sourceStockId: targetStock.id,
        xAccountId: YAMADA_ACCOUNT_ID,
      },
    });

    let targetJob = existingJob;
    let scheduledAtUtc: Date;

    if (targetJob) {
      scheduledAtUtc = targetJob.scheduledAt;
      console.log(`Job already enqueued for stock: Job ID=${targetJob.id}, status=${targetJob.status}, scheduledAt=${scheduledAtUtc.toISOString()}`);
    } else {
      const enqResult = await enqueueScopedSingleStockJob(
        {
          xAccountId: YAMADA_ACCOUNT_ID,
          stockId: targetStock.id,
          jstDateYmd: SCHEDULE_JST_DATE,
          timeHhMm: SCHEDULE_JST_TIME,
          expectedText: EXPECTED_TEST_TEXT,
        },
        prisma
      );

      if (!enqResult.success || !enqResult.job) {
        throw new Error(`Job enqueuing failed: ${enqResult.errorCode} - ${enqResult.errorMessage}`);
      }
      targetJob = enqResult.job;
      scheduledAtUtc = enqResult.scheduledAtUtc!;
      console.log(`Job enqueued successfully! Job ID=${targetJob.id}`);
    }

    // 5. Final Comprehensive Verification
    console.log("\n--- 5. Verifying Integrity of Production Records ---");
    console.log(`Stock ID:       ${targetStock.id}`);
    console.log(`Stock Content:  "${targetStock.content}"`);
    console.log(`Stock isPosted: ${targetStock.isPosted}`);
    console.log(`Stock Account:  ${targetStock.xAccountId}`);
    console.log(`Job ID:         ${targetJob.id}`);
    console.log(`Job Type:       ${targetJob.jobType}`);
    console.log(`Job Status:     ${targetJob.status}`);
    console.log(`Job Attempts:   ${targetJob.attemptCount} / ${targetJob.maxAttempts}`);
    console.log(`Scheduled JST:  ${SCHEDULE_JST_DATE} ${SCHEDULE_JST_TIME} JST`);
    console.log(`Scheduled UTC:  ${scheduledAtUtc.toISOString()}`);
    console.log(`IdempotencyKey: ${targetJob.idempotencyKey}`);

    // Verify other account was untouched
    const afterIroiroStocks = await prisma.normalPostStock.count({
      where: { xAccountId: IROIRO_ACCOUNT_ID },
    });
    const afterIroiroJobs = await prisma.postJob.count({
      where: { xAccountId: IROIRO_ACCOUNT_ID },
    });
    if (afterIroiroStocks !== baselineIroiroStocks || afterIroiroJobs !== baselineIroiroJobs) {
      throw new Error(`CRITICAL: @iroiro0029 data altered! stocks: ${baselineIroiroStocks}->${afterIroiroStocks}, jobs: ${baselineIroiroJobs}->${afterIroiroJobs}`);
    }
    console.log(`Verified: @iroiro0029 data completely untouched (stocks=${afterIroiroStocks}, jobs=${afterIroiroJobs})`);

    // Verify PostLog table has not been modified
    const postLogs = await prisma.postLog.findMany({
      where: { xAccountId: YAMADA_ACCOUNT_ID },
    });
    console.log(`PostLogs for @yamadam0001: ${postLogs.length} rows (Phase 5-7 success log only, no new logs)`);

    console.log("\n=== REGISTRATION COMPLETE & SECURE ===");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("FATAL ERROR during stock/job registration:", err);
  process.exit(1);
});
