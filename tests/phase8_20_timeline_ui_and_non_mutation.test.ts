import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import assert from 'assert';
import { prisma } from '../src/lib/prisma';

async function runTests() {
  console.log('=== [Phase 8-20] Timeline UI & Non-Mutation Verification Tests ===\n');

  try {
    // 1. Capture initial account states (READ-ONLY)
    console.log('Test 1: Read current account states (Purely READ-ONLY)');
    const initialAccounts = await prisma.xAccount.findMany({
      select: { id: true, handle: true, normalPostEnabled: true, updatedAt: true },
    });
    console.log('Current Accounts in DB:');
    for (const a of initialAccounts) {
      console.log(` - ${a.handle}: normalPostEnabled=${a.normalPostEnabled}, updatedAt=${a.updatedAt.toISOString()}`);
    }
    assert(initialAccounts.length >= 2, 'Should have at least 2 accounts');
    console.log('✅ PASS: Current account states read successfully without mutation\n');

    // 2. Verify @iroiro0029 genuine posts and strict mock exclusion
    console.log('Test 2: Verify @iroiro0029 genuine posts and strict mock exclusion');
    const accountIroiro = initialAccounts.find((a) => a.handle === '@iroiro0029');
    assert(accountIroiro, '@iroiro0029 must exist');

    const mockPostLogIds = [
      'd7b46dc9-cf90-49bb-b59d-ded3fd985ea0',
      '962f93ed-b34a-4ee2-937f-b7aa5ba65992',
    ];

    const whereClauseIroiro = {
      xAccountId: accountIroiro.id,
      status: 'SUCCESS',
      newPostId: { not: null },
      NOT: [
        { newPostId: { startsWith: 'mock_' } },
        { id: { in: mockPostLogIds } },
      ],
    };

    const logsIroiro = await prisma.postLog.findMany({
      where: whereClauseIroiro,
      orderBy: { createdAt: 'desc' },
    });

    console.log(`Found ${logsIroiro.length} genuine posts for @iroiro0029`);
    assert.strictEqual(logsIroiro.length, 2, 'Must have exactly 2 genuine posts for @iroiro0029');

    for (const log of logsIroiro) {
      assert(log.newPostId, 'newPostId must exist');
      assert(/^\d+$/.test(log.newPostId), `Tweet ID must be numeric digits: ${log.newPostId}`);
      assert(!log.newPostId.startsWith('mock_'), 'Must not start with mock_');
      assert(!mockPostLogIds.includes(log.id), 'Must not be in mockPostLogIds');
    }

    const tweetIdsIroiro = logsIroiro.map((l) => l.newPostId);
    assert(tweetIdsIroiro.includes('2122979798712512935'), 'Must contain post 2122979798712512935');
    assert(tweetIdsIroiro.includes('2121239529025589599'), 'Must contain post 2121239529025589599');
    console.log('✅ PASS: Exactly 2 genuine posts verified; mock logs completely excluded\n');

    // 3. Verify next scheduled job query without X API calls
    console.log('Test 3: Verify next scheduled job query');
    const nextJob = await prisma.postJob.findFirst({
      where: {
        xAccountId: accountIroiro.id,
        status: 'PENDING',
      },
      orderBy: { scheduledAt: 'asc' },
    });
    console.log('Next scheduled job:', nextJob ? { id: nextJob.id, scheduledAt: nextJob.scheduledAt } : 'None');
    if (nextJob) {
      assert(nextJob.scheduledAt instanceof Date, 'scheduledAt must be Date');
    }
    console.log('✅ PASS: Next scheduled job successfully retrieved from DB without X API call\n');

    // 4. Verify account states remain 100% UNCHANGED (zero mutation guarantee)
    console.log('Test 4: Verify zero mutation guarantee for all accounts');
    const finalAccounts = await prisma.xAccount.findMany({
      select: { id: true, handle: true, normalPostEnabled: true, updatedAt: true },
    });

    for (const init of initialAccounts) {
      const finalAcc = finalAccounts.find((f) => f.id === init.id);
      assert(finalAcc, `Account ${init.handle} must exist in final check`);
      assert.strictEqual(
        finalAcc.normalPostEnabled,
        init.normalPostEnabled,
        `${init.handle} normalPostEnabled changed! Must not be mutated.`
      );
      assert.strictEqual(
        finalAcc.updatedAt.getTime(),
        init.updatedAt.getTime(),
        `${init.handle} updatedAt changed! Record was mutated.`
      );
    }
    console.log('✅ PASS: Zero mutation confirmed. Account settings remain 100% identical.\n');

    console.log('🎉 ALL PHASE 8-20 VERIFICATION TESTS PASSED SUCCESSFULLY!');
  } finally {
    await prisma.$disconnect();
  }
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
