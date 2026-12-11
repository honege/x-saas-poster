import assert from 'assert';
import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import { prisma } from '../src/lib/prisma';
import { isXDispatchEnabled } from '../src/lib/safetySwitch';
import { runJobWorkerCycle, mockTwitterAdapter } from '../src/lib/queue/workerService';

async function runTests() {
  console.log('=== [Phase 8-15] Dispatch Readiness & Safety Verification Tests ===\n');

  // Test 1: Production Kill Switch Status
  console.log('Test 1: Verify all global safety switches are completely OFF');
  assert.strictEqual(isXDispatchEnabled(), false, 'X_API_DISPATCH_ENABLED must be false');
  console.log('✓ PASS: System dispatch switch is OFF (Zero actual X API calls)\n');

  // Test 2: Target Account Verification
  console.log('Test 2: Verify target account @iroiro0029 in DB');
  const targetAccountId = '8bdb8ad0-8eed-44ba-b8c9-042615e5608c';
  const targetAcc = await prisma.xAccount.findUnique({
    where: { id: targetAccountId },
  });
  assert(targetAcc, 'Target account must exist');
  assert.strictEqual(targetAcc.isActive, true, 'Account must be active');
  assert.strictEqual(targetAcc.normalPostEnabled, true, 'normalPostEnabled must be true');
  assert.strictEqual(targetAcc.normalPostOrder, 'SEQUENTIAL', 'normalPostOrder must be SEQUENTIAL');

  const slots = JSON.parse(targetAcc.scheduleSlots || '[]');
  assert.strictEqual(slots.length, 4, 'Must have exactly 4 schedule slots');
  const expectedTimes = ['08:00', '12:00', '18:00', '22:00'];
  for (let i = 0; i < slots.length; i++) {
    assert.strictEqual(slots[i].time, expectedTimes[i], `Slot ${i + 1} time must be ${expectedTimes[i]}`);
    assert.strictEqual(slots[i].postType, 'NORMAL_POST', `Slot ${i + 1} must be NORMAL_POST`);
    assert.strictEqual(slots[i].isEnabled, true, `Slot ${i + 1} must be enabled`);
  }
  console.log('✓ PASS: @iroiro0029 configured with 4 NORMAL_POST slots (08:00, 12:00, 18:00, 22:00 JST)\n');

  // Test 3: Unposted Stock Count
  console.log('Test 3: Verify stock inventory');
  const unpostedCount = await prisma.normalPostStock.count({
    where: { xAccountId: targetAccountId, isPosted: false },
  });
  assert.strictEqual(unpostedCount, 100, 'Unposted stocks must remain exactly 100');
  console.log(`✓ PASS: Unposted stock count is 100\n`);

  // Test 4: Upcoming Pending Jobs & FIFO Sequential Order
  console.log('Test 4: Verify upcoming PENDING jobs for @iroiro0029');
  const pendingJobs = await prisma.postJob.findMany({
    where: { xAccountId: targetAccountId, status: 'PENDING' },
    orderBy: { scheduledAt: 'asc' },
  });
  assert.strictEqual(pendingJobs.length, 4, 'Must have exactly 4 pending jobs scheduled for tomorrow');

  const now = new Date();
  for (const job of pendingJobs) {
    assert(job.scheduledAt.getTime() > now.getTime(), `Job ${job.id} must be scheduled in the future`);
    assert.strictEqual(job.jobType, 'NORMAL_POST', `Job ${job.id} must be NORMAL_POST`);
    assert(job.sourceStockId, `Job ${job.id} must reference a source stock`);
  }

  // Verify FIFO stock order
  const oldestStocks = await prisma.normalPostStock.findMany({
    where: { xAccountId: targetAccountId, isPosted: false },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: 4,
  });
  for (let i = 0; i < 4; i++) {
    assert.strictEqual(pendingJobs[i].sourceStockId, oldestStocks[i].id, `Job #${i + 1} must match oldest stock #${i + 1}`);
  }
  console.log('✓ PASS: All 4 jobs are future NORMAL_POSTs mapped strictly to oldest unposted stocks in FIFO order\n');

  // Test 5: Verify zero stale past jobs across the entire database
  console.log('Test 5: Verify zero stale jobs remain in PENDING status in entire DB');
  const staleJobsCount = await prisma.postJob.count({
    where: {
      status: 'PENDING',
      scheduledAt: { lt: now },
    },
  });
  assert.strictEqual(staleJobsCount, 0, 'There must be zero stale past jobs in PENDING');
  console.log('✓ PASS: Entire DB has 0 stale past jobs\n');

  // Test 6: Verify other account @yamadam0001 isolation
  console.log('Test 6: Verify @yamadam0001 is completely safe');
  const yamadaAcc = await prisma.xAccount.findUnique({
    where: { id: '5d53402c-8636-4515-987d-e93d19a38824' },
  });
  assert(yamadaAcc, '@yamadam0001 must exist');
  assert.strictEqual(yamadaAcc.normalPostEnabled, false, '@yamadam0001 normalPostEnabled must be false');

  const yamadaPendingJobs = await prisma.postJob.count({
    where: { xAccountId: yamadaAcc.id, status: 'PENDING' },
  });
  assert.strictEqual(yamadaPendingJobs, 0, '@yamadam0001 must have 0 pending jobs');
  console.log('✓ PASS: @yamadam0001 is OFF with 0 pending jobs\n');

  // Test 7: Worker Account OFF Guard verification
  console.log('Test 7: Verify Worker cycle honors account-level normalPostEnabled=false');
  // Temporarily toggle @iroiro0029 to false
  await prisma.xAccount.update({
    where: { id: targetAccountId },
    data: { normalPostEnabled: false },
  });

  const workerRunResult = await runJobWorkerCycle({
    posterAdapter: mockTwitterAdapter, // use mock adapter to simulate cycle logic
    maxJobsToProcess: 5,
    now: new Date(pendingJobs[0].scheduledAt.getTime() + 60000), // simulate arrival at scheduled time
  }, prisma);

  // Since account is disabled, the job must be skipped
  assert.strictEqual(workerRunResult.successCount, 0, 'No posts should be made for disabled account');
  console.log(`✓ PASS: Worker skipped job when normalPostEnabled=false (successCount=0)\n`);

  // Restore @iroiro0029 to true
  await prisma.xAccount.update({
    where: { id: targetAccountId },
    data: { normalPostEnabled: true },
  });
  console.log('✓ PASS: Restored @iroiro0029 normalPostEnabled to true\n');

  console.log('=== All Phase 8-15 Readiness and Safety Tests Passed Successfully! ===');
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Test execution failed:', err);
    process.exit(1);
  });
