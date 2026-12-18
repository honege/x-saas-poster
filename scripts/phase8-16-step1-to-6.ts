import * as fs from 'fs';
import * as path from 'path';
import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import { prisma } from '../src/lib/prisma';
import { runJobWorkerCycle, mockTwitterAdapter } from '../src/lib/queue/workerService';

async function main() {
  console.log('=== [Phase 8-16] Steps 1 to 6: Account Safety Isolation & Verification ===\n');

  // Step 1: Fetch all accounts
  console.log('Step 1: Fetching all X accounts from production DB...');
  const allAccounts = await prisma.xAccount.findMany({
    orderBy: { createdAt: 'asc' },
  });
  console.log(`Found ${allAccounts.length} accounts:`);
  for (const acc of allAccounts) {
    console.log(`- ${acc.handle} (${acc.id}): normalPostEnabled=${acc.normalPostEnabled}, isActive=${acc.isActive}`);
  }

  // Step 2: Backup settings
  console.log('\nStep 2: Saving backup of current account settings...');
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(__dirname, `backup_accounts_phase8_16_${timestamp}.json`);
  fs.writeFileSync(backupPath, JSON.stringify(allAccounts, null, 2), 'utf-8');
  console.log(`✓ Backup saved to: ${backupPath}`);

  // Step 3: Set normalPostEnabled=false on ALL accounts
  console.log('\nStep 3: Setting normalPostEnabled=false on ALL accounts in DB...');
  const updateResult = await prisma.xAccount.updateMany({
    data: {
      normalPostEnabled: false,
    },
  });
  console.log(`✓ Updated ${updateResult.count} accounts to normalPostEnabled=false`);

  // Step 4: Re-read DB and verify ALL are OFF
  console.log('\nStep 4: Re-reading DB to verify ALL accounts are strictly OFF...');
  const reloadedAccounts = await prisma.xAccount.findMany();
  for (const acc of reloadedAccounts) {
    if (acc.normalPostEnabled !== false) {
      throw new Error(`CRITICAL: Account ${acc.handle} (${acc.id}) is NOT false!`);
    }
    console.log(`✓ Confirmed OFF: ${acc.handle} (${acc.id}) -> normalPostEnabled: ${acc.normalPostEnabled}`);
  }

  // Step 5: Check existing pending jobs
  console.log('\nStep 5: Verifying pending jobs hygiene in DB...');
  const pendingJobs = await prisma.postJob.findMany({
    where: { status: 'PENDING' },
    orderBy: { scheduledAt: 'asc' },
  });
  console.log(`Total PENDING jobs: ${pendingJobs.length}`);
  const now = new Date();
  for (const j of pendingJobs) {
    console.log(`- Job ${j.id}: type=${j.jobType}, account=${j.xAccountId}, scheduledAt=${j.scheduledAt.toISOString()}`);
    if (j.scheduledAt.getTime() < now.getTime()) {
      throw new Error(`CRITICAL: Found past expired job in PENDING! Job ID: ${j.id}`);
    }
    if (j.jobType !== 'NORMAL_POST') {
      throw new Error(`CRITICAL: Found non-NORMAL_POST job in PENDING! Job ID: ${j.id}`);
    }
  }
  console.log('✓ All pending jobs are future NORMAL_POST jobs only. No expired or QUOTE_POST jobs in PENDING.');

  // Step 6: Verify Worker skips when accounts are OFF
  console.log('\nStep 6: Verifying Worker cycle skips jobs when accounts are OFF (0 X API calls)...');
  let postApiCallCount = 0;
  const trackingAdapter = {
    postTweet: async () => {
      postApiCallCount++;
      return { success: true, tweetId: 'mock-123' };
    },
    checkRecentPost: async () => ({ found: false }),
  };

  // Simulate worker execution at tomorrow's scheduled time
  const targetTime = pendingJobs.length > 0
    ? new Date(pendingJobs[0].scheduledAt.getTime() + 60000)
    : new Date();

  const workerResult = await runJobWorkerCycle(
    {
      posterAdapter: trackingAdapter,
      maxJobsToProcess: 5,
      now: targetTime,
    },
    prisma
  );

  console.log(`Worker Cycle Result:`);
  console.log(`- Processed: ${workerResult.processedCount}`);
  console.log(`- Skipped: ${workerResult.skippedCount}`);
  console.log(`- Success: ${workerResult.successCount}`);
  console.log(`- Actual X API Post Calls: ${postApiCallCount}`);

  if (postApiCallCount !== 0) {
    throw new Error(`CRITICAL: Worker called X API ${postApiCallCount} times even though accounts are OFF!`);
  }
  if (workerResult.successCount !== 0) {
    throw new Error(`CRITICAL: Worker reported ${workerResult.successCount} successes when accounts are OFF!`);
  }
  console.log('✓ PASS: Worker strictly made 0 API calls and safely skipped jobs for disabled accounts.');

  console.log('\n=== Steps 1 through 6 PASSED! Safe to proceed to Step 7. ===');
}

main().catch((err) => {
  console.error('Execution failed:', err);
  process.exit(1);
}).finally(() => prisma.$disconnect());
