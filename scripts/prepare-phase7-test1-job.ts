import { PrismaClient, JobType, JobStatus } from '@prisma/client';
import fs from 'fs';
import path from 'path';

function getDirectUrl(): string {
  const envPath = path.resolve('.env.supabase.backup');
  const content = fs.readFileSync(envPath, 'utf-8');
  const match = content.match(/DIRECT_URL="([^"]+)"/) || content.match(/DATABASE_URL="([^"]+)"/);
  return match![1];
}

export const PHASE7_TEST1_PARAMS = {
  accountId: '5d53402c-8636-4515-987d-e93d19a38824',
  targetHandle: 'rurutannnnnn107',
  targetDisplayName: 'まだ面白い動画',
  commentText: 'X-Driver 自動引用テスト #001',
  order: 'NEWEST' as const,
  slotScope: 'phase7_quote_test_20261027_01',
  jstSchedule: '2026-10-27 13:00 JST',
  utcSchedule: new Date('2026-10-27T04:00:00.000Z'), // 13:00 JST
  gateOpenExpectedJst: '2026-10-27 12:55 JST',
};

async function main() {
  const isDryRun = process.argv.includes('--dry-run');
  console.log(`=== PHASE 7-4 TEST 1 PREPARATION SCRIPT ${isDryRun ? '(DRY-RUN)' : '(LIVE DB SETUP)'} ===`);
  console.log('Parameters:', PHASE7_TEST1_PARAMS);

  const prisma = new PrismaClient({ datasources: { db: { url: getDirectUrl() } } });

  // 1. Account Check
  const account = await prisma.xAccount.findUnique({
    where: { id: PHASE7_TEST1_PARAMS.accountId },
  });
  if (!account || !account.isActive) {
    throw new Error(`Target account (@yamadam0001) not found or inactive!`);
  }
  console.log(`✓ 1. Account verified: @${account.handle} (${account.id})`);

  // 2. TargetAccount check/plan
  const existingTarget = await prisma.targetAccount.findFirst({
    where: {
      xAccountId: account.id,
      handle: { equals: PHASE7_TEST1_PARAMS.targetHandle, mode: 'insensitive' },
    },
  });

  if (existingTarget) {
    console.log(`✓ 2. TargetAccount already exists: ID=${existingTarget.id}, handle=@${existingTarget.handle}, xUserId=${existingTarget.xUserId || '(none)'}`);
  } else {
    console.log(`ℹ 2. TargetAccount @${PHASE7_TEST1_PARAMS.targetHandle} will be registered upon execution approval.`);
    if (!isDryRun) {
      const createdTarget = await prisma.targetAccount.create({
        data: {
          xAccountId: account.id,
          handle: PHASE7_TEST1_PARAMS.targetHandle,
          isActive: true,
          minLikesFilter: 0,
        },
      });
      console.log(`✓ 2. TargetAccount created: ID=${createdTarget.id}, handle=@${createdTarget.handle}`);
    }
  }

  // 3. PostJob check/plan
  const idempotencyKey = `scoped_quote_single:${account.id}:${PHASE7_TEST1_PARAMS.targetHandle}:${PHASE7_TEST1_PARAMS.slotScope}`;
  const existingJob = await prisma.postJob.findUnique({
    where: { idempotencyKey },
  });

  if (existingJob) {
    console.log(`✓ 3. Job already exists: ID=${existingJob.id}, status=${existingJob.status}, scheduledAt=${existingJob.scheduledAt.toISOString()}`);
  } else {
    console.log(`ℹ 3. Job will be created with idempotencyKey: ${idempotencyKey}`);
    if (!isDryRun) {
      const createdJob = await prisma.postJob.create({
        data: {
          xAccountId: account.id,
          jobType: JobType.QUOTE_POST,
          status: JobStatus.PENDING,
          scheduledAt: PHASE7_TEST1_PARAMS.utcSchedule,
          idempotencyKey,
          attemptCount: 0,
          maxAttempts: 1,
          payload: {
            content: PHASE7_TEST1_PARAMS.commentText,
            targetHandle: `@${PHASE7_TEST1_PARAMS.targetHandle}`,
            resolveAtRuntime: true,
            order: PHASE7_TEST1_PARAMS.order,
            extra: {
              scopedSingleTest: true,
              slotScope: PHASE7_TEST1_PARAMS.slotScope,
              order: PHASE7_TEST1_PARAMS.order,
              scheduledJst: PHASE7_TEST1_PARAMS.jstSchedule,
              enqueuedAt: new Date().toISOString(),
            },
          },
        },
      });
      console.log(`✓ 3. Job created: ID=${createdJob.id}, scheduledAt=${createdJob.scheduledAt.toISOString()}`);
    }
  }

  await prisma.$disconnect();
  console.log(`=== PREPARATION COMPLETED ${isDryRun ? '(DRY-RUN - NO CHANGES MADE)' : ''} ===`);
}

main().catch((err) => {
  console.error("Preparation failed:", err);
  process.exit(1);
});
