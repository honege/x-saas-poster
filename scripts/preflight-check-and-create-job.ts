import { PrismaClient, JobStatus, JobType } from '@prisma/client';
import fs from 'fs';
import path from 'path';

function getDirectUrl(): string {
  const envPath = path.resolve('.env.supabase.backup');
  const content = fs.readFileSync(envPath, 'utf-8');
  const match = content.match(/DIRECT_URL="([^"]+)"/) || content.match(/DATABASE_URL="([^"]+)"/);
  return match![1];
}

const TARGET_ACCOUNT_ID = '5d53402c-8636-4515-987d-e93d19a38824';
const TARGET_STOCK_ID = '343b9b88-48ee-4413-ac56-d8ec9fa15d7a';
const EXPECTED_TEXT = 'X-Driver 自動投稿テスト #001';

const OLD_FAILED_JOB_ID = '370035fc-693a-44a7-93be-fa72b9b9a9b7';
const OLD_FAILED_LOG_ID = 'e096ae1a-e8b8-466f-8ec1-c108684a2cf0';
const OLD_SLOT_SCOPE = 'phase6_single_stock_test_20261022';

const NEW_JOB_ID = '7145da04-1b86-40c0-ad37-2c4ffc8640ab';
const NEW_SLOT_SCOPE = 'phase6_single_stock_test_20261026_retest';
const NEW_IDEMPOTENCY_KEY = `scoped_stock_single:${TARGET_ACCOUNT_ID}:${TARGET_STOCK_ID}:retest_20261026`;
const NEW_SCHEDULED_AT_UTC = '2026-10-26T10:00:00.000Z'; // 19:00:00 JST

async function main() {
  const directUrl = getDirectUrl();
  const prisma = new PrismaClient({ datasources: { db: { url: directUrl } } });

  console.log('=== PHASE 6-14 READ-ONLY PRE-CREATION AUDIT ===');

  // 1. Target Account
  const account = await prisma.xAccount.findUnique({ where: { id: TARGET_ACCOUNT_ID } });
  if (!account) throw new Error(`Target account not found: ${TARGET_ACCOUNT_ID}`);
  console.log('1. Account Verified:', { id: account.id, handle: account.handle, isActive: account.isActive });

  // 2. Target Stock
  const stock = await prisma.normalPostStock.findUnique({ where: { id: TARGET_STOCK_ID } });
  if (!stock) throw new Error(`Target stock not found: ${TARGET_STOCK_ID}`);
  if (stock.xAccountId !== TARGET_ACCOUNT_ID) throw new Error(`Stock account mismatch`);
  if (stock.content.trim() !== EXPECTED_TEXT) throw new Error(`Stock text mismatch`);
  if (stock.isPosted !== false) throw new Error(`Stock already posted`);
  console.log('2. Stock Verified:', { id: stock.id, isPosted: stock.isPosted, content: stock.content });

  // 3. Old FAILED Job & Log Preservation
  const oldJob = await prisma.postJob.findUnique({ where: { id: OLD_FAILED_JOB_ID } });
  if (!oldJob || oldJob.status !== JobStatus.FAILED) throw new Error(`Old job not found or status not FAILED`);
  const oldLog = await prisma.postLog.findUnique({ where: { id: OLD_FAILED_LOG_ID } });
  if (!oldLog || oldLog.status !== 'FAILED') throw new Error(`Old log not found or status not FAILED`);
  console.log('3. Old History Intact:', {
    jobId: oldJob.id,
    jobStatus: oldJob.status,
    attempts: `${oldJob.attemptCount}/${oldJob.maxAttempts}`,
    logId: oldLog.id,
    logStatus: oldLog.status,
  });

  // 4. Check all existing jobs for this stock
  const allStockJobs = await prisma.postJob.findMany({
    where: { sourceStockId: TARGET_STOCK_ID },
  });
  console.log(`4. Existing Jobs for Stock (${allStockJobs.length}):`);
  for (const j of allStockJobs) {
    console.log(`  - Job: ${j.id}, type: ${j.jobType}, status: ${j.status}, scheduledAt: ${j.scheduledAt.toISOString()}, idempotencyKey: ${j.idempotencyKey}`);
  }

  // 5. Check if NEW_JOB_ID or NEW_IDEMPOTENCY_KEY already exists
  const existingNewJob = await prisma.postJob.findUnique({ where: { id: NEW_JOB_ID } });
  if (existingNewJob) throw new Error(`New job ID already exists: ${NEW_JOB_ID}`);
  const existingNewKey = await prisma.postJob.findUnique({ where: { idempotencyKey: NEW_IDEMPOTENCY_KEY } });
  if (existingNewKey) throw new Error(`New idempotencyKey already exists: ${NEW_IDEMPOTENCY_KEY}`);
  console.log('5. New Job ID and Key are pristine and unique.');

  await prisma.$disconnect();
}

main().catch(console.error);
