import { PrismaClient, JobType, JobStatus } from '@prisma/client';
import fs from 'fs';
import path from 'path';
import { normalizeTwitterHandle, formatTwitterHandleWithAt } from '../src/lib/twitterHandle';

function getDirectUrl(): string {
  const envPath = path.resolve('.env.supabase.backup');
  const content = fs.readFileSync(envPath, 'utf-8');
  const match = content.match(/DIRECT_URL="([^"]+)"/) || content.match(/DATABASE_URL="([^"]+)"/);
  return match![1];
}

export const PHASE7_5_RETEST_PARAMS = {
  accountId: '5d53402c-8636-4515-987d-e93d19a38824',
  accountHandle: 'yamadam0001',
  targetAccountId: 'a7436d34-816c-47a8-a1a3-5250d548f1e7',
  targetHandle: 'rurutannnnnn107',
  commentText: 'X-Driver 自動引用テスト #001',
  order: 'NEWEST' as const,
  slotScope: 'phase7_quote_test_20261107_01',
  jstSchedule: '2026-11-07 10:00 JST',
  utcSchedule: new Date('2026-11-07T01:00:00.000Z'), // 10:00 JST
  gateOpenExpectedJst: '2026-11-07 09:55 JST',
};

async function main() {
  console.log('=== PHASE 7-5 RE-TEST JOB CREATION SCRIPT ===');
  console.log('Parameters:', PHASE7_5_RETEST_PARAMS);

  const prisma = new PrismaClient({ datasources: { db: { url: getDirectUrl() } } });

  // 1. Verify Account
  const account = await prisma.xAccount.findUnique({
    where: { id: PHASE7_5_RETEST_PARAMS.accountId },
  });
  if (!account || !account.isActive) {
    throw new Error(`Account @${PHASE7_5_RETEST_PARAMS.accountHandle} (${PHASE7_5_RETEST_PARAMS.accountId}) not found or inactive!`);
  }
  console.log(`✓ 1. Account verified: @${account.handle} (ID: ${account.id})`);

  // 2. Verify TargetAccount exists and belongs to this account
  const target = await prisma.targetAccount.findUnique({
    where: { id: PHASE7_5_RETEST_PARAMS.targetAccountId },
  });
  if (!target || target.xAccountId !== account.id) {
    throw new Error(`TargetAccount ${PHASE7_5_RETEST_PARAMS.targetAccountId} does not belong to @${account.handle}`);
  }
  console.log(`✓ 2. TargetAccount verified: ID=${target.id}, handle=${target.handle}, isActive=${target.isActive}`);

  // 3. Verify Historical FAILED Job is preserved intact
  const oldJob = await prisma.postJob.findUnique({
    where: { id: 'a45dd59e-930e-49ae-bb18-9fe5498c8eaf' },
  });
  if (oldJob) {
    console.log(`✓ 3. Historical FAILED Job preserved intact: ID=${oldJob.id}, status=${oldJob.status}, attemptCount=${oldJob.attemptCount}`);
  }

  // 4. Create New Re-Test PostJob (Single-shot, attemptCount=0, maxAttempts=1)
  const cleanTargetHandle = normalizeTwitterHandle(PHASE7_5_RETEST_PARAMS.targetHandle);
  if (!cleanTargetHandle) {
    throw new Error(`Invalid target handle: ${PHASE7_5_RETEST_PARAMS.targetHandle}`);
  }

  const idempotencyKey = `scoped_quote_single:${account.id}:${cleanTargetHandle}:${PHASE7_5_RETEST_PARAMS.slotScope}`;
  const existingJob = await prisma.postJob.findUnique({
    where: { idempotencyKey },
  });

  let jobId: string;
  if (existingJob) {
    jobId = existingJob.id;
    console.log(`ℹ 4. PostJob with idempotencyKey already exists: ID=${existingJob.id}, status=${existingJob.status}`);
  } else {
    const createdJob = await prisma.postJob.create({
      data: {
        xAccountId: account.id,
        jobType: JobType.QUOTE_POST,
        status: JobStatus.PENDING,
        scheduledAt: PHASE7_5_RETEST_PARAMS.utcSchedule,
        idempotencyKey,
        attemptCount: 0,
        maxAttempts: 1, // Single-shot, zero auto-retry
        payload: {
          content: PHASE7_5_RETEST_PARAMS.commentText,
          targetHandle: formatTwitterHandleWithAt(cleanTargetHandle)!,
          resolveAtRuntime: true,
          order: PHASE7_5_RETEST_PARAMS.order,
          extra: {
            scopedSingleTest: true,
            slotScope: PHASE7_5_RETEST_PARAMS.slotScope,
            order: PHASE7_5_RETEST_PARAMS.order,
            scheduledJst: PHASE7_5_RETEST_PARAMS.jstSchedule,
            gateOpenExpectedJst: PHASE7_5_RETEST_PARAMS.gateOpenExpectedJst,
            targetAccountId: target.id,
            enqueuedAt: new Date().toISOString(),
          },
        },
      },
    });
    jobId = createdJob.id;
    console.log(`✓ 4. New Re-Test PostJob created: ID=${createdJob.id}`);
    console.log(`   - ScheduledAt UTC: ${createdJob.scheduledAt.toISOString()}`);
    console.log(`   - ScheduledAt JST: ${PHASE7_5_RETEST_PARAMS.jstSchedule}`);
    console.log(`   - IdempotencyKey:  ${createdJob.idempotencyKey}`);
    console.log(`   - Status:          ${createdJob.status}`);
    console.log(`   - AttemptCount:    ${createdJob.attemptCount}/${createdJob.maxAttempts}`);
  }

  // 5. Verification
  const verifiedJob = await prisma.postJob.findUnique({
    where: { id: jobId },
  });

  console.log('\n=== DB VERIFICATION SUMMARY ===');
  console.log('New PostJob Record:', JSON.stringify(verifiedJob, null, 2));

  await prisma.$disconnect();
  console.log('\n✓ Phase 7-5 re-test job successfully registered and verified.');
}

main().catch((err) => {
  console.error('Phase 7-5 registration failed:', err);
  process.exit(1);
});
