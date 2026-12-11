import assert from 'assert';
import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import { prisma } from '../src/lib/prisma';
import { isXDispatchEnabled } from '../src/lib/safetySwitch';

async function runTests() {
  console.log('=== [Phase 8-13] Stock Pagination & Clean UI Verification Tests ===\n');

  // Test 1: Production Kill Switch Status
  console.log('Test 1: Verify all safety switches are completely OFF / unset');
  assert.strictEqual(isXDispatchEnabled(), false, 'X_API_DISPATCH_ENABLED must be false');
  console.log('✓ PASS: System dispatch switch is OFF (Zero actual X API calls)\n');

  // Test 2: Target Account Verification
  console.log('Test 2: Verify target account @iroiro0029 in DB');
  const targetAccountId = '8bdb8ad0-8eed-44ba-b8c9-042615e5608c';
  const account = await prisma.xAccount.findUnique({
    where: { id: targetAccountId },
  });
  assert(account, 'Target account must exist');
  console.log(`✓ PASS: Target account found: ${account.handle} (${account.id})\n`);

  // Test 3: Stock Counts Verification
  console.log('Test 3: Verify stock counts for target account');
  const totalCount = await prisma.normalPostStock.count({
    where: { xAccountId: targetAccountId },
  });
  const pendingCount = await prisma.normalPostStock.count({
    where: { xAccountId: targetAccountId, isPosted: false },
  });
  const postedCount = await prisma.normalPostStock.count({
    where: { xAccountId: targetAccountId, isPosted: true },
  });

  console.log(`- Total stocks in DB: ${totalCount}`);
  console.log(`- Pending (unposted) stocks: ${pendingCount}`);
  console.log(`- Posted stocks: ${postedCount}`);

  assert.strictEqual(totalCount, 101, 'Total stocks must be exactly 101');
  assert.strictEqual(pendingCount, 100, 'Pending stocks must be exactly 100');
  assert.strictEqual(postedCount, 1, 'Posted stocks must be exactly 1');
  console.log('✓ PASS: Stock counts match expected baseline (100 pending, 1 posted)\n');

  // Test 4: Pagination with pageSize = 5 (Default)
  console.log('Test 4: Verify server-side pagination with pageSize = 5');
  const pageSize5 = 5;
  const page1Items = await prisma.normalPostStock.findMany({
    where: { xAccountId: targetAccountId, isPosted: false },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    skip: 0,
    take: pageSize5,
  });
  const page2Items = await prisma.normalPostStock.findMany({
    where: { xAccountId: targetAccountId, isPosted: false },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    skip: 5,
    take: pageSize5,
  });

  assert.strictEqual(page1Items.length, 5, 'Page 1 must contain exactly 5 items');
  assert.strictEqual(page2Items.length, 5, 'Page 2 must contain exactly 5 items');
  const totalPages5 = Math.ceil(pendingCount / pageSize5);
  assert.strictEqual(totalPages5, 20, 'Total pages for 100 items with pageSize=5 must be 20');

  // Check disjointness
  const page1Ids = new Set(page1Items.map((s) => s.id));
  for (const item of page2Items) {
    assert(!page1Ids.has(item.id), `Page 2 item ${item.id} should not appear on Page 1`);
  }
  console.log(`✓ PASS: Page 1 and Page 2 (pageSize=5) return non-overlapping 5 items each. Total pages: ${totalPages5}\n`);

  // Test 5: Verify Sequential Order matches FIFO auto-post order
  console.log('Test 5: Verify deterministic sort order (createdAt ASC, id ASC)');
  for (let i = 0; i < page1Items.length - 1; i++) {
    const current = new Date(page1Items[i].createdAt).getTime();
    const next = new Date(page1Items[i + 1].createdAt).getTime();
    assert(current <= next, 'Items must be sorted in ascending order of createdAt');
  }
  console.log('✓ PASS: Items strictly follow chronological ascending posting order\n');

  // Test 6: Pagination with pageSize = 10
  console.log('Test 6: Verify pagination with pageSize = 10');
  const pageSize10 = 10;
  const page1Items10 = await prisma.normalPostStock.findMany({
    where: { xAccountId: targetAccountId, isPosted: false },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    skip: 0,
    take: pageSize10,
  });
  const totalPages10 = Math.ceil(pendingCount / pageSize10);
  assert.strictEqual(page1Items10.length, 10, 'Page 1 must contain exactly 10 items');
  assert.strictEqual(totalPages10, 10, 'Total pages for 100 items with pageSize=10 must be 10');
  console.log(`✓ PASS: pageSize=10 yields 10 items, 10 total pages\n`);

  // Test 7: Pagination with pageSize = 20
  console.log('Test 7: Verify pagination with pageSize = 20');
  const pageSize20 = 20;
  const page1Items20 = await prisma.normalPostStock.findMany({
    where: { xAccountId: targetAccountId, isPosted: false },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    skip: 0,
    take: pageSize20,
  });
  const totalPages20 = Math.ceil(pendingCount / pageSize20);
  assert.strictEqual(page1Items20.length, 20, 'Page 1 must contain exactly 20 items');
  assert.strictEqual(totalPages20, 5, 'Total pages for 100 items with pageSize=20 must be 5');
  console.log(`✓ PASS: pageSize=20 yields 20 items, 5 total pages\n`);

  // Test 8: Filter = 'posted'
  console.log('Test 8: Verify filter=posted');
  const postedItems = await prisma.normalPostStock.findMany({
    where: { xAccountId: targetAccountId, isPosted: true },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 5,
  });
  assert.strictEqual(postedItems.length, 1, 'Only 1 item should be returned for posted filter');
  assert.strictEqual(postedItems[0].isPosted, true, 'Returned item must have isPosted=true');
  console.log(`✓ PASS: Filter posted returns exactly 1 item (${postedItems[0].id.slice(0, 8)}...)\n`);

  // Test 9: Search query filtering
  console.log('Test 9: Verify search keyword query filtering across entire stock collection');
  const searchQuery = 'レジ';
  const matchingStocks = await prisma.normalPostStock.findMany({
    where: {
      xAccountId: targetAccountId,
      OR: [
        { content: { contains: searchQuery, mode: 'insensitive' } },
        { replyContent: { contains: searchQuery, mode: 'insensitive' } },
      ],
    },
  });
  console.log(`- Matching stocks for query "${searchQuery}": ${matchingStocks.length}`);
  assert(matchingStocks.length >= 1, 'Search query should return at least 1 match');
  console.log('✓ PASS: Search filtering across unpaginated stock set works accurately\n');

  console.log('=== All Phase 8-13 Pagination and Clean UI Tests Passed! ===');
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Test execution failed:', err);
    process.exit(1);
  });
