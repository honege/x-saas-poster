import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { PrismaClient, JobStatus, JobType } from '@prisma/client';
import { encryptSecret } from '../src/lib/crypto';
import {
  getPosterAdapter,
  isValidTweetId,
  twitterApisPosterAdapter,
  twitterApiIoPosterAdapter,
  officialPosterAdapter,
} from '../src/lib/apiProviders/adapters';
import { evaluateAccountPostingReadiness } from '../src/lib/apiProviders/keyResolver';
import { runJobWorkerCycle } from '../src/lib/queue/workerService';

// Isolated in-memory Prisma mock for testing the full Worker cycle with zero production DB writes
function createIsolatedWorkerPrisma(seed: {
  accounts: any[];
  stocks: any[];
  jobs: any[];
}) {
  const accounts = seed.accounts.map((a) => ({ ...a }));
  const stocks = seed.stocks.map((s) => ({ ...s }));
  const jobs = seed.jobs.map((j) => ({ ...j }));
  const postLogs: any[] = [];

  const mockPrisma: any = {
    $transaction: async (fn: any) => fn(mockPrisma),
    postJob: {
      updateMany: async (args: any) => {
        let count = 0;
        for (const j of jobs) {
          if (args?.where?.status && j.status !== args.where.status) continue;
          if (args?.where?.lockedAt?.lt && (!j.lockedAt || j.lockedAt >= args.where.lockedAt.lt)) continue;
          if (args?.where?.id && j.id !== args.where.id) continue;
          Object.assign(j, args.data);
          count++;
        }
        return { count };
      },
      findMany: async (args: any) => {
        const now = new Date();
        return jobs
          .filter((j) => {
            if (args?.where?.status && j.status !== args.where.status) return false;
            if (args?.where?.scheduledAt?.lte && j.scheduledAt > args.where.scheduledAt.lte) return false;
            if (j.nextRetryAt && j.nextRetryAt > now) return false;
            return true;
          })
          .slice(0, args?.take || 20)
          .map((j) => ({ ...j }));
      },
      findUnique: async (args: any) => {
        const found = jobs.find((j) => j.id === args.where.id);
        return found ? { ...found } : null;
      },
      update: async (args: any) => {
        const found = jobs.find((j) => j.id === args.where.id);
        if (!found) throw new Error('Job not found');
        for (const [k, v] of Object.entries(args.data || {})) {
          if (v && typeof v === 'object' && 'increment' in (v as any)) {
            found[k] = (found[k] || 0) + (v as any).increment;
          } else {
            found[k] = v;
          }
        }
        return { ...found };
      },
    },
    xAccount: {
      findUnique: async (args: any) => {
        const found = accounts.find((a) => a.id === args.where.id);
        return found ? { ...found } : null;
      },
      update: async (args: any) => {
        const found = accounts.find((a) => a.id === args.where.id);
        if (!found) throw new Error('Account not found');
        for (const [k, v] of Object.entries(args.data || {})) {
          if (v && typeof v === 'object' && 'increment' in (v as any)) {
            found[k] = (found[k] || 0) + (v as any).increment;
          } else {
            found[k] = v;
          }
        }
        return { ...found };
      },
    },
    normalPostStock: {
      findUnique: async (args: any) => {
        const found = stocks.find((s) => s.id === args.where.id);
        return found ? { ...found } : null;
      },
      update: async (args: any) => {
        const found = stocks.find((s) => s.id === args.where.id);
        if (!found) throw new Error('Stock not found');
        Object.assign(found, args.data);
        return { ...found };
      },
    },
    postLog: {
      create: async (args: any) => {
        const row = { id: `log-${postLogs.length + 1}`, createdAt: new Date(), ...args.data };
        postLogs.push(row);
        return row;
      },
    },
  };

  return { mockPrisma, accounts, stocks, jobs, postLogs };
}

async function runTests() {
  console.log('=== [Phase 8-34] External API Posting Adapters & Worker Integration Test Suite ===\n');

  // --- Test 1: 3-Provider Adapter Routing ---
  console.log('--- Test 1: 3-Provider Adapter Routing ---');
  assert.strictEqual(getPosterAdapter('OFFICIAL'), officialPosterAdapter);
  assert.strictEqual(getPosterAdapter('TWITTER_APIS'), twitterApisPosterAdapter);
  assert.strictEqual(getPosterAdapter('TWITTERAPI_IO'), twitterApiIoPosterAdapter);
  console.log('✅ PASS: Router dispatches OFFICIAL, TWITTER_APIS, and TWITTERAPI_IO cleanly\n');

  // --- Test 2: Tweet ID Validation ---
  console.log('--- Test 2: Strict Numeric Tweet ID Validation ---');
  assert.strictEqual(isValidTweetId('1947640330318156074'), true);
  assert.strictEqual(isValidTweetId('not_a_tweet_id'), false);
  assert.strictEqual(isValidTweetId(''), false);
  assert.strictEqual(isValidTweetId(null), false);
  assert.strictEqual(isValidTweetId('123'), false);
  console.log('✅ PASS: Strict snowflake Tweet ID validation rejects malformed IDs\n');

  // --- Test 3: TwitterAPIs Adapter (Normal, URL, Self-Reply, Quote, Auth Header & Official Spec Body) ---
  console.log('--- Test 3: TwitterAPIs Adapter Official Spec Parity ---');
  const apisCalls: Array<{ url: string; headers: any; body: any }> = [];
  const apisMockFetch = async (url: string, init?: any) => {
    apisCalls.push({ url, headers: init?.headers, body: JSON.parse(init?.body || '{}') });
    return {
      ok: true,
      status: 200,
      json: async () => ({ id: '1900000000000000101' }),
    };
  };

  // 3a. Normal text
  const apisNormal = await twitterApisPosterAdapter.post({
    xAccountId: 'acc-1',
    text: '通常テキスト投稿テスト',
    credentials: { externalApiKey: 'apis_key_acc1' },
    fetchMock: apisMockFetch,
    allowMockExecution: true,
  });
  assert.strictEqual(apisNormal.outcome, 'SUCCESS');
  assert.strictEqual(apisNormal.postId, '1900000000000000101');
  assert.strictEqual(apisNormal.costEstimatedUsd, 0.0016);
  assert.strictEqual(apisCalls[0].url, 'https://api.twitterapis.com/twitter/tweet/create');
  assert.strictEqual(apisCalls[0].headers.Authorization, 'Bearer apis_key_acc1');
  assert.strictEqual(apisCalls[0].body.text, '通常テキスト投稿テスト');

  // 3b. URL-attached post
  const apisUrl = await twitterApisPosterAdapter.post({
    xAccountId: 'acc-1',
    text: '詳細はこちら',
    link: 'https://example.com/item/1',
    credentials: { externalApiKey: 'apis_key_acc1' },
    fetchMock: apisMockFetch,
    allowMockExecution: true,
  });
  assert.strictEqual(apisUrl.outcome, 'SUCCESS');
  assert(apisCalls[1].body.text.includes('https://example.com/item/1'));

  // 3c. Self-reply with parent ID
  const apisReply = await twitterApisPosterAdapter.post({
    xAccountId: 'acc-1',
    text: '自己リプライ1件目',
    replyToTweetId: '1900000000000000101',
    credentials: { externalApiKey: 'apis_key_acc1' },
    fetchMock: apisMockFetch,
    allowMockExecution: true,
  });
  assert.strictEqual(apisReply.outcome, 'SUCCESS');
  assert.strictEqual(apisCalls[2].body.reply_to, '1900000000000000101');

  // 3d. Quote tweet
  const apisQuote = await twitterApisPosterAdapter.post({
    xAccountId: 'acc-1',
    text: '引用コメント',
    quoteTweetId: '1888888888888888888',
    credentials: { externalApiKey: 'apis_key_acc1' },
    fetchMock: apisMockFetch,
    allowMockExecution: true,
  });
  assert.strictEqual(apisQuote.outcome, 'SUCCESS');
  assert.strictEqual(apisCalls[3].body.quote, '1888888888888888888');
  console.log('✅ PASS: TwitterAPIs adapter matches official spec for normal, URL, self-reply, and quote\n');

  // --- Test 4: TwitterAPI.io Adapter (Normal, URL, Self-Reply, Quote, X-API-Key Header) ---
  console.log('--- Test 4: TwitterAPI.io Adapter Official Spec Parity ---');
  const ioCalls: Array<{ url: string; headers: any; body: any }> = [];
  const ioMockFetch = async (url: string, init?: any) => {
    ioCalls.push({ url, headers: init?.headers, body: JSON.parse(init?.body || '{}') });
    return {
      ok: true,
      status: 200,
      json: async () => ({ status: 'success', tweet_id: '1900000000000000202' }),
    };
  };

  // 4a. Normal + URL
  const ioUrl = await twitterApiIoPosterAdapter.post({
    xAccountId: 'acc-2',
    text: 'チェックしてみてください',
    link: 'https://example.com/blog',
    credentials: { externalApiKey: 'io_key_acc2' },
    fetchMock: ioMockFetch,
    allowMockExecution: true,
  });
  assert.strictEqual(ioUrl.outcome, 'SUCCESS');
  assert.strictEqual(ioUrl.postId, '1900000000000000202');
  assert.strictEqual(ioUrl.costEstimatedUsd, 0.0020);
  assert.strictEqual(ioCalls[0].url, 'https://api.twitterapi.io/twitter/create_tweet_v2');
  assert.strictEqual(ioCalls[0].headers['X-API-Key'], 'io_key_acc2');
  assert(ioCalls[0].body.tweet_text.includes('https://example.com/blog'));

  // 4b. Self-reply
  const ioReply = await twitterApiIoPosterAdapter.post({
    xAccountId: 'acc-2',
    text: '続きはこちら',
    replyToTweetId: '1900000000000000202',
    credentials: { externalApiKey: 'io_key_acc2' },
    fetchMock: ioMockFetch,
    allowMockExecution: true,
  });
  assert.strictEqual(ioReply.outcome, 'SUCCESS');
  assert.strictEqual(ioCalls[1].body.reply_to_tweet_id, '1900000000000000202');

  // 4c. Quote tweet
  const ioQuote = await twitterApiIoPosterAdapter.post({
    xAccountId: 'acc-2',
    text: 'なるほど！',
    quoteTweetId: '1777777777777777777',
    credentials: { externalApiKey: 'io_key_acc2' },
    fetchMock: ioMockFetch,
    allowMockExecution: true,
  });
  assert.strictEqual(ioQuote.outcome, 'SUCCESS');
  assert.strictEqual(ioCalls[2].body.attachment_url, 'https://x.com/i/status/1777777777777777777');
  assert.strictEqual(ioCalls[2].body.quote_tweet_id, '1777777777777777777');
  console.log('✅ PASS: TwitterAPI.io adapter matches official spec for normal, URL, self-reply, and quote\n');

  // --- Test 5: Error Classification (401, 402, 403, 429, 5xx, malformed ID, timeout) ---
  console.log('--- Test 5: HTTP Error Classification & Indeterminate Protection ---');
  for (const [status, expectedCode, expectedRetryable] of [
    [401, 'UNAUTHORIZED_401', false],
    [402, 'PAYMENT_REQUIRED', false],
    [403, 'FORBIDDEN_403', false],
    [409, 'SESSION_REQUIRED_409', false],
    [429, 'RATE_LIMITED_429', true],
    [502, 'UPSTREAM_SERVER_ERROR_5XX', true],
  ] as const) {
    const errRes = await twitterApisPosterAdapter.post({
      xAccountId: 'acc-1',
      text: 'error check',
      credentials: { externalApiKey: 'key_x' },
      allowMockExecution: true,
      fetchMock: async () => ({
        ok: false,
        status,
        json: async () => ({ message: `status ${status}` }),
      }),
    });
    assert.strictEqual(errRes.outcome, 'FAILED');
    assert.strictEqual(errRes.errorCode, expectedCode);
    assert.strictEqual(errRes.retryable, expectedRetryable);
    assert.strictEqual(errRes.costEstimatedUsd, 0);
  }

  // Missing / invalid Tweet ID on 200 OK -> MUST be INDETERMINATE, never SUCCESS
  const badIdRes = await twitterApiIoPosterAdapter.post({
    xAccountId: 'acc-2',
    text: 'bad id test',
    credentials: { externalApiKey: 'key_y' },
    allowMockExecution: true,
    fetchMock: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ status: 'success', tweet_id: 'invalid_abc' }),
    }),
  });
  assert.strictEqual(badIdRes.outcome, 'INDETERMINATE');
  assert.strictEqual(badIdRes.errorCode, 'INVALID_OR_MISSING_TWEET_ID');

  // Network timeout -> INDETERMINATE (RECONCILIATION_REQUIRED)
  const timeoutRes = await twitterApisPosterAdapter.post({
    xAccountId: 'acc-1',
    text: 'timeout test',
    credentials: { externalApiKey: 'key_x' },
    allowMockExecution: true,
    fetchMock: async () => {
      const err: any = new Error('request timeout');
      err.name = 'AbortError';
      throw err;
    },
  });
  assert.strictEqual(timeoutRes.outcome, 'INDETERMINATE');
  assert.strictEqual(timeoutRes.errorCode, 'RECONCILIATION_REQUIRED');
  console.log('✅ PASS: 401/402/403/409/429/5xx, malformed ID, and timeout handled strictly\n');

  // --- Test 6: Production Safety Guard (No Mock Flag -> Strictly Blocked, Zero Network Call, Stock Preserved) ---
  console.log('--- Test 6: Safety Guard Blocking When Unofficial Auth Is Unresolved ---');
  let networkCallCount = 0;
  const spyFetch = async () => {
    networkCallCount++;
    return { ok: true, status: 200, json: async () => ({ id: '1999999999999999999' }) };
  };

  const guardScenario = createIsolatedWorkerPrisma({
    accounts: [
      {
        id: 'acc-guard-apis',
        userId: 'u1',
        handle: '@guard_apis',
        isActive: true,
        normalPostEnabled: true,
        postingApiProvider: 'TWITTER_APIS',
        twitterApisApiKey: encryptSecret('secret_apis_key_1'),
        twitterApiIoApiKey: null,
        dailyApiLimit: 45,
        dailyPostCount: 0,
        lastPostDate: null,
        user: { globalTwitterApisApiKey: null, globalTwitterApiIoApiKey: null },
      },
      {
        id: 'acc-guard-io',
        userId: 'u1',
        handle: '@guard_io',
        isActive: true,
        normalPostEnabled: true,
        postingApiProvider: 'TWITTERAPI_IO',
        twitterApisApiKey: null,
        twitterApiIoApiKey: null,
        dailyApiLimit: 45,
        dailyPostCount: 0,
        lastPostDate: null,
        user: { globalTwitterApisApiKey: null, globalTwitterApiIoApiKey: encryptSecret('secret_global_io') },
      },
    ],
    stocks: [
      { id: 'stock-g1', xAccountId: 'acc-guard-apis', content: 'Guard test 1', isPosted: false },
      { id: 'stock-g2', xAccountId: 'acc-guard-io', content: 'Guard test 2', isPosted: false },
    ],
    jobs: [
      {
        id: 'job-g1',
        xAccountId: 'acc-guard-apis',
        jobType: JobType.NORMAL_POST,
        status: JobStatus.PENDING,
        scheduledAt: new Date(Date.now() - 1000),
        attemptCount: 0,
        maxAttempts: 3,
        sourceStockId: 'stock-g1',
        payload: { content: 'Guard test 1', stockId: 'stock-g1' },
      },
      {
        id: 'job-g2',
        xAccountId: 'acc-guard-io',
        jobType: JobType.NORMAL_POST,
        status: JobStatus.PENDING,
        scheduledAt: new Date(Date.now() - 1000),
        attemptCount: 0,
        maxAttempts: 3,
        sourceStockId: 'stock-g2',
        payload: { content: 'Guard test 2', stockId: 'stock-g2' },
      },
    ],
  });

  // Production default: allowExternalMockDispatchForTest is NOT set (false)
  const guardRun = await runJobWorkerCycle(
    {
      workerId: 'test-guard-worker',
      maxJobsToProcess: 10,
      externalFetchMock: spyFetch,
      posterAdapter: {
        postTweet: async () => ({ success: false, error: new Error('Should never reach Official adapter') }),
      },
    },
    guardScenario.mockPrisma
  );
  assert.strictEqual(networkCallCount, 0, 'ZERO network calls allowed when safety guard is active');
  assert.strictEqual(guardRun.failedCount, 2);
  assert.strictEqual(guardScenario.jobs[0].errorCode, 'EXTERNAL_API_SESSION_GUARD_UNRESOLVED');
  assert.strictEqual(guardScenario.jobs[1].errorCode, 'EXTERNAL_API_SESSION_GUARD_UNRESOLVED');
  assert.strictEqual(guardScenario.stocks[0].isPosted, false, 'Stock 1 MUST be preserved on guard block');
  assert.strictEqual(guardScenario.stocks[1].isPosted, false, 'Stock 2 MUST be preserved on guard block');
  console.log('✅ PASS: Safety guard blocks both external APIs with zero HTTP calls and preserves stocks\n');

  // --- Test 7: Full Worker End-to-End Flow with Isolated Mock (Multi-Account Auth Isolation, PostLog, Stock Consumption, Double-Post Prevention, Error Stock Preservation) ---
  console.log('--- Test 7: Full Worker Pipeline (3 Providers, Auth Isolation, PostLog, Stock, Dedup) ---');
  const seenAuthByUrl: Array<{ url: string; auth?: string; xApiKey?: string; body: any }> = [];
  const multiMockFetch = async (url: string, init?: any) => {
    const body = JSON.parse(init?.body || '{}');
    seenAuthByUrl.push({
      url,
      auth: init?.headers?.Authorization,
      xApiKey: init?.headers?.['X-API-Key'],
      body,
    });
    if (body.text === 'TRIGGER_401' || body.tweet_text === 'TRIGGER_401') {
      return { ok: false, status: 401, json: async () => ({ message: 'invalid key' }) };
    }
    if (url.includes('twitterapis.com')) {
      return { ok: true, status: 200, json: async () => ({ id: '1950000000000000001' }) };
    }
    return { ok: true, status: 200, json: async () => ({ status: 'success', tweet_id: '1950000000000000002' }) };
  };

  const fullScenario = createIsolatedWorkerPrisma({
    accounts: [
      {
        id: 'acc-a-apis',
        userId: 'u1',
        handle: '@accA_apis',
        isActive: true,
        normalPostEnabled: true,
        postingApiProvider: 'TWITTER_APIS',
        twitterApisApiKey: encryptSecret('indiv_key_A'),
        twitterApiIoApiKey: null,
        dailyApiLimit: 45,
        dailyPostCount: 0,
        lastPostDate: null,
        user: { globalTwitterApisApiKey: encryptSecret('global_key_U1'), globalTwitterApiIoApiKey: encryptSecret('global_io_U1') },
      },
      {
        id: 'acc-b-io',
        userId: 'u1',
        handle: '@accB_io',
        isActive: true,
        normalPostEnabled: true,
        postingApiProvider: 'TWITTERAPI_IO',
        twitterApisApiKey: null,
        twitterApiIoApiKey: null, // Uses user global key!
        dailyApiLimit: 45,
        dailyPostCount: 0,
        lastPostDate: null,
        user: { globalTwitterApisApiKey: encryptSecret('global_key_U1'), globalTwitterApiIoApiKey: encryptSecret('global_io_U1') },
      },
      {
        id: 'acc-c-official',
        userId: 'u1',
        handle: '@accC_official',
        isActive: true,
        normalPostEnabled: true,
        postingApiProvider: 'OFFICIAL',
        apiKey: encryptSecret('ok1'),
        apiSecret: encryptSecret('ok2'),
        accessToken: encryptSecret('ok3'),
        accessSecret: encryptSecret('ok4'),
        twitterApisApiKey: null,
        twitterApiIoApiKey: null,
        dailyApiLimit: 45,
        dailyPostCount: 0,
        lastPostDate: null,
        user: { globalTwitterApisApiKey: null, globalTwitterApiIoApiKey: null },
      },
    ],
    stocks: [
      { id: 'st-a-ok', xAccountId: 'acc-a-apis', content: 'A normal post https://example.com', isPosted: false },
      { id: 'st-a-already', xAccountId: 'acc-a-apis', content: 'Already posted stock', isPosted: true },
      { id: 'st-b-ok', xAccountId: 'acc-b-io', content: 'B normal post', isPosted: false },
      { id: 'st-b-fail', xAccountId: 'acc-b-io', content: 'TRIGGER_401', isPosted: false },
      { id: 'st-c-off', xAccountId: 'acc-c-official', content: 'C official post', isPosted: false },
    ],
    jobs: [
      {
        id: 'j-a-ok',
        xAccountId: 'acc-a-apis',
        jobType: JobType.NORMAL_POST,
        status: JobStatus.PENDING,
        scheduledAt: new Date(Date.now() - 1000),
        attemptCount: 0,
        maxAttempts: 3,
        sourceStockId: 'st-a-ok',
        payload: { content: 'A normal post https://example.com', stockId: 'st-a-ok' },
      },
      {
        id: 'j-a-dup',
        xAccountId: 'acc-a-apis',
        jobType: JobType.NORMAL_POST,
        status: JobStatus.PENDING,
        scheduledAt: new Date(Date.now() - 1000),
        attemptCount: 0,
        maxAttempts: 3,
        sourceStockId: 'st-a-already',
        payload: { content: 'Already posted stock', stockId: 'st-a-already' },
      },
      {
        id: 'j-b-ok',
        xAccountId: 'acc-b-io',
        jobType: JobType.NORMAL_POST,
        status: JobStatus.PENDING,
        scheduledAt: new Date(Date.now() - 1000),
        attemptCount: 0,
        maxAttempts: 3,
        sourceStockId: 'st-b-ok',
        payload: { content: 'B normal post', stockId: 'st-b-ok' },
      },
      {
        id: 'j-b-fail',
        xAccountId: 'acc-b-io',
        jobType: JobType.NORMAL_POST,
        status: JobStatus.PENDING,
        scheduledAt: new Date(Date.now() - 1000),
        attemptCount: 0,
        maxAttempts: 3,
        sourceStockId: 'st-b-fail',
        payload: { content: 'TRIGGER_401', stockId: 'st-b-fail' },
      },
      {
        id: 'j-c-off',
        xAccountId: 'acc-c-official',
        jobType: JobType.NORMAL_POST,
        status: JobStatus.PENDING,
        scheduledAt: new Date(Date.now() - 1000),
        attemptCount: 0,
        maxAttempts: 3,
        sourceStockId: 'st-c-off',
        payload: { content: 'C official post', stockId: 'st-c-off' },
      },
    ],
  });

  const fullRun = await runJobWorkerCycle(
    {
      workerId: 'test-full-worker',
      maxJobsToProcess: 10,
      externalFetchMock: multiMockFetch,
      allowExternalMockDispatchForTest: true,
      posterAdapter: {
        postTweet: async () => ({ success: true, tweetId: '1950000000000000003' }),
      },
    },
    fullScenario.mockPrisma
  );

  // Verify counts: 3 succeeded (A, B, C), 1 skipped (dup), 1 failed (401)
  assert.strictEqual(fullRun.successCount, 3);
  assert.strictEqual(fullRun.skippedCount, 1);
  assert.strictEqual(fullRun.failedCount, 1);

  // Verify credential isolation: Account A used individual key, Account B used global key
  const callA = seenAuthByUrl.find((c) => c.url.includes('twitterapis.com'))!;
  const callB = seenAuthByUrl.find((c) => c.url.includes('twitterapi.io') && c.body.tweet_text === 'B normal post')!;
  assert.strictEqual(callA.auth, 'Bearer indiv_key_A', 'Account A must use its individual key');
  assert.strictEqual(callB.xApiKey, 'global_io_U1', 'Account B must use user global key');

  // Verify PostLogs recorded provider & estimated USD cost accurately
  const logA = fullScenario.postLogs.find((l) => l.xAccountId === 'acc-a-apis' && l.status === 'SUCCESS')!;
  const logB = fullScenario.postLogs.find((l) => l.xAccountId === 'acc-b-io' && l.status === 'SUCCESS')!;
  const logC = fullScenario.postLogs.find((l) => l.xAccountId === 'acc-c-official' && l.status === 'SUCCESS')!;
  assert.strictEqual(logA.apiProvider, 'TWITTER_APIS');
  assert.strictEqual(logA.apiCostUsd, 0.0016);
  assert.strictEqual(logB.apiProvider, 'TWITTERAPI_IO');
  assert.strictEqual(logB.apiCostUsd, 0.0020);
  assert.strictEqual(logC.apiProvider, 'OFFICIAL');

  // Verify stock consumption vs preservation
  assert.strictEqual(fullScenario.stocks.find((s) => s.id === 'st-a-ok')!.isPosted, true);
  assert.strictEqual(fullScenario.stocks.find((s) => s.id === 'st-b-ok')!.isPosted, true);
  assert.strictEqual(fullScenario.stocks.find((s) => s.id === 'st-c-off')!.isPosted, true);
  assert.strictEqual(fullScenario.stocks.find((s) => s.id === 'st-b-fail')!.isPosted, false, 'Failed post MUST NOT consume stock');

  // Verify duplicate job was skipped without firing external HTTP call
  assert.strictEqual(fullScenario.jobs.find((j) => j.id === 'j-a-dup')!.publishedTweetId, 'ALREADY_POSTED_SKIPPED');
  console.log('✅ PASS: Full Worker pipeline (3 providers, auth isolation, PostLog, stock, dedup) passed\n');

  // --- Test 8: Account Posting Readiness Evaluator & UI 3-Item Display ---
  console.log('--- Test 8: Account Readiness Evaluator & Settings UI Verification ---');
  const offReady = evaluateAccountPostingReadiness('OFFICIAL', {
    apiKey: 'k', apiSecret: 's', accessToken: 't', accessSecret: 'ts',
  });
  assert.strictEqual(offReady.canAutoPost, true);

  const apisReady = evaluateAccountPostingReadiness(
    'TWITTER_APIS',
    { twitterApisApiKey: null },
    { globalTwitterApisApiKey: 'enc:v1:abc' }
  );
  assert.strictEqual(apisReady.apiKeySource, 'GLOBAL');
  assert.strictEqual(apisReady.canAutoPost, false);

  const settingsUi = fs.readFileSync(
    path.join(__dirname, '../src/app/dashboard/settings/[accountId]/SettingsClientPage.tsx'),
    'utf-8'
  );
  assert(settingsUi.includes('APIキー接続状態'));
  assert(settingsUi.includes('投稿認証状態'));
  assert(settingsUi.includes('自動投稿利用可否'));
  console.log('✅ PASS: 3-item account readiness status verified in logic and UI\n');

  // --- Test 9: Production 8 Accounts READ-ONLY Non-Mutation Check ---
  console.log('--- Test 9: Production 8 Accounts READ-ONLY Preservation Check ---');
  const prisma = new PrismaClient();
  try {
    const accounts = await prisma.xAccount.findMany({ select: { handle: true, postingApiProvider: true } });
    assert.strictEqual(accounts.length, 8);
    console.log('✅ PASS: Production 8 accounts intact (READ-ONLY count=8)\n');
  } finally {
    await prisma.$disconnect();
  }

  console.log('🎉 ALL PHASE 8-34 TESTS PASSED SUCCESSFULLY!');
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
