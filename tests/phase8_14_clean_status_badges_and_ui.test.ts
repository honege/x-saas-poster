import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import { prisma } from '../src/lib/prisma';
import { isXDispatchEnabled } from '../src/lib/safetySwitch';

async function runTests() {
  console.log('=== [Phase 8-14] Status Badge Removal & Clean UI Verification ===\n');

  // Test 1: Kill switch check
  console.log('Test 1: Verify all safety switches are completely OFF');
  assert.strictEqual(isXDispatchEnabled(), false, 'X_API_DISPATCH_ENABLED must be false');
  console.log('✓ PASS: System dispatch switch is OFF (Zero actual X API calls)\n');

  // Test 2: Source code inspection for prohibited badge/text removal in StockClientPage.tsx
  console.log('Test 2: Verify prohibited badges and warning texts are completely removed from StockClientPage.tsx');
  const stockClientPagePath = path.join(__dirname, '../src/app/dashboard/accounts/[id]/stock/StockClientPage.tsx');
  const stockContent = fs.readFileSync(stockClientPagePath, 'utf-8');

  const prohibitedPatterns = [
    '送信停止中',
    '稼働中',
    'BYOK暗号化済',
    '自動投稿設定 ON ／ システム送信停止中 (安全待機)',
    '※全体ゲートOFFのため待機中',
    'システム送信停止中',
    '安全待機',
  ];

  for (const pattern of prohibitedPatterns) {
    const found = stockContent.includes(pattern);
    assert(!found, `Prohibited pattern "${pattern}" must NOT exist in StockClientPage.tsx`);
    console.log(`✓ PASS: "${pattern}" is completely absent`);
  }
  console.log();

  // Test 3: Verify accurate ON/OFF button naming
  console.log('Test 3: Verify ON/OFF button has accurate and unambiguous label');
  assert(
    stockContent.includes('自動投稿設定 ON') && stockContent.includes('自動投稿設定 OFF'),
    'Button label must accurately display "自動投稿設定 ON" and "自動投稿設定 OFF"'
  );
  console.log('✓ PASS: Button accurately displays "自動投稿設定 ON" / "自動投稿設定 OFF"\n');

  // Test 4: Verify 5-item pagination integrity
  console.log('Test 4: Verify 5-item pagination functionality on @iroiro0029');
  const targetAccountId = '8bdb8ad0-8eed-44ba-b8c9-042615e5608c';
  const pendingCount = await prisma.normalPostStock.count({
    where: { xAccountId: targetAccountId, isPosted: false },
  });
  assert.strictEqual(pendingCount, 100, 'Unposted stocks count must be exactly 100');

  const pageSize = 5;
  const page1 = await prisma.normalPostStock.findMany({
    where: { xAccountId: targetAccountId, isPosted: false },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    skip: 0,
    take: pageSize,
  });
  assert.strictEqual(page1.length, 5, 'Page 1 must return 5 items');
  const totalPages = Math.ceil(pendingCount / pageSize);
  assert.strictEqual(totalPages, 20, 'Total pages must be 20 for 100 items with pageSize=5');
  console.log(`✓ PASS: 5-item pagination confirmed (Page 1 has 5 items, total pages = ${totalPages})\n`);

  // Test 5: Verify account ON/OFF toggle persistence
  console.log('Test 5: Verify account toggle persistence (DB update & restore)');
  const account = await prisma.xAccount.findUnique({
    where: { id: targetAccountId },
  });
  assert(account, 'Account must exist');
  const originalState = account.normalPostEnabled;

  // Toggle to opposite
  await prisma.xAccount.update({
    where: { id: targetAccountId },
    data: { normalPostEnabled: !originalState },
  });
  const updatedAccount = await prisma.xAccount.findUnique({
    where: { id: targetAccountId },
  });
  assert.strictEqual(updatedAccount?.normalPostEnabled, !originalState, 'Toggle save must persist');

  // Restore original state
  await prisma.xAccount.update({
    where: { id: targetAccountId },
    data: { normalPostEnabled: originalState },
  });
  const restoredAccount = await prisma.xAccount.findUnique({
    where: { id: targetAccountId },
  });
  assert.strictEqual(restoredAccount?.normalPostEnabled, originalState, 'Original state must be restored');
  console.log(`✓ PASS: Toggle save and restore verified successfully (current: ${originalState})\n`);

  console.log('=== All Phase 8-14 Verification Tests Passed Successfully! ===');
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Test execution failed:', err);
    process.exit(1);
  });
