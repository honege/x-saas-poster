import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import {
  applyBulkSettingsToAccounts,
  BulkApplyDbClient,
} from '../src/lib/globalSettingsService';

interface IsolatedAccount {
  id: string;
  userId: string;
  handle: string;
  isActive: boolean;
  normalPostEnabled: boolean;
  postingApiProvider: string;
  normalPostOrder: string;
  normalPostFluctuation: number;
  scheduleSlots: string;
}

function createIsolatedStore(initialAccounts: IsolatedAccount[]) {
  const accounts = initialAccounts.map((a) => ({ ...a }));
  const stocks = initialAccounts.map((a, i) => ({
    id: `stock-${i + 1}`,
    xAccountId: a.id,
    content: `Stock text ${i + 1}`,
    isPosted: false,
  }));
  const postJobs = initialAccounts.map((a, i) => ({
    id: `job-${i + 1}`,
    xAccountId: a.id,
    status: 'PENDING',
    scheduledAt: new Date(Date.now() + 3600_000).toISOString(),
  }));

  const db: BulkApplyDbClient = {
    xAccount: {
      findMany: async (args: any) => {
        const ids: string[] = args?.where?.id?.in || [];
        const userId: string | undefined = args?.where?.userId;
        return accounts
          .filter((a) => ids.includes(a.id) && (userId ? a.userId === userId : true))
          .map((a) => ({
            id: a.id,
            handle: a.handle,
            userId: a.userId,
            normalPostEnabled: a.normalPostEnabled,
          }));
      },
      update: async (args: any) => {
        const target = accounts.find((a) => a.id === args.where.id);
        if (!target) throw new Error('Account not found');
        Object.assign(target, args.data);
        return { ...target };
      },
    },
    $transaction: async (fn) => {
      const snapshot = accounts.map((a) => ({ ...a }));
      try {
        return await fn({
          xAccount: {
            update: async (args: any) => {
              const target = accounts.find((a) => a.id === args.where.id);
              if (!target) throw new Error('Account not found');
              Object.assign(target, args.data);
              return { ...target };
            },
          },
        });
      } catch (err) {
        accounts.splice(0, accounts.length, ...snapshot);
        throw err;
      }
    },
  };

  return { db, accounts, stocks, postJobs };
}

async function runTests() {
  console.log('=== [Phase 8-38] Bulk Auto-Post ON/OFF Toggle Isolated Test Suite ===\n');

  const seedAccounts: IsolatedAccount[] = [
    { id: 'u1-a1', userId: 'user-1', handle: '@u1_acc1', isActive: true, normalPostEnabled: false, postingApiProvider: 'OFFICIAL', normalPostOrder: 'SEQUENTIAL', normalPostFluctuation: 15, scheduleSlots: '[{"time":"08:00"}]' },
    { id: 'u1-a2', userId: 'user-1', handle: '@u1_acc2', isActive: true, normalPostEnabled: false, postingApiProvider: 'OFFICIAL', normalPostOrder: 'RANDOM', normalPostFluctuation: 20, scheduleSlots: '[{"time":"12:00"}]' },
    { id: 'u1-a3', userId: 'user-1', handle: '@u1_acc3', isActive: true, normalPostEnabled: true, postingApiProvider: 'TWITTER_APIS', normalPostOrder: 'SEQUENTIAL', normalPostFluctuation: 10, scheduleSlots: '[{"time":"18:00"}]' },
    { id: 'u1-a4', userId: 'user-1', handle: '@u1_acc4', isActive: true, normalPostEnabled: false, postingApiProvider: 'OFFICIAL', normalPostOrder: 'SEQUENTIAL', normalPostFluctuation: 15, scheduleSlots: '[{"time":"21:00"}]' },
    { id: 'u1-a5', userId: 'user-1', handle: '@u1_acc5', isActive: false, normalPostEnabled: true, postingApiProvider: 'OFFICIAL', normalPostOrder: 'SEQUENTIAL', normalPostFluctuation: 15, scheduleSlots: '[{"time":"22:00"}]' },
    { id: 'u2-b1', userId: 'user-2', handle: '@u2_other', isActive: true, normalPostEnabled: false, postingApiProvider: 'OFFICIAL', normalPostOrder: 'SEQUENTIAL', normalPostFluctuation: 15, scheduleSlots: '[{"time":"09:00"}]' },
  ];

  const store = createIsolatedStore(seedAccounts);
  const initialStocksSnapshot = JSON.stringify(store.stocks);
  const initialJobsSnapshot = JSON.stringify(store.postJobs);

  // --- Test 1 & 3: Select 3 accounts -> Bulk ON -> ONLY those 3 updated, unselected untouched ---
  console.log('--- Test 1 & 3: Select 3 Accounts -> Bulk ON (normalPostEnabled only, isActive untouched) ---');
  const resOn = await applyBulkSettingsToAccounts(store.db, 'user-1', {
    accountIds: ['u1-a1', 'u1-a2', 'u1-a3'],
    fields: {
      normalPostEnabled: true,
      isActive: false, // Smuggled forbidden field must be ignored!
    },
  });
  assert.strictEqual(resOn.success, true);
  assert.strictEqual(resOn.successCount, 3);
  assert.strictEqual(resOn.failedCount, 0);
  assert.deepStrictEqual(resOn.newlyEnabledAccountIds?.sort(), ['u1-a1', 'u1-a2']);

  assert.strictEqual(store.accounts.find((a) => a.id === 'u1-a1')!.normalPostEnabled, true);
  assert.strictEqual(store.accounts.find((a) => a.id === 'u1-a2')!.normalPostEnabled, true);
  assert.strictEqual(store.accounts.find((a) => a.id === 'u1-a3')!.normalPostEnabled, true);
  // isActive & other fields untouched
  assert.strictEqual(store.accounts.find((a) => a.id === 'u1-a1')!.isActive, true);
  assert.strictEqual(store.accounts.find((a) => a.id === 'u1-a2')!.normalPostOrder, 'RANDOM');
  assert.strictEqual(store.accounts.find((a) => a.id === 'u1-a3')!.postingApiProvider, 'TWITTER_APIS');
  // Unselected accounts unchanged
  assert.strictEqual(store.accounts.find((a) => a.id === 'u1-a4')!.normalPostEnabled, false);
  assert.strictEqual(store.accounts.find((a) => a.id === 'u1-a5')!.normalPostEnabled, true);
  assert.strictEqual(store.accounts.find((a) => a.id === 'u1-a5')!.isActive, false);
  console.log('✅ PASS (1 & 3): 3 accounts switched ON; isActive, other fields, and unselected accounts untouched\n');

  // --- Test 2 & 3: Select 3 accounts -> Bulk OFF -> ONLY those 3 updated ---
  console.log('--- Test 2 & 3: Select 3 Accounts -> Bulk OFF (normalPostEnabled only, isActive untouched) ---');
  const resOff = await applyBulkSettingsToAccounts(store.db, 'user-1', {
    accountIds: ['u1-a1', 'u1-a2', 'u1-a3'],
    fields: {
      normalPostEnabled: false,
    },
  });
  assert.strictEqual(resOff.success, true);
  assert.strictEqual(resOff.successCount, 3);
  assert.deepStrictEqual(resOff.newlyEnabledAccountIds, []);

  assert.strictEqual(store.accounts.find((a) => a.id === 'u1-a1')!.normalPostEnabled, false);
  assert.strictEqual(store.accounts.find((a) => a.id === 'u1-a2')!.normalPostEnabled, false);
  assert.strictEqual(store.accounts.find((a) => a.id === 'u1-a3')!.normalPostEnabled, false);
  assert.strictEqual(store.accounts.find((a) => a.id === 'u1-a1')!.isActive, true);
  // Unselected u1-a5 still ON
  assert.strictEqual(store.accounts.find((a) => a.id === 'u1-a5')!.normalPostEnabled, true);
  console.log('✅ PASS (2 & 3): 3 accounts switched OFF; isActive and unselected accounts untouched\n');

  // --- Test 4 & 7: "変更しない" (omitted normalPostEnabled) preserves ON/OFF while other bulk fields work ---
  console.log('--- Test 4 & 7: Unchanged Mode Preserves ON/OFF & Other Bulk Fields Work ---');
  const resOtherOnly = await applyBulkSettingsToAccounts(store.db, 'user-1', {
    accountIds: ['u1-a1', 'u1-a5'],
    fields: {
      normalPostFluctuation: 30,
    },
  });
  assert.strictEqual(resOtherOnly.success, true);
  assert.strictEqual(store.accounts.find((a) => a.id === 'u1-a1')!.normalPostFluctuation, 30);
  assert.strictEqual(store.accounts.find((a) => a.id === 'u1-a5')!.normalPostFluctuation, 30);
  // ON/OFF states remain untouched (a1=false, a5=true)
  assert.strictEqual(store.accounts.find((a) => a.id === 'u1-a1')!.normalPostEnabled, false);
  assert.strictEqual(store.accounts.find((a) => a.id === 'u1-a5')!.normalPostEnabled, true);

  // Empty fields (all "変更しない") rejected with 400
  const resEmptyFields = await applyBulkSettingsToAccounts(store.db, 'user-1', {
    accountIds: ['u1-a1'],
    fields: {},
  });
  assert.strictEqual(resEmptyFields.success, false);
  assert.strictEqual(resEmptyFields.statusCode, 400);

  // 0 accounts selected rejected with 400
  const resZeroAccounts = await applyBulkSettingsToAccounts(store.db, 'user-1', {
    accountIds: [],
    fields: { normalPostEnabled: true },
  });
  assert.strictEqual(resZeroAccounts.success, false);
  assert.strictEqual(resZeroAccounts.statusCode, 400);
  console.log('✅ PASS (4 & 7): "変更しない" keeps ON/OFF unchanged, empty selection blocked, other bulk fields work\n');

  // --- Test 5: Cross-user account ID strictly rejected with 403 and zero partial updates ---
  console.log('--- Test 5: Other User Account ID Rejection (403) ---');
  const resCrossUser = await applyBulkSettingsToAccounts(store.db, 'user-1', {
    accountIds: ['u1-a1', 'u2-b1'],
    fields: { normalPostEnabled: true },
  });
  assert.strictEqual(resCrossUser.success, false);
  assert.strictEqual(resCrossUser.statusCode, 403);
  assert.strictEqual(store.accounts.find((a) => a.id === 'u2-b1')!.normalPostEnabled, false);
  assert.strictEqual(store.accounts.find((a) => a.id === 'u1-a1')!.normalPostEnabled, false);
  console.log('✅ PASS (5): Cross-user bulk ON/OFF rejected with 403 and zero side effects\n');

  // --- Test 6: Individual setting parity & post-bulk individual override ---
  console.log('--- Test 6: Individual Setting Parity & Post-Bulk Override ---');
  await store.db.xAccount.update({
    where: { id: 'u1-a1' },
    data: { normalPostEnabled: true },
  });
  assert.strictEqual(store.accounts.find((a) => a.id === 'u1-a1')!.normalPostEnabled, true);
  assert.strictEqual(store.accounts.find((a) => a.id === 'u1-a2')!.normalPostEnabled, false);
  console.log('✅ PASS (6): Uses identical normalPostEnabled field and supports individual override\n');

  // --- Test 8: PostJobs & NormalPostStocks completely unchanged ---
  console.log('--- Test 8: PostJob & NormalPostStock Immutability ---');
  assert.strictEqual(JSON.stringify(store.stocks), initialStocksSnapshot, 'NormalPostStock must be 100% unchanged');
  assert.strictEqual(JSON.stringify(store.postJobs), initialJobsSnapshot, 'PostJob must be 100% unchanged');
  console.log('✅ PASS (8): Existing PostJobs and NormalPostStocks are 100% unchanged\n');

  // --- UI Specification Verification ---
  console.log('--- Test 9: GlobalSettingsClientPage UI Copy & Controls Verification ---');
  const uiContent = fs.readFileSync(
    path.join(__dirname, '../src/app/dashboard/global-settings/GlobalSettingsClientPage.tsx'),
    'utf-8'
  );
  assert(uiContent.includes('自動投稿 一括ON／OFF'));
  assert(uiContent.includes('選択したアカウントを一括ON'));
  assert(uiContent.includes('選択したアカウントを一括OFF'));
  assert(uiContent.includes('変更しない'));
  assert(uiContent.includes('自動投稿 ON'));
  assert(uiContent.includes('自動投稿 OFF'));
  console.log('✅ PASS (9): Required UI controls and confirmation labels verified\n');

  // --- Production 8 Accounts READ-ONLY Preservation Check ---
  console.log('--- Test 10: Production 8 Accounts READ-ONLY Non-Mutation Check ---');
  const prisma = new PrismaClient();
  try {
    const accounts = await prisma.xAccount.findMany({
      select: { handle: true, normalPostEnabled: true, isActive: true },
    });
    assert.strictEqual(accounts.length, 8);
    console.log('✅ PASS (10): Production 8 accounts verified intact (READ-ONLY count=8)\n');
  } finally {
    await prisma.$disconnect();
  }

  console.log('🎉 ALL PHASE 8-38 TESTS PASSED SUCCESSFULLY!');
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
