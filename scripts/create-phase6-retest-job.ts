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

const NEW_JOB_ID = '7145da04-1b86-40c0-ad37-2c4ffc8640ab';
const NEW_SLOT_SCOPE = 'phase6_single_stock_test_20261026_retest';
const NEW_IDEMPOTENCY_KEY = `scoped_stock_single:${TARGET_ACCOUNT_ID}:${TARGET_STOCK_ID}:retest_20261026`;
// 2026年10月26日 19:00:00 JST = 2026-10-26T10:00:00.000Z UTC
const NEW_SCHEDULED_AT = new Date('2026-10-26T10:00:00.000Z');

async function main() {
  console.log('=== CREATING PHASE 6-14 RETEST JOB ===');
  const directUrl = getDirectUrl();
  const prisma = new PrismaClient({ datasources: { db: { url: directUrl } } });

  // 1. Double check stock is not posted
  const stock = await prisma.normalPostStock.findUnique({ where: { id: TARGET_STOCK_ID } });
  if (!stock || stock.isPosted) {
    throw new Error('Stock is missing or already posted');
  }

  // 2. Create the pristine new job
  const createdJob = await prisma.postJob.create({
    data: {
      id: NEW_JOB_ID,
      xAccountId: TARGET_ACCOUNT_ID,
      sourceStockId: TARGET_STOCK_ID,
      jobType: JobType.NORMAL_POST,
      status: JobStatus.PENDING,
      scheduledAt: NEW_SCHEDULED_AT,
      attemptCount: 0,
      maxAttempts: 1,
      idempotencyKey: NEW_IDEMPOTENCY_KEY,
      payload: {
        content: EXPECTED_TEXT,
        jobType: 'NORMAL_POST',
        xAccountId: TARGET_ACCOUNT_ID,
        sourceStockId: TARGET_STOCK_ID,
        extra: {
          jstDateYmd: '2026-10-26',
          timeHhMm: '19:00',
          scopedSingleTest: true,
          slotScope: NEW_SLOT_SCOPE,
          enqueuedAt: new Date().toISOString(),
        },
      },
    },
  });

  console.log('Successfully created new retest job:');
  console.log({
    id: createdJob.id,
    jobType: createdJob.jobType,
    status: createdJob.status,
    scheduledAtUtc: createdJob.scheduledAt.toISOString(),
    scheduledAtJst: new Date(createdJob.scheduledAt.getTime() + 9 * 3600 * 1000).toISOString().replace('Z', '+09:00'),
    attempts: `${createdJob.attemptCount}/${createdJob.maxAttempts}`,
    idempotencyKey: createdJob.idempotencyKey,
    sourceStockId: createdJob.sourceStockId,
  });

  await prisma.$disconnect();
}

main().catch(console.error);
