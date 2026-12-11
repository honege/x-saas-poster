import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import assert from 'node:assert';
import { PrismaClient } from '@prisma/client';
import { encryptSecret } from '../src/lib/crypto';
import { twitterApisPosterAdapter } from '../src/lib/apiProviders/adapters';
import {
  TWITTERAPIS_TEST_ALLOWED_ACCOUNT_ID,
  TWITTERAPIS_TEST_FIXED_TEXT,
  isAllowedKowaiTargetAccount,
  validateSameOriginCsrf,
  executeKowaiTwitterApisOneShotTest,
  resetOneShotReplayCacheForTest,
} from '../src/lib/twitterApisOneShotTest';

async function runTests() {
  console.log('=== [Phase 8-37] @kowai0012 TwitterAPIs One-Shot Per-Request Verification Tests ===\n');

  const kowaiAccount = {
    id: TWITTERAPIS_TEST_ALLOWED_ACCOUNT_ID,
    handle: '@kowai0012',
    twitterApisApiKey: null,
    twitterApiIoApiKey: null,
  };
  const otherAccount = {
    id: '2e8826ca-fb35-4c5f-b7ae-33d0e1da8be5',
    handle: '@muratan0001',
    twitterApisApiKey: null,
    twitterApiIoApiKey: null,
  };
  const mockUser = {
    globalTwitterApisApiKey: encryptSecret('mock_global_twitterapis_key_999'),
    globalTwitterApiIoApiKey: null,
  };

  // --- Test 1: Strict @kowai0012 Account Lock (Other 7 Accounts Forbidden) ---
  console.log('--- Test 1: Strict @kowai0012 Scope Lock ---');
  assert.strictEqual(isAllowedKowaiTargetAccount(kowaiAccount), true);
  assert.strictEqual(isAllowedKowaiTargetAccount(otherAccount), false);

  const otherRes = await executeKowaiTwitterApisOneShotTest({
    account: otherAccount,
    user: mockUser,
    body: {
      authToken: 'a'.repeat(40),
      ct0: 'c'.repeat(64),
      riskAcknowledged: true,
      identityConfirmed: true,
      executeConfirmed: true,
      confirmHandle: '@kowai0012',
      idempotencyKey: 'idem_other_001',
    },
  });
  assert.strictEqual(otherRes.statusCode, 403);
  assert.strictEqual(otherRes.errorCode, 'FORBIDDEN_ACCOUNT_SCOPE');
  console.log('✅ PASS: Non-@kowai0012 accounts strictly blocked with 403\n');

  // --- Test 2: CSRF Same-Origin Check ---
  console.log('--- Test 2: CSRF Same-Origin Protection ---');
  const goodHeaders = new Headers({
    host: 'x-driver.toolking.jp',
    origin: 'https://x-driver.toolking.jp',
  });
  const evilHeaders = new Headers({
    host: 'x-driver.toolking.jp',
    origin: 'https://evil-attacker.example',
  });
  assert.strictEqual(validateSameOriginCsrf(goodHeaders).ok, true);
  assert.strictEqual(validateSameOriginCsrf(evilHeaders).ok, false);
  console.log('✅ PASS: Cross-origin CSRF requests rejected\n');

  // --- Test 3: Consent & Identity Confirmation Required ---
  console.log('--- Test 3: Explicit Risk Consent & Identity Confirmation Enforcement ---');
  const noConsent = await executeKowaiTwitterApisOneShotTest({
    account: kowaiAccount,
    user: mockUser,
    body: {
      authToken: 'a'.repeat(40),
      ct0: 'c'.repeat(64),
      riskAcknowledged: false,
      identityConfirmed: true,
      executeConfirmed: true,
      confirmHandle: '@kowai0012',
      idempotencyKey: 'idem_noconsent_001',
    },
  });
  assert.strictEqual(noConsent.statusCode, 400);
  assert.strictEqual(noConsent.errorCode, 'RISK_CONSENT_REQUIRED');

  const wrongHandle = await executeKowaiTwitterApisOneShotTest({
    account: kowaiAccount,
    user: mockUser,
    body: {
      authToken: 'a'.repeat(40),
      ct0: 'c'.repeat(64),
      riskAcknowledged: true,
      identityConfirmed: true,
      executeConfirmed: true,
      confirmHandle: '@muratan0001',
      idempotencyKey: 'idem_wronghandle_001',
    },
  });
  assert.strictEqual(wrongHandle.statusCode, 400);
  assert.strictEqual(wrongHandle.errorCode, 'IDENTITY_CONFIRMATION_REQUIRED');
  console.log('✅ PASS: Missing risk consent or mismatched identity handle blocked\n');

  // --- Test 4: Full Isolated Mock One-Shot Execution (Pre-flight + Per-Request Credentials + Post URL) ---
  console.log('--- Test 4: Isolated Mock Pre-flight + Per-Request Credentials Post ---');
  resetOneShotReplayCacheForTest();
  const capturedCalls: Array<{ url: string; method: string; headers: Record<string, string>; body?: any }> = [];
  const dummyAuthToken = 'ephemeral_auth_token_secret_1234567890';
  const dummyCt0 = 'ephemeral_ct0_secret_abcdef1234567890';

  const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const urlStr = String(url);
    const headers = (init?.headers || {}) as Record<string, string>;
    capturedCalls.push({
      url: urlStr,
      method: init?.method || 'GET',
      headers,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });

    if (urlStr === 'https://api.twitterapis.com/account/me') {
      return new Response(JSON.stringify({ credits: 9.85 }), { status: 200 });
    }
    if (urlStr === 'https://api.twitterapis.com/twitter/tweet/create') {
      return new Response(
        JSON.stringify({
          ok: true,
          tweet_id: '1987654321098765432',
          url: 'https://x.com/kowai0012/status/1987654321098765432',
        }),
        { status: 200 }
      );
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const okRes = await executeKowaiTwitterApisOneShotTest({
    account: kowaiAccount,
    user: mockUser,
    body: {
      authToken: dummyAuthToken,
      ct0: dummyCt0,
      riskAcknowledged: true,
      identityConfirmed: true,
      executeConfirmed: true,
      confirmHandle: '@kowai0012',
      idempotencyKey: 'idem_success_001',
    },
    fetchImpl: mockFetch,
    nowMs: 1_700_000_000_000,
  });

  assert.strictEqual(okRes.success, true);
  assert.strictEqual(okRes.httpStatus, 200);
  assert.strictEqual(okRes.postId, '1987654321098765432');
  assert.strictEqual(okRes.postUrl, 'https://x.com/kowai0012/status/1987654321098765432');
  assert.strictEqual(okRes.estimatedCostUsd, 0.0016);
  assert.strictEqual(okRes.keySourceLabel, '共通APIキーを使用');

  // Verify exact HTTP calls
  assert.strictEqual(capturedCalls.length, 2);
  assert.strictEqual(capturedCalls[0].url, 'https://api.twitterapis.com/account/me');
  assert.strictEqual(capturedCalls[0].headers.Authorization, 'Bearer mock_global_twitterapis_key_999');

  assert.strictEqual(capturedCalls[1].url, 'https://api.twitterapis.com/twitter/tweet/create');
  assert.strictEqual(capturedCalls[1].method, 'POST');
  assert.strictEqual(capturedCalls[1].headers.Authorization, 'Bearer mock_global_twitterapis_key_999');
  assert.strictEqual(capturedCalls[1].headers['x-auth-token'], dummyAuthToken);
  assert.strictEqual(capturedCalls[1].headers['x-ct0'], dummyCt0);
  assert.strictEqual(capturedCalls[1].body.text, TWITTERAPIS_TEST_FIXED_TEXT);

  // Verify zero secret leakage in response
  const serialized = JSON.stringify(okRes);
  assert(!serialized.includes(dummyAuthToken), 'auth_token must never appear in response');
  assert(!serialized.includes(dummyCt0), 'ct0 must never appear in response');
  assert(!serialized.includes('mock_global_twitterapis_key_999'), 'API key must never appear in response');
  console.log('✅ PASS: Mock pre-flight + Per-request credentials request & response verified with zero secret leakage\n');

  // --- Test 5: Replay / Duplicate Prevention & Session Dead Handling ---
  console.log('--- Test 5: Replay Prevention & session_dead / Secret Redaction ---');
  const dupRes = await executeKowaiTwitterApisOneShotTest({
    account: kowaiAccount,
    user: mockUser,
    body: {
      authToken: dummyAuthToken,
      ct0: dummyCt0,
      riskAcknowledged: true,
      identityConfirmed: true,
      executeConfirmed: true,
      confirmHandle: '@kowai0012',
      idempotencyKey: 'idem_success_001', // Reused key
    },
    fetchImpl: mockFetch,
    nowMs: 1_700_000_020_000,
  });
  assert.strictEqual(dupRes.statusCode, 409);
  assert.strictEqual(dupRes.errorCode, 'DUPLICATE_REQUEST_BLOCKED');

  // Simulate 401 session_dead echoing secret -> must be redacted!
  const deadFetch = (async (url: string | URL | Request) => {
    if (String(url).includes('/account/me')) {
      return new Response(JSON.stringify({ credits: 9.85 }), { status: 200 });
    }
    return new Response(
      JSON.stringify({ error: 'session_dead', message: `Dead session for ${dummyAuthToken}` }),
      { status: 401 }
    );
  }) as typeof fetch;

  const deadRes = await executeKowaiTwitterApisOneShotTest({
    account: kowaiAccount,
    user: mockUser,
    body: {
      authToken: dummyAuthToken,
      ct0: dummyCt0,
      riskAcknowledged: true,
      identityConfirmed: true,
      executeConfirmed: true,
      confirmHandle: '@kowai0012',
      idempotencyKey: 'idem_dead_002',
    },
    fetchImpl: deadFetch,
    nowMs: 1_700_000_050_000,
  });
  assert.strictEqual(deadRes.success, false);
  assert.strictEqual(deadRes.httpStatus, 401);
  assert.strictEqual(deadRes.errorCode, 'SESSION_DEAD_401');
  assert(!JSON.stringify(deadRes).includes(dummyAuthToken), 'Echoed auth_token must be redacted');
  console.log('✅ PASS: Replay blocked, session_dead classified, and echoed secrets redacted\n');

  // --- Test 6: Automated Worker Safety Guard Unchanged ---
  console.log('--- Test 6: Automated Worker Safety Guard Remains Unchanged ---');
  const autoGuard = await twitterApisPosterAdapter.post({
    xAccountId: kowaiAccount.id,
    text: 'Automated worker call without ephemeral session',
    credentials: { externalApiKey: 'mock_global_twitterapis_key_999' },
  });
  assert.strictEqual(autoGuard.outcome, 'FAILED');
  assert.strictEqual(autoGuard.errorCode, 'EXTERNAL_API_SESSION_GUARD_UNRESOLVED');
  console.log('✅ PASS: Automated dispatch without explicit ephemeral session remains strictly blocked\n');

  // --- Test 7: Production DB READ-ONLY Check for @kowai0012 & Common Key ---
  console.log('--- Test 7: Production DB READ-ONLY Check (@kowai0012 & 8 Accounts Preservation) ---');
  const prisma = new PrismaClient();
  try {
    const accounts = await prisma.xAccount.findMany({
      include: { user: { select: { globalTwitterApisApiKey: true } } },
    });
    assert.strictEqual(accounts.length, 8);
    const kowai = accounts.find((a) => a.handle === '@kowai0012');
    assert(kowai);
    assert.strictEqual(kowai.id, TWITTERAPIS_TEST_ALLOWED_ACCOUNT_ID);
    assert(Boolean(kowai.user?.globalTwitterApisApiKey?.startsWith('enc:v1:')), 'Common TwitterAPIs key must be encrypted in DB');
    console.log('✅ PASS: Production @kowai0012, encrypted common key, and all 8 accounts verified intact\n');
  } finally {
    await prisma.$disconnect();
  }

  console.log('🎉 ALL PHASE 8-37 TESTS PASSED SUCCESSFULLY!');
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
