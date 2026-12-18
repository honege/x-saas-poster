import { PrismaClient, JobStatus, JobType } from '@prisma/client';
import fs from 'fs';
import path from 'path';
import { normalizeTwitterHandle, formatTwitterHandleWithAt } from '../src/lib/twitterHandle';

function getDirectUrl(): string {
  const envPath = path.resolve('.env.supabase.backup');
  if (fs.existsSync(envPath)) {
    const content = fs.readFileSync(envPath, 'utf-8');
    const match = content.match(/DIRECT_URL="([^"]+)"/) || content.match(/DATABASE_URL="([^"]+)"/);
    if (match) return match[1];
  }
  return process.env.DIRECT_URL || process.env.DATABASE_URL || '';
}

export const PHASE7_7_RETEST_PARAMS = {
  accountId: '5d53402c-8636-4515-987d-e93d19a38824',
  accountHandle: 'yamadam0001',
  targetAccountId: 'a7436d34-816c-47a8-a1a3-5250d548f1e7',
  targetHandle: 'rurutannnnnn107',
  commentText: 'X-Driver 自動引用テスト #001',
  order: 'NEWEST' as const,
  slotScope: 'phase7_quote_test_20261107_02',
  jstSchedule: '2026-11-07 14:00 JST',
  utcSchedule: new Date('2026-11-07T05:00:00.000Z'), // 14:00 JST
};

async function main() {
  console.log('=== PHASE 7-7 RE-TEST JOB CREATION SCRIPT ===');
  console.log('Parameters:', PHASE7_7_RETEST_PARAMS);

  const prisma = new PrismaClient({ datasources: { db: { url: getDirectUrl() } } });

  try {
    // 1. Verify Account
    const account = await prisma.xAccount.findUnique({
      where: { id: PHASE7_7_RETEST_PARAMS.accountId },
    });
    if (!account || !account.isActive) {
      throw new Error(`Account @${PHASE7_7_RETEST_PARAMS.accountHandle} not found or inactive!`);
    }
    console.log(`✓ 1. Account verified: @${account.handle} (ID: ${account.id})`);

    // 2. Verify TargetAccount
    const target = await prisma.targetAccount.findUnique({
      where: { id: PHASE7_7_RETEST_PARAMS.targetAccountId },
    });
    if (!target || target.xAccountId !== account.id) {
      throw new Error(`TargetAccount ${PHASE7_7_RETEST_PARAMS.targetAccountId} does not belong to @${account.handle}`);
    }
    console.log(`✓ 2. TargetAccount verified: ID=${target.id}, handle=${target.handle}, isActive=${target.isActive}`);

    // 3. Verify Historical FAILED Jobs are preserved intact
    const p74Job = await prisma.postJob.findUnique({
      where: { id: 'a45dd59e-930e-49ae-bb18-9fe5498c8eaf' },
    });
    console.log(`✓ 3-a. Phase 7-4 Job: ${p74Job?.id} status=${p74Job?.status}, attempts=${p74Job?.attemptCount}, max=${p74Job?.maxAttempts}`);

    const p76Job = await prisma.postJob.findUnique({
      where: { id: '1d678949-71f6-4117-845e-a901a5e26ea4' },
    });
    console.log(`✓ 3-b. Phase 7-6 Job: ${p76Job?.id} status=${p76Job?.status}, attempts=${p76Job?.attemptCount}, max=${p76Job?.maxAttempts}`);

    // 4. Check if Job with new slot already exists
    const cleanTargetHandle = normalizeTwitterHandle(PHASE7_7_RETEST_PARAMS.targetHandle);
    const idempotencyKey = `scoped_quote_single:${account.id}:${cleanTargetHandle}:${PHASE7_7_RETEST_PARAMS.slotScope}`;

    const existing = await prisma.postJob.findUnique({
      where: { idempotencyKey },
    });
    if (existing) {
      console.log(`Job with idempotencyKey already exists: ID=${existing.id}, status=${existing.status}`);
      return;
    }

    // 5. Create New Re-Test PostJob
    const canonicalHandle = formatTwitterHandleWithAt(cleanTargetHandle);
    const payloadSnapshot = {
      content: PHASE7_7_RETEST_PARAMS.commentText,
      targetHandle: canonicalHandle,
      targetTweetId: undefined,
      xAccountId: account.id,
      targetAccountId: target.id,
      jobType: JobType.QUOTE_POST,
      resolveAtRuntime: true,
      order: PHASE7_7_RETEST_PARAMS.order,
      extra: {
        scopedSingleTest: true,
        slotScope: PHASE7_7_RETEST_PARAMS.slotScope,
        order: PHASE7_7_RETEST_PARAMS.order,
        jstDateYmd: '2026-11-07',
        timeHhMm: '14:00',
        enqueuedAt: new Date().toISOString(),
      },
    };

    const newJob = await prisma.postJob.create({
      data: {
        xAccountId: account.id,
        jobType: JobType.QUOTE_POST,
        status: JobStatus.PENDING,
        scheduledAt: PHASE7_7_RETEST_PARAMS.utcSchedule,
        idempotencyKey,
        payload: payloadSnapshot as any,
        attemptCount: 0,
        maxAttempts: 1, // Strictly 1 attempt maximum (zero auto-retry!)
      },
    });

    console.log('\n=============================================');
    console.log('✓ 4. NEW PHASE 7-7 RE-TEST JOB CREATED IN PRODUCTION DB:');
    console.log('  Job ID:          ', newJob.id);
    console.log('  Slot Scope:      ', PHASE7_7_RETEST_PARAMS.slotScope);
    console.log('  Status:          ', newJob.status);
    console.log('  Attempt Count:   ', newJob.attemptCount);
    console.log('  Max Attempts:    ', newJob.maxAttempts);
    console.log('  Scheduled At UTC:', newJob.scheduledAt.toISOString());
    console.log('  Scheduled At JST:', PHASE7_7_RETEST_PARAMS.jstSchedule);
    console.log('  Target Handle:   ', canonicalHandle);
    console.log('  TargetAccount ID:', target.id);
    console.log('  Comment Text:    ', PHASE7_7_RETEST_PARAMS.commentText);
    console.log('  Resolve Runtime: ', true);
    console.log('=============================================\n');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('Execution failed:', err);
  process.exit(1);
});
