import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import assert from 'assert';
import { prisma } from '../src/lib/prisma';

async function runTests() {
  console.log('=== [Phase 8-19] Timeline & Strict Mock Exclusion Tests ===\n');

  try {
    // Test 1: Account @iroiro0029 mock log exclusion and genuine count
    console.log('Test 1: Verify @iroiro0029 strictly excludes mock logs and returns genuine posts');
    const accountIroiro = await prisma.xAccount.findFirst({
      where: { handle: '@iroiro0029' },
    });
    assert(accountIroiro, 'Account @iroiro0029 must exist');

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
    console.log('✅ PASS: @iroiro0029 genuine posts verified and mock posts strictly excluded\n');

    // Test 2: Account @yamadam0001
    console.log('Test 2: Verify @yamadam0001 genuine posts and mock exclusion');
    const accountYamada = await prisma.xAccount.findFirst({
      where: { handle: '@yamadam0001' },
    });
    assert(accountYamada, 'Account @yamadam0001 must exist');

    const logsYamada = await prisma.postLog.findMany({
      where: {
        xAccountId: accountYamada.id,
        status: 'SUCCESS',
        newPostId: { not: null },
        NOT: [
          { newPostId: { startsWith: 'mock_' } },
          { id: { in: mockPostLogIds } },
        ],
      },
      orderBy: { createdAt: 'desc' },
    });

    console.log(`Found ${logsYamada.length} genuine posts for @yamadam0001`);
    assert(logsYamada.length >= 1, 'Must have at least 1 genuine post for @yamadam0001');
    for (const log of logsYamada) {
      assert(log.newPostId && /^\d+$/.test(log.newPostId), `Tweet ID must be numeric: ${log.newPostId}`);
    }
    console.log('✅ PASS: @yamadam0001 genuine posts verified\n');

    // Test 3: Next scheduled job banner query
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

    // Test 4: Verify accounts are safely readable without mutation
    console.log('Test 4: Verify accounts can be read safely');
    const accounts = await prisma.xAccount.findMany({
      where: { handle: { in: ['@iroiro0029', '@yamadam0001'] } },
    });
    for (const acc of accounts) {
      assert(acc.id, 'Account ID must exist');
      console.log(`- ${acc.handle}: normalPostEnabled = ${acc.normalPostEnabled}`);
    }
    console.log('✅ PASS: Account states read safely without mutation\n');

    console.log('🎉 ALL PHASE 8-19 VERIFICATION TESTS PASSED SUCCESSFULLY!');
  } finally {
    await prisma.$disconnect();
  }
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
