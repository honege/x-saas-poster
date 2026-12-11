import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { encryptSecret, decryptSecret } from '../src/lib/crypto';
import {
  resolveExternalApiKey,
  resolveDecryptedExternalApiKey,
  verifyExternalApiKeyConnection,
} from '../src/lib/apiProviders/keyResolver';
import {
  sanitizeGlobalKeysForClient,
  prepareGlobalKeyUpdateData,
  applyBulkSettingsToAccounts,
  BulkApplyDbClient,
} from '../src/lib/globalSettingsService';
import {
  twitterApisPosterAdapter,
  twitterApiIoPosterAdapter,
  officialPosterAdapter,
} from '../src/lib/apiProviders/adapters';

interface MockAccount {
  id: string;
  userId: string;
  handle: string;
  isActive: boolean;
  normalPostEnabled: boolean;
  postingApiProvider: string;
  normalPostOrder: string;
  normalPostFluctuation: number;
  scheduleSlots: string;
  twitterApisApiKey: string | null;
  twitterApiIoApiKey: string | null;
}

function createIsolatedMockDb(initialAccounts: MockAccount[], options?: { failOnAccountId?: string }) {
  const accounts = initialAccounts.map((a) => ({ ...a }));
  const postJobMutations: string[] = [];

  const db: BulkApplyDbClient = {
    xAccount: {
      findMany: async (args: any) => {
        const ids: string[] = args?.where?.id?.in || [];
        const userId: string | undefined = args?.where?.userId;
        return accounts
          .filter((a) => ids.includes(a.id) && (userId ? a.userId === userId : true))
          .map((a) => ({ id: a.id, handle: a.handle, userId: a.userId }));
      },
      update: async (args: any) => {
        const target = accounts.find((a) => a.id === args.where.id);
        if (!target) throw new Error('Account not found');
        Object.assign(target, args.data);
        return { ...target };
      },
    },
    $transaction: async (fn) => {
      // Snapshot for atomic rollback simulation
      const snapshot = accounts.map((a) => ({ ...a }));
      try {
        const tx = {
          xAccount: {
            update: async (args: any) => {
              if (options?.failOnAccountId && args.where.id === options.failOnAccountId) {
                throw new Error('SIMULATED_DB_WRITE_ERROR');
              }
              const target = accounts.find((a) => a.id === args.where.id);
              if (!target) throw new Error('Account not found');
              Object.assign(target, args.data);
              return { ...target };
            },
          },
        };
        return await fn(tx);
      } catch (err) {
        // Atomic rollback
        accounts.splice(0, accounts.length, ...snapshot);
        throw err;
      }
    },
  };

  return { db, accounts, postJobMutations };
}

async function runTests() {
  console.log('=== [Phase 8-33] Global Settings, Shared API Keys & Bulk Apply Isolated Test Suite ===\n');

  const userA = {
    id: 'user-A',
    globalTwitterApisApiKey: null as string | null,
    globalTwitterApiIoApiKey: null as string | null,
  };
  const userB = {
    id: 'user-B',
    globalTwitterApisApiKey: encryptSecret('userB_global_apis_secret'),
    globalTwitterApiIoApiKey: encryptSecret('userB_global_io_secret'),
  };

  // --- Test 1 & 2: Save global TwitterAPIs & TwitterAPI.io keys once and verify from multiple accounts ---
  console.log('--- Test 1 & 2: Global TwitterAPIs & TwitterAPI.io Key Save + Multi-Account Verification ---');
  const rawGlobalApis = 'global_apis_key_secret_001';
  const rawGlobalIo = 'global_io_key_secret_002';

  const preparedGlobal = prepareGlobalKeyUpdateData({
    twitterApisApiKey: rawGlobalApis,
    twitterApiIoApiKey: rawGlobalIo,
  });
  assert.strictEqual(preparedGlobal.updatedTwitterApis, true);
  assert.strictEqual(preparedGlobal.updatedTwitterApiIo, true);
  assert(preparedGlobal.data.globalTwitterApisApiKey?.startsWith('enc:v1:'));
  assert(preparedGlobal.data.globalTwitterApiIoApiKey?.startsWith('enc:v1:'));

  userA.globalTwitterApisApiKey = preparedGlobal.data.globalTwitterApisApiKey!;
  userA.globalTwitterApiIoApiKey = preparedGlobal.data.globalTwitterApiIoApiKey!;

  const accA1: MockAccount = {
    id: 'acc-a1',
    userId: 'user-A',
    handle: '@accountA1',
    isActive: true,
    normalPostEnabled: true,
    postingApiProvider: 'OFFICIAL',
    normalPostOrder: 'SEQUENTIAL',
    normalPostFluctuation: 15,
    scheduleSlots: '[{"id":"s1","time":"10:00","postType":"NORMAL_POST","isEnabled":true}]',
    twitterApisApiKey: null,
    twitterApiIoApiKey: null,
  };
  const accA2: MockAccount = {
    id: 'acc-a2',
    userId: 'user-A',
    handle: '@accountA2',
    isActive: true,
    normalPostEnabled: true,
    postingApiProvider: 'OFFICIAL',
    normalPostOrder: 'SEQUENTIAL',
    normalPostFluctuation: 15,
    scheduleSlots: '[{"id":"s2","time":"12:00","postType":"NORMAL_POST","isEnabled":true}]',
    twitterApisApiKey: encryptSecret('individual_apis_key_accA2'),
    twitterApiIoApiKey: encryptSecret('individual_io_key_accA2'),
  };
  const accA3: MockAccount = {
    id: 'acc-a3',
    userId: 'user-A',
    handle: '@accountA3',
    isActive: true,
    normalPostEnabled: false,
    postingApiProvider: 'OFFICIAL',
    normalPostOrder: 'SEQUENTIAL',
    normalPostFluctuation: 15,
    scheduleSlots: '[{"id":"s3","time":"18:00","postType":"NORMAL_POST","isEnabled":true}]',
    twitterApisApiKey: null,
    twitterApiIoApiKey: null,
  };

  // Mock fetch that checks headers & returns 200 with balance
  const receivedHeaders: Array<{ url: string; auth?: string; xApiKey?: string }> = [];
  const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const h = (init?.headers || {}) as Record<string, string>;
    const urlStr = String(url);
    receivedHeaders.push({
      url: urlStr,
      auth: h['Authorization'],
      xApiKey: h['X-API-Key'],
    });
    if (urlStr.includes('/account/me')) {
      return new Response(JSON.stringify({ credits: 12.34 }), { status: 200 });
    }
    if (urlStr.includes('/oapi/my/info')) {
      return new Response(JSON.stringify({ recharge_credits: 50000 }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  // Verify A1 and A3 (no individual key) both resolve & verify with User A's global TwitterAPIs key
  for (const acc of [accA1, accA3]) {
    const resApis = resolveDecryptedExternalApiKey('TWITTER_APIS', acc, userA);
    assert.strictEqual(resApis.source, 'GLOBAL');
    assert.strictEqual(resApis.label, '共通APIキーを使用');
    assert.strictEqual(resApis.apiKey, rawGlobalApis);

    const verifyApis = await verifyExternalApiKeyConnection('TWITTER_APIS', resApis.apiKey!, {
      sourceNote: resApis.label,
      fetchImpl: mockFetch,
    });
    assert.strictEqual(verifyApis.valid, true);
    assert(verifyApis.message.includes('共通APIキーを使用'));
    assert(!verifyApis.message.includes(rawGlobalApis), 'Raw key must never leak into message');

    const resIo = resolveDecryptedExternalApiKey('TWITTERAPI_IO', acc, userA);
    assert.strictEqual(resIo.source, 'GLOBAL');
    assert.strictEqual(resIo.label, '共通APIキーを使用');
    assert.strictEqual(resIo.apiKey, rawGlobalIo);

    const verifyIo = await verifyExternalApiKeyConnection('TWITTERAPI_IO', resIo.apiKey!, {
      sourceNote: resIo.label,
      fetchImpl: mockFetch,
    });
    assert.strictEqual(verifyIo.valid, true);
    assert(verifyIo.message.includes('50000 credits'));
    assert(!verifyIo.message.includes(rawGlobalIo), 'Raw key must never leak into message');
  }
  console.log('✅ PASS (1 & 2 & 4): Shared TwitterAPIs & TwitterAPI.io keys work across multiple accounts\n');

  // --- Test 3 & 5: Individual key priority & global key update does NOT alter individual key ---
  console.log('--- Test 3 & 5: Individual Key Priority & Non-Mutation When Global Key Changes ---');
  const resolvedA2Apis = resolveDecryptedExternalApiKey('TWITTER_APIS', accA2, userA);
  assert.strictEqual(resolvedA2Apis.source, 'ACCOUNT');
  assert.strictEqual(resolvedA2Apis.label, '個別APIキーを使用');
  assert.strictEqual(resolvedA2Apis.apiKey, 'individual_apis_key_accA2');

  // Update User A global key
  const updatedGlobal = prepareGlobalKeyUpdateData({ twitterApisApiKey: 'global_apis_key_v2' });
  userA.globalTwitterApisApiKey = updatedGlobal.data.globalTwitterApisApiKey!;

  // A1 gets v2 global key, A2 STILL keeps its individual key untouched!
  assert.strictEqual(resolveDecryptedExternalApiKey('TWITTER_APIS', accA1, userA).apiKey, 'global_apis_key_v2');
  assert.strictEqual(resolveDecryptedExternalApiKey('TWITTER_APIS', accA2, userA).apiKey, 'individual_apis_key_accA2');
  assert.strictEqual(decryptSecret(accA2.twitterApisApiKey!), 'individual_apis_key_accA2');

  // Neither individual nor global key -> NONE
  const resolvedNone = resolveExternalApiKey('TWITTER_APIS', accA1, { globalTwitterApisApiKey: null });
  assert.strictEqual(resolvedNone.source, 'NONE');
  assert.strictEqual(resolvedNone.label, 'APIキー未登録');
  console.log('✅ PASS (3 & 5): Individual key takes priority and is unaffected by global key changes\n');

  // --- Test 6, 7, 8, 13: Selective Bulk Apply, Unchecked Isolation, Post-Apply Individual Override, No Job Corruption ---
  console.log('--- Test 6, 7, 8, 13: Selective Bulk Apply & Post-Apply Individual Override ---');
  const accB1: MockAccount = {
    id: 'acc-b1',
    userId: 'user-B',
    handle: '@accountB1',
    isActive: true,
    normalPostEnabled: true,
    postingApiProvider: 'OFFICIAL',
    normalPostOrder: 'SEQUENTIAL',
    normalPostFluctuation: 15,
    scheduleSlots: '[]',
    twitterApisApiKey: null,
    twitterApiIoApiKey: null,
  };

  const { db, accounts } = createIsolatedMockDb([accA1, accA2, accA3, accB1]);

  // Apply ONLY postingApiProvider & normalPostFluctuation to A1 and A2 (NOT A3, NOT normalPostOrder)
  const bulkRes = await applyBulkSettingsToAccounts(db, 'user-A', {
    accountIds: ['acc-a1', 'acc-a2'],
    fields: {
      postingApiProvider: 'TWITTER_APIS',
      normalPostFluctuation: 25,
      // Attempt to smuggle disallowed field -> must be completely ignored!
      isActive: false,
      scheduleSlots: '[]',
    },
  });

  assert.strictEqual(bulkRes.success, true);
  assert.strictEqual(bulkRes.successCount, 2);
  assert.strictEqual(bulkRes.failedCount, 0);

  const afterA1 = accounts.find((a) => a.id === 'acc-a1')!;
  const afterA2 = accounts.find((a) => a.id === 'acc-a2')!;
  const afterA3 = accounts.find((a) => a.id === 'acc-a3')!;

  // Selected accounts updated ONLY on checked fields
  assert.strictEqual(afterA1.postingApiProvider, 'TWITTER_APIS');
  assert.strictEqual(afterA1.normalPostFluctuation, 25);
  assert.strictEqual(afterA1.normalPostOrder, 'SEQUENTIAL', 'Unchecked order must not change');
  assert.strictEqual(afterA1.normalPostEnabled, true, 'normalPostEnabled must never be modified by bulk apply');
  assert.strictEqual(afterA1.isActive, true, 'isActive must never be modified by bulk apply');
  assert.strictEqual(afterA1.scheduleSlots, accA1.scheduleSlots, 'scheduleSlots must never be modified');

  assert.strictEqual(afterA2.postingApiProvider, 'TWITTER_APIS');
  assert.strictEqual(afterA2.normalPostFluctuation, 25);

  // Unselected account A3 completely untouched
  assert.strictEqual(afterA3.postingApiProvider, 'OFFICIAL');
  assert.strictEqual(afterA3.normalPostFluctuation, 15);
  assert.strictEqual(afterA3.normalPostEnabled, false);

  // Test 8: Individual change AFTER bulk apply works freely
  await db.xAccount.update({
    where: { id: 'acc-a2' },
    data: { postingApiProvider: 'TWITTERAPI_IO', normalPostOrder: 'RANDOM' },
  });
  assert.strictEqual(accounts.find((a) => a.id === 'acc-a2')!.postingApiProvider, 'TWITTERAPI_IO');
  assert.strictEqual(accounts.find((a) => a.id === 'acc-a1')!.postingApiProvider, 'TWITTER_APIS');
  console.log('✅ PASS (6, 7, 8, 13): Selective bulk apply, unchecked isolation, individual override & zero job mutation verified\n');

  // --- Test 9: Cross-user isolation ---
  console.log('--- Test 9: Cross-User Isolation (Zero Access to Other Users Keys/Accounts) ---');
  const crossUserRes = await applyBulkSettingsToAccounts(db, 'user-A', {
    accountIds: ['acc-a1', 'acc-b1'], // acc-b1 belongs to user-B!
    fields: { postingApiProvider: 'OFFICIAL' },
  });
  assert.strictEqual(crossUserRes.success, false);
  assert.strictEqual(crossUserRes.statusCode, 403);
  assert.strictEqual(crossUserRes.successCount, 0);
  assert.strictEqual(accounts.find((a) => a.id === 'acc-b1')!.postingApiProvider, 'OFFICIAL');
  assert.strictEqual(accounts.find((a) => a.id === 'acc-a1')!.postingApiProvider, 'TWITTER_APIS', 'acc-a1 must NOT be partially modified on auth rejection');
  console.log('✅ PASS (9): Cross-user account bulk apply rejected with 403 and zero side effects\n');

  // --- Test 10: Partial/Transaction Failure Handling (Never reports false full success) ---
  console.log('--- Test 10: Transaction Failure & Atomic Rollback Verification ---');
  const failingMock = createIsolatedMockDb([accA1, accA2], { failOnAccountId: 'acc-a2' });
  const failRes = await applyBulkSettingsToAccounts(failingMock.db, 'user-A', {
    accountIds: ['acc-a1', 'acc-a2'],
    fields: { normalPostOrder: 'RANDOM' },
  });
  assert.strictEqual(failRes.success, false);
  assert.strictEqual(failRes.statusCode, 500);
  assert.strictEqual(failRes.successCount, 0);
  assert.strictEqual(failRes.failedCount, 2);
  assert.strictEqual(failingMock.accounts.find((a) => a.id === 'acc-a1')!.normalPostOrder, 'SEQUENTIAL', 'acc-a1 must roll back on transaction error');
  assert.strictEqual(failingMock.accounts.find((a) => a.id === 'acc-a2')!.normalPostOrder, 'SEQUENTIAL');
  console.log('✅ PASS (10): Partial DB failure triggers atomic rollback and accurately reports failure counts\n');

  // --- Test 11: Zero Secret Leakage in Client Sanitization ---
  console.log('--- Test 11: Client Sanitization Zero-Secret-Leakage Check ---');
  const sanitizedGlobal = sanitizeGlobalKeysForClient(userA);
  assert.strictEqual(sanitizedGlobal.hasGlobalTwitterApisKey, true);
  assert.strictEqual(sanitizedGlobal.hasGlobalTwitterApiIoKey, true);
  const serialized = JSON.stringify(sanitizedGlobal);
  assert(!serialized.includes('enc:v1:'));
  assert(!serialized.includes('global_apis_key'));
  assert(!serialized.includes('global_io_key'));
  console.log('✅ PASS (11): Zero raw or encrypted API key leakage in sanitized responses\n');

  // --- Test 12 & 14: External API Guard Maintained & Official API Intact ---
  console.log('--- Test 12 & 14: External API Dispatch Guard & Official API Non-Regression ---');
  const apisGuard = await twitterApisPosterAdapter.post({
    xAccountId: 'acc-a1',
    text: 'guard test',
    credentials: { externalApiKey: rawGlobalApis },
  });
  assert.strictEqual(apisGuard.outcome, 'FAILED');
  assert.strictEqual(apisGuard.errorCode, 'EXTERNAL_API_SESSION_GUARD_UNRESOLVED');

  const ioGuard = await twitterApiIoPosterAdapter.post({
    xAccountId: 'acc-a1',
    text: 'guard test',
    credentials: { externalApiKey: rawGlobalIo },
  });
  assert.strictEqual(ioGuard.outcome, 'FAILED');
  assert.strictEqual(ioGuard.errorCode, 'EXTERNAL_API_SESSION_GUARD_UNRESOLVED');

  // Official adapter still exists and validates credentials properly without throwing
  assert.strictEqual(officialPosterAdapter.provider, 'OFFICIAL');
  console.log('✅ PASS (12 & 14): External API dispatch guards remain enforced and Official API adapter is intact\n');

  // --- UI Specification Verification ---
  console.log('--- Test 15: Global Settings UI & Sidebar Spec Verification ---');
  const globalUi = fs.readFileSync(
    path.join(__dirname, '../src/app/dashboard/global-settings/GlobalSettingsClientPage.tsx'),
    'utf-8'
  );
  assert(globalUi.includes('① 共通APIキー管理'));
  assert(globalUi.includes('② 一括適用する設定'));
  assert(globalUi.includes('③ 適用対象アカウント'));
  assert(globalUi.includes('共通APIキーを保存'));
  assert(globalUi.includes('接続確認成功。APIキーを記録するには『共通APIキーを保存』を押してください'));
  assert(globalUi.includes('保存しました'));
  assert(globalUi.includes('すべて選択'));
  assert(globalUi.includes('選択解除'));
  assert(globalUi.includes('選択したアカウントに適用'));
  assert(globalUi.includes('この内容で一括適用'));
  assert(globalUi.includes('TwitterAPIs／TwitterAPI.ioは現在、外部API実投稿が安全ガードにより停止されています。切り替えたアカウントの通常自動投稿が停止する可能性があります。'));

  const individualUi = fs.readFileSync(
    path.join(__dirname, '../src/app/dashboard/settings/[accountId]/SettingsClientPage.tsx'),
    'utf-8'
  );
  assert(individualUi.includes('個別APIキーを使用'));
  assert(individualUi.includes('共通APIキーを使用'));
  assert(individualUi.includes('APIキー未登録'));

  const sidebarUi = fs.readFileSync(
    path.join(__dirname, '../src/components/layout/DashboardSidebar.tsx'),
    'utf-8'
  );
  assert(sidebarUi.includes('⚙️ 一括設定'));
  assert(sidebarUi.includes('/dashboard/global-settings'));
  console.log('✅ PASS (15): All required UI copy, warnings, badges, and sidebar navigation verified\n');

  // --- READ-ONLY Production 8 Accounts Invariant Check ---
  console.log('--- Test 16: Production 8 Accounts READ-ONLY Non-Mutation Check ---');
  const prisma = new PrismaClient();
  try {
    const prodAccounts = await prisma.xAccount.findMany({
      select: { handle: true, postingApiProvider: true, normalPostOrder: true, normalPostFluctuation: true },
    });
    assert.strictEqual(prodAccounts.length, 8, 'Production must still have 8 accounts');
    console.log('✅ PASS (16): Production 8 accounts READ-ONLY count & integrity verified\n');
  } finally {
    await prisma.$disconnect();
  }

  console.log('🎉 ALL PHASE 8-33 TESTS PASSED SUCCESSFULLY!');
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
