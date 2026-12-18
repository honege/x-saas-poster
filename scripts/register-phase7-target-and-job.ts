import { PrismaClient, JobType, JobStatus } from '@prisma/client';
import fs from 'fs';
import path from 'path';

function getDirectUrl(): string {
  const envPath = path.resolve('.env.supabase.backup');
  const content = fs.readFileSync(envPath, 'utf-8');
  const match = content.match(/DIRECT_URL="([^"]+)"/) || content.match(/DATABASE_URL="([^"]+)"/);
  return match![1];
}

export const PHASE7_REGISTRATION_PARAMS = {
  accountId: '5d53402c-8636-4515-987d-e93d19a38824',
  accountHandle: 'yamadam0001',
  targetHandle: 'rurutannnnnn107',
  targetDisplayName: 'まだ面白い動画',
  commentText: 'X-Driver 自動引用テスト #001',
  order: 'NEWEST' as const,
  slotScope: 'phase7_quote_test_20261031_01',
  jstSchedule: '2026-10-31 10:00 JST',
  utcSchedule: new Date('2026-10-31T01:00:00.000Z'), // 10:00 JST
  gateOpenExpectedJst: '2026-10-31 09:55 JST',
};

async function main() {
  console.log('=== PHASE 7-4 LIVE DB REGISTRATION SCRIPT ===');
  console.log('Target Parameters:', PHASE7_REGISTRATION_PARAMS);

  const prisma = new PrismaClient({ datasources: { db: { url: getDirectUrl() } } });

  // 1. Verify Account
  const account = await prisma.xAccount.findUnique({
    where: { id: PHASE7_REGISTRATION_PARAMS.accountId },
  });
  if (!account || !account.isActive) {
    throw new Error(`Account @${PHASE7_REGISTRATION_PARAMS.accountHandle} (${PHASE7_REGISTRATION_PARAMS.accountId}) not found or inactive!`);
  }
  console.log(`✓ 1. Account verified: @${account.handle} (ID: ${account.id})`);

  // 2. Register TargetAccount (Check duplicate first)
  const existingTarget = await prisma.targetAccount.findFirst({
    where: {
      xAccountId: account.id,
      handle: { equals: PHASE7_REGISTRATION_PARAMS.targetHandle, mode: 'insensitive' },
    },
  });

  let targetAccountId: string;
  if (existingTarget) {
    targetAccountId = existingTarget.id;
    console.log(`ℹ 2. TargetAccount already exists: ID=${existingTarget.id}, handle=@${existingTarget.handle}`);
  } else {
    const createdTarget = await prisma.targetAccount.create({
      data: {
        xAccountId: account.id,
        handle: PHASE7_REGISTRATION_PARAMS.targetHandle,
        isActive: true,
        minLikesFilter: 0,
        xUserId: null, // Zero paid User Lookup before runtime!
      },
    });
    targetAccountId = createdTarget.id;
    console.log(`✓ 2. TargetAccount registered: ID=${createdTarget.id}, handle=@${createdTarget.handle}, xAccountId=${createdTarget.xAccountId}`);
  }

  // 3. Register PostJob (Check idempotency key first)
  const idempotencyKey = `scoped_quote_single:${account.id}:${PHASE7_REGISTRATION_PARAMS.targetHandle}:${PHASE7_REGISTRATION_PARAMS.slotScope}`;
  const existingJob = await prisma.postJob.findUnique({
    where: { idempotencyKey },
  });

  let jobId: string;
  if (existingJob) {
    jobId = existingJob.id;
    console.log(`ℹ 3. PostJob already exists: ID=${existingJob.id}, status=${existingJob.status}`);
  } else {
    const createdJob = await prisma.postJob.create({
      data: {
        xAccountId: account.id,
        jobType: JobType.QUOTE_POST,
        status: JobStatus.PENDING,
        scheduledAt: PHASE7_REGISTRATION_PARAMS.utcSchedule,
        idempotencyKey,
        attemptCount: 0,
        maxAttempts: 1, // Single-shot, zero auto-retry
        payload: {
          content: PHASE7_REGISTRATION_PARAMS.commentText,
          targetHandle: `@${PHASE7_REGISTRATION_PARAMS.targetHandle}`,
          resolveAtRuntime: true,
          order: PHASE7_REGISTRATION_PARAMS.order,
          extra: {
            scopedSingleTest: true,
            slotScope: PHASE7_REGISTRATION_PARAMS.slotScope,
            order: PHASE7_REGISTRATION_PARAMS.order,
            scheduledJst: PHASE7_REGISTRATION_PARAMS.jstSchedule,
            gateOpenExpectedJst: PHASE7_REGISTRATION_PARAMS.gateOpenExpectedJst,
            targetAccountId,
            enqueuedAt: new Date().toISOString(),
          },
        },
      },
    });
    jobId = createdJob.id;
    console.log(`✓ 3. PostJob created: ID=${createdJob.id}`);
    console.log(`   - ScheduledAt UTC: ${createdJob.scheduledAt.toISOString()}`);
    console.log(`   - ScheduledAt JST: ${PHASE7_REGISTRATION_PARAMS.jstSchedule}`);
    console.log(`   - IdempotencyKey:  ${createdJob.idempotencyKey}`);
    console.log(`   - Status:          ${createdJob.status}`);
    console.log(`   - AttemptCount:    ${createdJob.attemptCount}/${createdJob.maxAttempts}`);
  }

  // 4. Verification Check
  const verifiedTarget = await prisma.targetAccount.findUnique({
    where: { id: targetAccountId },
  });
  const verifiedJob = await prisma.postJob.findUnique({
    where: { id: jobId },
  });

  console.log('\n=== DB VERIFICATION SUMMARY ===');
  console.log('TargetAccount Record:', JSON.stringify(verifiedTarget));
  console.log('PostJob Record:      ', JSON.stringify({
    id: verifiedJob?.id,
    xAccountId: verifiedJob?.xAccountId,
    jobType: verifiedJob?.jobType,
    status: verifiedJob?.status,
    scheduledAt: verifiedJob?.scheduledAt,
    idempotencyKey: verifiedJob?.idempotencyKey,
    attemptCount: verifiedJob?.attemptCount,
    maxAttempts: verifiedJob?.maxAttempts,
    payload: verifiedJob?.payload,
  }));

  await prisma.$disconnect();
  console.log('\n✓ Registration and verification successfully completed.');
}

main().catch((err) => {
  console.error('Registration failed:', err);
  process.exit(1);
});
