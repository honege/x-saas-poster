import * as fs from 'fs';
import * as path from 'path';
import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import { prisma } from '../src/lib/prisma';

async function main() {
  console.log('=== [Phase 8-17 Additional] Restoring 2 Mock-Consumed Stocks ===\n');

  const targetStockIds = [
    'acb5cb52-a55d-4534-ae61-00867c8999bf',
    '103b8f67-8b6b-4753-9be3-8b2bc18000a5',
  ];

  // 1. Fetch and backup target stocks
  console.log('Step 1: Backup current state of target stocks');
  const stocksToRestore = await prisma.normalPostStock.findMany({
    where: { id: { in: targetStockIds } },
  });

  if (stocksToRestore.length !== 2) {
    throw new Error(`Expected 2 stocks, found ${stocksToRestore.length}`);
  }

  const backupPath = path.join(__dirname, `backup_stocks_restore_phase8_17_${Date.now()}.json`);
  fs.writeFileSync(backupPath, JSON.stringify(stocksToRestore, null, 2), 'utf-8');
  console.log(`✓ Backed up 2 stocks to: ${backupPath}\n`);

  // 2. Re-confirm PostLogs have mock_tw_
  console.log('Step 2: Confirm associated PostLogs have mock_tw_ IDs');
  const mockLogs = await prisma.postLog.findMany({
    where: {
      newPostId: {
        in: ['mock_tw_1794906821919_4087', 'mock_tw_1794920922698_4409'],
      },
    },
  });
  console.log(`Found ${mockLogs.length} mock PostLogs:`);
  for (const log of mockLogs) {
    console.log(`  - PostLog ID: ${log.id}, newPostId: ${log.newPostId}, createdAt: ${log.createdAt.toISOString()}`);
  }
  if (mockLogs.length !== 2) {
    throw new Error(`Expected 2 mock PostLogs, found ${mockLogs.length}`);
  }
  console.log('✓ Confirmed both PostLogs have mock_tw_ identifiers\n');

  // 3. Update target 2 stocks to isPosted=false
  console.log('Step 3: Updating target stocks isPosted to false');
  for (const stock of stocksToRestore) {
    const updated = await prisma.normalPostStock.update({
      where: { id: stock.id },
      data: { isPosted: false },
    });
    console.log(`✓ Updated stock ${updated.id}: isPosted=${updated.isPosted}, content="${updated.content.slice(0, 30)}..."`);
  }
  console.log();

  // 4. Verify account stock counts for @iroiro0029
  console.log('Step 4: Verify stock counts for @iroiro0029');
  const account = await prisma.xAccount.findFirst({
    where: { handle: { contains: 'iroiro0029' } },
  });
  if (!account) throw new Error('Account @iroiro0029 not found');

  const unpostedCount = await prisma.normalPostStock.count({
    where: { xAccountId: account.id, isPosted: false },
  });
  const postedCount = await prisma.normalPostStock.count({
    where: { xAccountId: account.id, isPosted: true },
  });

  console.log(`Unposted stocks: ${unpostedCount} (Expected: 100)`);
  console.log(`Posted stocks: ${postedCount} (Expected: 1)`);

  if (unpostedCount !== 100 || postedCount !== 1) {
    throw new Error(`Stock count mismatch! unposted=${unpostedCount}, posted=${postedCount}`);
  }
  console.log('✓ PASS: Counts match exactly: 100 unposted / 1 posted\n');

  // Verify the 1 remaining posted stock is the real historical one
  const remainingPosted = await prisma.normalPostStock.findFirst({
    where: { xAccountId: account.id, isPosted: true },
  });
  console.log(`The 1 remaining posted stock is: ID=${remainingPosted?.id}, content="${remainingPosted?.content.slice(0, 30)}..."`);
  if (remainingPosted?.id !== 'ea810f43-0903-4d30-b027-9fe5b1cbc412') {
    throw new Error('Remaining posted stock ID mismatch');
  }
  console.log('✓ Confirmed 1 posted stock is the genuine Phase 8-7 post\n');

  // 5. Verify all accounts remain normalPostEnabled=false
  console.log('Step 5: Verify all accounts normalPostEnabled=false');
  const allAccounts = await prisma.xAccount.findMany();
  for (const acc of allAccounts) {
    console.log(`- ${acc.handle}: normalPostEnabled=${acc.normalPostEnabled}`);
    if (acc.normalPostEnabled !== false) {
      throw new Error(`Account ${acc.handle} is not false!`);
    }
  }
  console.log('✓ PASS: All accounts strictly locked to normalPostEnabled=false\n');

  console.log('=== Recovery Completed Successfully! ===');
}

main()
  .catch((err) => {
    console.error('Recovery failed:', err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
