import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { execSync } from 'child_process';
import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import { prisma } from '../src/lib/prisma';
import { runJobWorkerCycle } from '../src/lib/queue/workerService';
import { JobType, JobStatus } from '@prisma/client';

async function runTests() {
  console.log('=== [Phase 8-16] Mobile-Only Dispatch & Account Isolation Tests ===\n');

  // Test 1: Production Global Gate is ON
  console.log('Test 1: Verify production environment variable X_API_DISPATCH_ENABLED is "true"');
  execSync('npx.cmd vercel env pull .env.vcheck_test --yes --environment=production', {
    cwd: process.cwd(),
    encoding: 'utf-8',
  });
  const envContent = fs.readFileSync('.env.vcheck_test', 'utf-8');
  fs.unlinkSync('.env.vcheck_test');

  const match = envContent.match(/^X_API_DISPATCH_ENABLED=(.*)$/m);
  const globalGateVal = match ? match[1].trim().replace(/^"|"$/g, '') : null;
  assert.strictEqual(globalGateVal, 'true', 'X_API_DISPATCH_ENABLED must be "true" in production');
  console.log('✓ PASS: Production global gate X_API_DISPATCH_ENABLED is "true"\n');

  // Test 2: All accounts in DB are strictly OFF at completion
  console.log('Test 2: Verify ALL accounts in DB have normalPostEnabled=false');
  const accounts = await prisma.xAccount.findMany({
    orderBy: { createdAt: 'asc' },
  });
  assert(accounts.length >= 2, 'Must have at least 2 accounts');
  for (const acc of accounts) {
    assert.strictEqual(acc.normalPostEnabled, false, `Account ${acc.handle} must be OFF`);
    console.log(`✓ Confirmed OFF: ${acc.handle} (${acc.id}) -> normalPostEnabled: false`);
  }
  console.log();

  // Test 3: Zero actual posts occurred during Phase 8-16
  console.log('Test 3: Verify zero new posts occurred during Phase 8-16');
  const successLogs = await prisma.postLog.findMany({
    where: {
      status: 'SUCCESS',
      postType: 'NORMAL_POST',
    },
    orderBy: { createdAt: 'desc' },
  });
  // Real historical posts: Oct 26 2026 and Nov 13 2026 (Phase 8-7)
  const realSuccessLogs = successLogs.filter((l) => !l.newPostId?.startsWith('mock_tw_'));
  assert.strictEqual(realSuccessLogs.length, 2, 'Only the two real historical posts (Oct 26 & Nov 13) must exist');
  const latestRealPostDate = new Date(realSuccessLogs[0].createdAt);
  const phaseStartDate = new Date('2026-11-16T00:00:00Z');
  assert(latestRealPostDate < phaseStartDate, `Latest real post was on ${latestRealPostDate.toISOString()}, must be before Phase 8-16 start`);
  console.log(`✓ PASS: Zero new real posts made in Phase 8-16 (Latest historical real post was ${latestRealPostDate.toISOString()})\n`);

  // Test 4: Verify UI button states in DashboardClient.tsx and StockClientPage.tsx
  console.log('Test 4: Verify UI button states in DashboardClient.tsx and StockClientPage.tsx');
  const dashboardClientPath = path.join(__dirname, '../src/app/dashboard/DashboardClient.tsx');
  const stockClientPagePath = path.join(__dirname, '../src/app/dashboard/accounts/[id]/stock/StockClientPage.tsx');

  const dashContent = fs.readFileSync(dashboardClientPath, 'utf-8');
  const stockContent = fs.readFileSync(stockClientPagePath, 'utf-8');

  // Check DashboardClient
  assert(dashContent.includes('自動投稿 ON'), 'DashboardClient must contain "自動投稿 ON"');
  assert(dashContent.includes('自動投稿 OFF'), 'DashboardClient must contain "自動投稿 OFF"');
  assert(dashContent.includes('保存中…'), 'DashboardClient must contain "保存中…"');

  // Check StockClientPage
  assert(stockContent.includes('自動投稿 ON'), 'StockClientPage must contain "自動投稿 ON"');
  assert(stockContent.includes('自動投稿 OFF'), 'StockClientPage must contain "自動投稿 OFF"');
  assert(stockContent.includes('保存中…'), 'StockClientPage must contain "保存中…"');

  console.log('✓ PASS: Both DashboardClient and StockClientPage display exact button states: "自動投稿 ON", "自動投稿 OFF", "保存中…"\n');

  // Test 5: Verify Worker isolation: Account OFF completely stops Worker dispatch
  console.log('Test 5: Verify Worker logic guards against dispatch when normalPostEnabled is false');
  let mockApiCalls = 0;
  const mockAdapter = {
    postTweet: async () => {
      mockApiCalls++;
      return { success: true, tweetId: 'mock-tweet-test-123' };
    },
    checkRecentPost: async () => ({ found: false }),
  };

  // Create an isolated dummy test job that is due
  const testStock = await prisma.normalPostStock.create({
    data: {
      xAccountId: accounts[0].id,
      content: '[PHASE 8-16 AUTOMATED TEST STOCK - DO NOT POST]',
      isPosted: false,
    },
  });

  const testJob = await prisma.postJob.create({
    data: {
      xAccountId: accounts[0].id,
      jobType: JobType.NORMAL_POST,
      status: JobStatus.PENDING,
      scheduledAt: new Date(Date.now() - 5000), // 5 seconds ago (due)
      idempotencyKey: `phase8-16-test-job-off-${Date.now()}`,
      sourceStockId: testStock.id,
      payload: {
        content: testStock.content,
      },
    },
  });

  try {
    // Run worker cycle with account OFF
    const workerResult = await runJobWorkerCycle(
      {
        posterAdapter: mockAdapter,
        maxJobsToProcess: 1,
        now: new Date(),
      },
      prisma
    );

    assert.strictEqual(mockApiCalls, 0, 'Zero API calls must be made when account is OFF');
    console.log(`✓ PASS: Worker safely skipped job with 0 API calls because normalPostEnabled=false (apiCalls=${mockApiCalls})`);

    const updatedJob = await prisma.postJob.findUnique({ where: { id: testJob.id } });
    assert.strictEqual(updatedJob?.errorCode, 'ACCOUNT_AUTO_POST_DISABLED', 'Job error code must be ACCOUNT_AUTO_POST_DISABLED');
    console.log(`✓ PASS: Job marked with errorCode: ${updatedJob?.errorCode}\n`);
  } finally {
    // Clean up test job and stock immediately
    await prisma.postJob.delete({ where: { id: testJob.id } }).catch(() => {});
    await prisma.normalPostStock.delete({ where: { id: testStock.id } }).catch(() => {});
  }

  // Test 6: Verify all accounts remain strictly locked to normalPostEnabled=false
  console.log('Test 6: Verify all accounts remain strictly normalPostEnabled=false');
  const finalAccounts = await prisma.xAccount.findMany({
    orderBy: { createdAt: 'asc' },
  });
  for (const a of finalAccounts) {
    assert.strictEqual(a.normalPostEnabled, false, `Account ${a.handle} must remain false`);
    console.log(`✓ Final Lock Verified: ${a.handle} -> normalPostEnabled: false`);
  }
  console.log();

  console.log('=== All Phase 8-16 Tests Passed Successfully! ===');
}

runTests()
  .catch((err) => {
    console.error('Test execution failed:', err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
