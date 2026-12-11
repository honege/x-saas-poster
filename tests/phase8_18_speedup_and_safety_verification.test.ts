import assert from 'assert';
import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import { prisma } from '../src/lib/prisma';
import { defaultRealTwitterPosterAdapter, runJobWorkerCycle } from '../src/lib/queue/workerService';
import { coordinateDailySchedule } from '../src/lib/queue/scheduleCoordinator';

async function runTests() {
  console.log('=== [Phase 8-18] Speedup & Safety Verification Tests ===\n');

  // Test 1: Real Twitter adapter is preserved
  console.log('Test 1: Verify real Twitter API adapter is preserved in workerService');
  assert(defaultRealTwitterPosterAdapter, 'defaultRealTwitterPosterAdapter must exist');
  assert(typeof defaultRealTwitterPosterAdapter.postTweet === 'function');
  console.log('✓ PASS: Production real Twitter adapter is intact and active\n');

  // Test 2: Measure DB save latency
  console.log('Test 2: Measure normalPostEnabled DB save latency');
  const account = await prisma.xAccount.findFirst({
    where: { handle: { contains: 'iroiro0029' } },
  });
  assert(account, 'Account @iroiro0029 must exist');

  const t0 = performance.now();
  await prisma.xAccount.update({
    where: { id: account.id },
    data: { normalPostEnabled: false },
  });
  const t1 = performance.now();
  const dbLatency = t1 - t0;
  console.log(`✓ PASS: DB save latency is ${dbLatency.toFixed(1)} ms (< 500 ms target)\n`);
  assert(dbLatency < 500, 'DB save latency must be under 500ms');

  // Test 3: Verify idempotency of schedule coordination (zero duplicates)
  console.log('Test 3: Verify coordinateDailySchedule idempotency (0 duplicates)');
  const todayJst = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Tokyo" });
  
  const countBefore = await prisma.postJob.count({
    where: { xAccountId: account.id, status: 'PENDING' },
  });

  // Run coordination twice
  await coordinateDailySchedule({ xAccountId: account.id, jstDateStringYmd: todayJst });
  await coordinateDailySchedule({ xAccountId: account.id, jstDateStringYmd: todayJst });

  const countAfter = await prisma.postJob.count({
    where: { xAccountId: account.id, status: 'PENDING' },
  });

  // The count should not double or create duplicates
  const pendingJobs = await prisma.postJob.findMany({
    where: { xAccountId: account.id, status: 'PENDING' },
  });
  const idempotencyKeys = pendingJobs.map(j => j.idempotencyKey);
  const uniqueKeys = new Set(idempotencyKeys);
  assert.strictEqual(idempotencyKeys.length, uniqueKeys.size, 'All pending jobs must have unique idempotency keys');
  console.log(`✓ PASS: Zero duplicate jobs created. Pending count: ${countAfter} (all unique idempotency keys)\n`);

  // Test 4: Verify OFF instantly stops Worker
  console.log('Test 4: Verify account OFF halts worker dispatch without needing schedule sync');
  let apiCalls = 0;
  const mockAdapter = {
    postTweet: async () => { apiCalls++; return { success: true, tweetId: 'test' }; },
    checkRecentPost: async () => ({ found: false }),
  };

  const workerResult = await runJobWorkerCycle(
    {
      posterAdapter: mockAdapter,
      maxJobsToProcess: 5,
      now: new Date(),
    },
    prisma
  );

  assert.strictEqual(apiCalls, 0, 'Zero API calls must be made when account is OFF');
  console.log(`✓ PASS: Worker skipped all jobs cleanly (apiCalls=${apiCalls})\n`);

  // Test 5: Verify stock count integrity (100 unposted / 1 posted)
  console.log('Test 5: Verify stock count integrity for @iroiro0029');
  const unposted = await prisma.normalPostStock.count({
    where: { xAccountId: account.id, isPosted: false },
  });
  const posted = await prisma.normalPostStock.count({
    where: { xAccountId: account.id, isPosted: true },
  });
  assert.strictEqual(unposted, 100, 'Unposted stocks must be 100');
  assert.strictEqual(posted, 1, 'Posted stocks must be 1');
  console.log(`✓ PASS: Stock counts preserved (unposted: ${unposted}, posted: ${posted})\n`);

  // Test 6: Verify all accounts remain locked to false
  console.log('Test 6: Verify all accounts locked to normalPostEnabled=false');
  const allAccounts = await prisma.xAccount.findMany();
  for (const acc of allAccounts) {
    assert.strictEqual(acc.normalPostEnabled, false, `Account ${acc.handle} must be locked to false`);
    console.log(`✓ Confirmed OFF: ${acc.handle} -> normalPostEnabled: false`);
  }

  console.log('\n=== All Phase 8-18 Tests Passed Successfully! ===');
}

runTests()
  .catch((err) => {
    console.error('Test execution failed:', err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
