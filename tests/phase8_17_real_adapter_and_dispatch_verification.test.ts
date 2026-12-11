import assert from 'assert';
import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import { prisma } from '../src/lib/prisma';
import {
  runJobWorkerCycle,
  mockTwitterAdapter,
  defaultRealTwitterPosterAdapter,
} from '../src/lib/queue/workerService';
import { JobType, JobStatus } from '@prisma/client';

async function runTests() {
  console.log('=== [Phase 8-17] Real Adapter & Dispatch Verification Tests ===\n');

  // Test 1: Verify defaultRealTwitterPosterAdapter is defined and exported
  console.log('Test 1: Verify defaultRealTwitterPosterAdapter is exported and functional');
  assert(defaultRealTwitterPosterAdapter, 'defaultRealTwitterPosterAdapter must exist');
  assert(typeof defaultRealTwitterPosterAdapter.postTweet === 'function', 'postTweet must be a function');
  assert(typeof defaultRealTwitterPosterAdapter.checkRecentPost === 'function', 'checkRecentPost must be a function');
  console.log('✓ PASS: defaultRealTwitterPosterAdapter exists with postTweet and checkRecentPost\n');

  // Test 2: Verify defaultRealTwitterPosterAdapter blocks write if X_API_DISPATCH_ENABLED is false
  console.log('Test 2: Verify defaultRealTwitterPosterAdapter fails safely if gate is closed');
  const originalEnv = process.env.X_API_DISPATCH_ENABLED;
  try {
    process.env.X_API_DISPATCH_ENABLED = 'false';
    const res = await defaultRealTwitterPosterAdapter.postTweet({
      apiKey: 'test-key',
      apiSecret: 'test-secret',
      accessToken: 'test-token',
      accessSecret: 'test-token-secret',
      text: 'Test tweet blocking',
    });
    assert.strictEqual(res.success, false, 'Must fail when gate is closed');
    assert.strictEqual(res.error?.code, 'DISPATCH_BLOCKED', 'Error code must be DISPATCH_BLOCKED');
    console.log('✓ PASS: defaultRealTwitterPosterAdapter blocks when X_API_DISPATCH_ENABLED=false\n');
  } finally {
    process.env.X_API_DISPATCH_ENABLED = originalEnv;
  }

  // Test 3: Verify accounts in DB
  console.log('Test 3: Verify account state for @iroiro0029');
  const account = await prisma.xAccount.findFirst({
    where: { handle: { contains: 'iroiro0029' } },
  });
  assert(account, 'Account @iroiro0029 must exist');
  console.log(`✓ Account @iroiro0029 found. normalPostEnabled: ${account.normalPostEnabled}\n`);

  // Test 4: Verify stock state & mock posts evidence
  console.log('Test 4: Verify evidence of 2 mock posts in DB');
  const mockLogs = await prisma.postLog.findMany({
    where: {
      xAccountId: account.id,
      newPostId: { startsWith: 'mock_tw_' },
    },
    orderBy: { createdAt: 'desc' },
  });
  assert.strictEqual(mockLogs.length, 2, 'Exactly 2 mock posts must be present in postLog');
  for (const l of mockLogs) {
    console.log(`✓ Found mock PostLog: ID=${l.id}, newPostId=${l.newPostId}, createdAt=${l.createdAt.toISOString()}`);
  }
  console.log('✓ PASS: Both false-positive posts confirmed to contain mock_tw_ identifiers\n');

  // Test 5: Verify failed API execution NEVER marks stock as posted
  console.log('Test 5: Verify stock is NOT consumed when adapter fails');
  const dummyStock = await prisma.normalPostStock.create({
    data: {
      xAccountId: account.id,
      content: '[PHASE 8-17 TEST STOCK FOR FAILURE RECOVERY]',
      isPosted: false,
    },
  });

  const dummyJob = await prisma.postJob.create({
    data: {
      xAccountId: account.id,
      jobType: JobType.NORMAL_POST,
      status: JobStatus.PENDING,
      scheduledAt: new Date(Date.now() - 5000), // due
      idempotencyKey: `phase8-17-test-failure-${Date.now()}`,
      sourceStockId: dummyStock.id,
      payload: { content: dummyStock.content },
    },
  });

  const failingAdapter = {
    postTweet: async () => {
      return {
        success: false,
        error: {
          code: 'RATE_LIMIT_EXCEEDED',
          message: 'Rate limit exceeded on X API',
        },
      };
    },
    checkRecentPost: async () => ({ found: false }),
  };

  try {
    // Temporarily set normalPostEnabled to true on account for this test
    await prisma.xAccount.update({
      where: { id: account.id },
      data: { normalPostEnabled: true },
    });

    const runResult = await runJobWorkerCycle(
      {
        posterAdapter: failingAdapter,
        maxJobsToProcess: 1,
        now: new Date(),
      },
      prisma
    );

    // Verify stock is STILL NOT POSTED
    const stockAfter = await prisma.normalPostStock.findUnique({
      where: { id: dummyStock.id },
    });
    assert.strictEqual(stockAfter?.isPosted, false, 'Stock MUST remain isPosted=false on API failure');
    console.log('✓ PASS: Stock remained unconsumed (isPosted=false) upon API failure');

    // Verify job is marked appropriately
    const jobAfter = await prisma.postJob.findUnique({
      where: { id: dummyJob.id },
    });
    assert(jobAfter?.status === JobStatus.PENDING || jobAfter?.status === JobStatus.FAILED, 'Job status must be PENDING (retry) or FAILED');
    console.log(`✓ PASS: Job transitioned correctly to status=${jobAfter?.status}\n`);
  } finally {
    // Re-lock account to false
    await prisma.xAccount.update({
      where: { id: account.id },
      data: { normalPostEnabled: false },
    });
    // Clean up test data
    await prisma.postJob.delete({ where: { id: dummyJob.id } }).catch(() => {});
    await prisma.normalPostStock.delete({ where: { id: dummyStock.id } }).catch(() => {});
  }

  // Test 6: Final check that all accounts remain strictly normalPostEnabled=false
  console.log('Test 6: Verify all accounts remain locked to normalPostEnabled=false');
  const allAccounts = await prisma.xAccount.findMany();
  for (const acc of allAccounts) {
    assert.strictEqual(acc.normalPostEnabled, false, `Account ${acc.handle} must be locked to false`);
    console.log(`✓ Confirmed OFF: ${acc.handle} -> normalPostEnabled: false`);
  }
  console.log('\n=== All Phase 8-17 Tests Passed Successfully! ===');
}

runTests()
  .catch((err) => {
    console.error('Test execution failed:', err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
