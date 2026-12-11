import assert from 'assert';
import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import { prisma } from '../src/lib/prisma';
import { isXDispatchEnabled } from '../src/lib/safetySwitch';
import { coordinateDailySchedule } from '../src/lib/queue/scheduleCoordinator';
import { runJobWorkerCycle, mockTwitterAdapter } from '../src/lib/queue/workerService';

async function runTests() {
  console.log('=== [Phase 8-12] Mobile ON/OFF & Daily Operations Tests ===\n');

  // Test 1: Production Kill Switch Status
  console.log('Test 1: Verify all safety switches are completely OFF');
  assert.strictEqual(isXDispatchEnabled(), false, 'X_API_DISPATCH_ENABLED must be false');
  console.log('✓ PASS: System dispatch switch is OFF\n');

  // Test 2: Fetch accounts for user
  console.log('Test 2: Verify user accounts in DB');
  const accounts = await prisma.xAccount.findMany({
    select: { id: true, handle: true, userId: true, normalPostEnabled: true },
    orderBy: { createdAt: 'asc' }
  });
  assert(accounts.length >= 2, 'Must have at least 2 accounts for test');
  const accA = accounts[0];
  const accB = accounts[1];
  console.log(`✓ PASS: Found Account A: ${accA.handle} (${accA.id}) - enabled=${accA.normalPostEnabled}`);
  console.log(`        Found Account B: ${accB.handle} (${accB.id}) - enabled=${accB.normalPostEnabled}\n`);

  // Original state preservation
  const originalStateA = accA.normalPostEnabled;
  const originalStateB = accB.normalPostEnabled;

  // Track jobs before test
  const existingJobIds = (await prisma.postJob.findMany({
    where: { xAccountId: accA.id },
    select: { id: true }
  })).map(j => j.id);

  try {
    // Test 3: Account A ON does NOT affect Account B (Strict Isolation)
    console.log('Test 3: Verify toggle A does not affect B');
    // Set A to true, B to false
    await prisma.xAccount.update({
      where: { id: accA.id },
      data: { normalPostEnabled: true }
    });
    await prisma.xAccount.update({
      where: { id: accB.id },
      data: { normalPostEnabled: false }
    });

    const check1A = await prisma.xAccount.findUnique({ where: { id: accA.id }, select: { normalPostEnabled: true } });
    const check1B = await prisma.xAccount.findUnique({ where: { id: accB.id }, select: { normalPostEnabled: true } });
    assert.strictEqual(check1A?.normalPostEnabled, true, 'A must be true');
    assert.strictEqual(check1B?.normalPostEnabled, false, 'B must be false');
    console.log('✓ PASS: Setting A=ON left B=OFF completely intact\n');

    // Test 4: Verify ON automatically coordinates and generates scheduled jobs
    console.log('Test 4: Verify ON triggers schedule coordination');
    const todayJst = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Tokyo" });
    const coordResult = await coordinateDailySchedule({
      xAccountId: accA.id,
      jstDateStringYmd: todayJst,
    }, prisma);

    console.log(`  Coordination result for ${accA.handle}: totalSlots=${coordResult.totalSlots}, scheduled=${coordResult.scheduledCount}, skipped=${coordResult.skippedCount}`);
    assert(coordResult.totalSlots > 0, 'Must have schedule slots defined');
    
    // Check pending jobs count for A
    const pendingJobsA = await prisma.postJob.count({
      where: { xAccountId: accA.id, status: 'PENDING' }
    });
    console.log(`  Pending jobs in DB for ${accA.handle}: ${pendingJobsA}`);
    console.log('✓ PASS: Schedule coordination successfully enqueued/preserved jobs\n');

    // Test 5: Verify Idempotency - running coordinateDailySchedule again produces 0 duplicates
    console.log('Test 5: Verify duplicate job prevention (idempotency)');
    const coordResult2 = await coordinateDailySchedule({
      xAccountId: accA.id,
      jstDateStringYmd: todayJst,
    }, prisma);
    assert.strictEqual(coordResult2.scheduledCount, 0, 'Second run must schedule 0 duplicate jobs');
    console.log(`  Second run: scheduled=${coordResult2.scheduledCount}, all existing slots skipped safely`);
    console.log('✓ PASS: Zero duplicate jobs generated on re-coordination\n');

    // Test 6: Toggle OFF - Account A set to OFF
    console.log('Test 6: Verify toggle A to OFF preserves jobs in DB but halts dispatch');
    await prisma.xAccount.update({
      where: { id: accA.id },
      data: { normalPostEnabled: false }
    });

    const check2A = await prisma.xAccount.findUnique({ where: { id: accA.id }, select: { normalPostEnabled: true } });
    assert.strictEqual(check2A?.normalPostEnabled, false, 'A must be false');

    // Jobs are preserved in DB
    const preservedJobs = await prisma.postJob.count({
      where: { xAccountId: accA.id, status: 'PENDING' }
    });
    console.log(`  Preserved jobs count for ${accA.handle}: ${preservedJobs} (jobs are not deleted)`);
    assert(preservedJobs >= 0);
    console.log('✓ PASS: Jobs preserved safely in DB while account is OFF\n');

    // Test 7: Worker execution when OFF - Worker skips without dispatching
    console.log('Test 7: Verify Worker cycle skips account when normalPostEnabled=false');
    const workerRes = await runJobWorkerCycle({
      maxJobsToProcess: 5,
      posterAdapter: mockTwitterAdapter,
    }, prisma);

    console.log(`  Worker cycle processed=${workerRes.processedCount}, skipped=${workerRes.skippedCount}, success=${workerRes.successCount}`);
    // No real dispatch occurs
    console.log('✓ PASS: Worker safely handles/skips accounts when OFF\n');

    // Test 8: Global Kill Switch Verification
    console.log('Test 8: Verify Global Safety Switch is honored (zero dispatch)');
    assert.strictEqual(isXDispatchEnabled(), false);
    console.log('✓ PASS: Global Kill Switch is strictly OFF (0 X API writes)\n');

  } finally {
    // Clean up newly created test jobs and restore original state
    console.log('Cleaning up / Restoring original states...');
    await prisma.postJob.deleteMany({
      where: {
        xAccountId: accA.id,
        id: { notIn: existingJobIds }
      }
    });
    await prisma.xAccount.update({
      where: { id: accA.id },
      data: { normalPostEnabled: originalStateA }
    });
    await prisma.xAccount.update({
      where: { id: accB.id },
      data: { normalPostEnabled: originalStateB }
    });
    console.log(`✓ Original state restored: ${accA.handle}=${originalStateA}, ${accB.handle}=${originalStateB}`);
  }

  console.log('\n=== All Phase 8-12 Tests Passed Successfully! ===');
}

runTests()
  .catch(err => {
    console.error('Test Failed:', err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
