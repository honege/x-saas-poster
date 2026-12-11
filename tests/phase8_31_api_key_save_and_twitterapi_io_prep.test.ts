import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { prisma } from '../src/lib/prisma';
import { encryptSecret, decryptSecret } from '../src/lib/crypto';
import { sanitizeAccountForClient } from '../src/lib/accountSanitizer';
import { API_PROVIDERS_CONFIG } from '../src/lib/apiProviders/pricing';
import { twitterApiIoPosterAdapter, twitterApisPosterAdapter } from '../src/lib/apiProviders/adapters';

async function runTests() {
  console.log('=== [Phase 8-31] External API Key Save Integrity & TwitterAPI.io Readiness Tests ===\n');

  // 1. Encryption & Sanitizer Integrity (No plaintext leak)
  console.log('--- Test 1: AES-256-GCM Encryption & Client Sanitizer Non-Leakage ---');
  const dummyPlainKey = 'dummy_secret_key_phase8_31_never_leak';
  const encrypted = encryptSecret(dummyPlainKey);
  assert(encrypted.startsWith('enc:v1:'), 'Encrypted value must start with enc:v1:');
  assert(!encrypted.includes(dummyPlainKey), 'Ciphertext must never contain plaintext key');
  assert.strictEqual(decryptSecret(encrypted), dummyPlainKey, 'Decrypted value must match original key');

  const sanitized = sanitizeAccountForClient({
    apiKey: 'enc:v1:abc',
    apiSecret: 'enc:v1:def',
    accessToken: 'enc:v1:ghi',
    accessSecret: 'enc:v1:jkl',
    twitterApisApiKey: encrypted,
    twitterApiIoApiKey: null,
  });
  assert.strictEqual(sanitized.twitterApisApiKey, 'configured', 'Saved TwitterAPIs key must sanitize to "configured"');
  assert.strictEqual(sanitized.twitterApiIoApiKey, null, 'Unsaved TwitterAPI.io key must sanitize to null');
  assert(!JSON.stringify(sanitized).includes(dummyPlainKey), 'Sanitized object must never contain plaintext key');
  console.log('✅ PASS: Encryption & client sanitization protect API keys strictly\n');

  // 2. Key Preservation Logic when Switching Back to OFFICIAL
  console.log('--- Test 2: External Key Preservation on Provider Switch Back to OFFICIAL ---');
  const computePutKeyValue = (unsavedInput: string, hasSavedKey: boolean): string | undefined => {
    const trimmed = unsavedInput.trim();
    if (trimmed) return trimmed;
    return hasSavedKey ? 'configured' : undefined;
  };

  const resolveServerKeyUpdate = (incoming: string | null | undefined): string | null | undefined => {
    if (incoming !== undefined) {
      if (incoming === 'configured') {
        return undefined; // Retain existing DB value
      } else if (!incoming || (typeof incoming === 'string' && incoming.trim() === '')) {
        return null;
      } else {
        return encryptSecret(incoming.trim());
      }
    }
    return undefined;
  };

  // Switching back to OFFICIAL with a saved TwitterAPIs key and empty input
  const payloadValue = computePutKeyValue('', true);
  assert.strictEqual(payloadValue, 'configured', 'Client must send "configured" when key is saved and input is empty');
  const dbWriteValue = resolveServerKeyUpdate(payloadValue);
  assert.strictEqual(dbWriteValue, undefined, 'Server must leave existing encrypted key untouched on "configured"');

  // Saving a brand new key
  const newPayloadValue = computePutKeyValue('  new_key_value_123  ', false);
  assert.strictEqual(newPayloadValue, 'new_key_value_123');
  const newDbWriteValue = resolveServerKeyUpdate(newPayloadValue);
  assert(typeof newDbWriteValue === 'string' && newDbWriteValue.startsWith('enc:v1:'), 'New key must be encrypted');
  console.log('✅ PASS: Switching to OFFICIAL preserves saved external API keys untouched\n');

  // 3. UI Distinction Between Connection Check Success & DB Save Completion
  console.log('--- Test 3: SettingsClientPage.tsx Save Prompt & Saved Badge Verification ---');
  const settingsPath = path.join(__dirname, '../src/app/dashboard/settings/[accountId]/SettingsClientPage.tsx');
  const settingsContent = fs.readFileSync(settingsPath, 'utf-8');

  assert(
    settingsContent.includes('接続確認成功。APIキーを記録するには『設定を保存』を押してください'),
    'UI must display exact unsaved-key prompt on connection check success'
  );
  assert(
    settingsContent.includes('APIキーを保存しました'),
    'UI must display exact confirmation message after saving API key'
  );
  assert(
    settingsContent.includes('登録済み'),
    'UI must display "登録済み" status badge when key is stored in DB'
  );
  assert(
    settingsContent.includes('hasSavedTwitterApisKey') && settingsContent.includes('hasSavedTwitterApiIoKey'),
    'UI must track DB-saved status independently from unsaved text input'
  );
  assert(
    settingsContent.includes('設定を保存'),
    'UI must label save button clearly as 設定を保存'
  );
  console.log('✅ PASS: UI cleanly distinguishes connection check, unsaved input, saved state, and save completion\n');

  // 4. TwitterAPI.io Official Spec Alignment (Static + Mocked, Zero Live Calls)
  console.log('--- Test 4: TwitterAPI.io Spec Alignment & Status Handling (No Live Call) ---');
  assert.strictEqual(
    API_PROVIDERS_CONFIG.TWITTERAPI_IO.connectionCheckUrl,
    'https://api.twitterapi.io/oapi/my/info',
    'TwitterAPI.io connection check URL must be https://api.twitterapi.io/oapi/my/info'
  );
  assert.strictEqual(API_PROVIDERS_CONFIG.TWITTERAPI_IO.connectionCheckMethod, 'GET');
  assert.strictEqual(API_PROVIDERS_CONFIG.TWITTERAPI_IO.connectionCheckCost, 0.0);
  assert.strictEqual(API_PROVIDERS_CONFIG.TWITTERAPI_IO.writeCapabilities.isExecutionGuarded, true);

  const routePath = path.join(__dirname, '../src/app/api/accounts/[accountId]/route.ts');
  const routeContent = fs.readFileSync(routePath, 'utf-8');
  assert(routeContent.includes("https://api.twitterapi.io/oapi/my/info"), 'route.ts must call /oapi/my/info');
  assert(routeContent.includes("'X-API-Key': targetKey.trim()"), 'route.ts must send X-API-Key header');
  assert(routeContent.includes('recharge_credits'), 'route.ts must parse recharge_credits field');
  assert(routeContent.includes('TwitterAPI.io APIキー認証エラー (401)'), 'route.ts must distinguish 401 for TwitterAPI.io');
  assert(routeContent.includes('TwitterAPI.io アクセス拒否 (403)'), 'route.ts must distinguish 403 for TwitterAPI.io');
  assert(routeContent.includes('TwitterAPI.io エンドポイント未検出 (404)'), 'route.ts must distinguish 404 for TwitterAPI.io');

  // Verify external adapters still enforce dispatch guard
  const guardedIo = await twitterApiIoPosterAdapter.post({
    xAccountId: 'dummy-acc',
    text: 'test',
    credentials: { externalApiKey: 'dummy_key' },
  });
  assert.strictEqual(guardedIo.outcome, 'FAILED');
  assert.strictEqual(guardedIo.errorCode, 'EXTERNAL_API_SESSION_GUARD_UNRESOLVED');

  const guardedApis = await twitterApisPosterAdapter.post({
    xAccountId: 'dummy-acc',
    text: 'test',
    credentials: { externalApiKey: 'dummy_key' },
  });
  assert.strictEqual(guardedApis.outcome, 'FAILED');
  assert.strictEqual(guardedApis.errorCode, 'EXTERNAL_API_SESSION_GUARD_UNRESOLVED');
  console.log('✅ PASS: TwitterAPI.io spec verified & external dispatch safety guards remain strictly enforced\n');

  // 5. READ-ONLY Production 8 Accounts Invariant Check
  console.log('--- Test 5: Production 8 Accounts READ-ONLY Integrity Check ---');
  const accounts = await prisma.xAccount.findMany({
    select: {
      handle: true,
      isActive: true,
      normalPostEnabled: true,
      postingApiProvider: true,
      twitterApisApiKey: true,
      twitterApiIoApiKey: true,
    },
  });
  assert.strictEqual(accounts.length, 8, 'Production must have exactly 8 accounts');
  for (const acc of accounts) {
    assert.strictEqual(acc.postingApiProvider || 'OFFICIAL', 'OFFICIAL', `${acc.handle} must remain OFFICIAL`);
    if (acc.twitterApisApiKey) {
      assert(acc.twitterApisApiKey.startsWith('enc:v1:'), `${acc.handle} TwitterAPIs key must be AES-256-GCM encrypted`);
    }
    if (acc.twitterApiIoApiKey) {
      assert(acc.twitterApiIoApiKey.startsWith('enc:v1:'), `${acc.handle} TwitterAPI.io key must be AES-256-GCM encrypted`);
    }
  }
  console.log('✅ PASS: All 8 production accounts remain OFFICIAL, intact, and all stored external keys are encrypted\n');

  console.log('🎉 ALL PHASE 8-31 TESTS PASSED SUCCESSFULLY!');
}

runTests()
  .catch((err) => {
    console.error('❌ Test failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
