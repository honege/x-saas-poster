import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { extractAccountIdFromPathname } from '../src/lib/clientRouteParam';
import {
  ALLOWED_API_ACTIONS,
  dispatchFixedApiAction,
} from '../src/lib/cron/xserverApiActions';

const ROOT = process.cwd();

test('extractAccountIdFromPathname resolves arbitrary existing and future UUIDs without hardcoding', () => {
  const newUuid = '11111111-2222-4333-8444-555555555555';
  assert.equal(
    extractAccountIdFromPathname(`/dashboard/accounts/${newUuid}/stock/`),
    newUuid
  );
  assert.equal(
    extractAccountIdFromPathname(`/dashboard/accounts/${newUuid}/timeline`),
    newUuid
  );
  assert.equal(
    extractAccountIdFromPathname(`/dashboard/accounts/${newUuid}/queue/`),
    newUuid
  );
  assert.equal(
    extractAccountIdFromPathname(`/dashboard/accounts/${newUuid}/logs`),
    newUuid
  );
  assert.equal(
    extractAccountIdFromPathname(`/dashboard/settings/${newUuid}/`),
    newUuid
  );
  assert.equal(
    extractAccountIdFromPathname(`/dashboard/settings/${newUuid}/comments/`),
    newUuid
  );
  assert.equal(
    extractAccountIdFromPathname(`/dashboard/targets/${newUuid}`),
    newUuid
  );
  assert.equal(
    extractAccountIdFromPathname(`/dashboard/logs/${newUuid}/`),
    newUuid
  );
  assert.equal(
    extractAccountIdFromPathname(`/dashboard/normal-posts/${newUuid}`),
    newUuid
  );

  // Placeholder `_` must never leak as a real account ID
  assert.equal(extractAccountIdFromPathname('/dashboard/accounts/_/stock/'), '');
  assert.equal(extractAccountIdFromPathname('/dashboard/settings/_/'), '');
});

test('dispatchFixedApiAction strictly blocks non-allowlisted actions (no arbitrary command execution)', async () => {
  const dummyPrisma = {} as any;
  assert.equal(ALLOWED_API_ACTIONS.has('sync-schedule'), true);
  assert.equal(ALLOWED_API_ACTIONS.has('x-fetch-url'), true);
  assert.equal(ALLOWED_API_ACTIONS.has('threads-fetch-url'), true);
  assert.equal(ALLOWED_API_ACTIONS.has('import-post'), true);

  for (const bad of ['exec', 'shell', '../evil', 'rm -rf /', '']) {
    const res = await dispatchFixedApiAction(bad, {}, dummyPrisma);
    assert.equal(res.status, 400);
    assert.match(String(res.body.error || ''), /Unsupported fixed action/);
  }
});

test('dispatchFixedApiAction enforces fail-closed guards on test-post and verify-credentials', async () => {
  const prevDispatch = process.env.X_API_DISPATCH_ENABLED;
  const prevTest = process.env.X_TEST_POST_ENABLED;
  process.env.X_API_DISPATCH_ENABLED = 'false';
  process.env.X_TEST_POST_ENABLED = 'false';

  try {
    const dummyPrisma = {} as any;
    const tp = await dispatchFixedApiAction('test-post', {}, dummyPrisma);
    assert.equal(tp.status, 403);
    assert.equal(tp.body.success, false);

    const vc = await dispatchFixedApiAction(
      'verify-credentials',
      {
        apiKey: 'k',
        apiSecret: 's',
        accessToken: 't',
        accessSecret: 'ts',
        handle: '@test_safe',
      },
      dummyPrisma
    );
    assert.equal(vc.status, 200);
    assert.equal(vc.body.safeMode, true);
    assert.equal(vc.body.username, 'test_safe');
  } finally {
    if (prevDispatch === undefined) delete process.env.X_API_DISPATCH_ENABLED;
    else process.env.X_API_DISPATCH_ENABLED = prevDispatch;
    if (prevTest === undefined) delete process.env.X_TEST_POST_ENABLED;
    else process.env.X_TEST_POST_ENABLED = prevTest;
  }
});

test('Apache .htaccess and static export shells exist for all required dashboard views', () => {
  const htaccess = fs.readFileSync(
    path.join(ROOT, 'deploy', 'xserver-web', '.htaccess'),
    'utf8'
  );
  assert.match(htaccess, /RewriteRule \^api\(\/\.\*\)\?\$ api\/index\.php/);
  assert.match(htaccess, /dashboard\/accounts\/_\/\$1\/index\.html/);
  assert.match(htaccess, /dashboard\/settings\/_\/index\.html/);

  const expectedStaticShells = [
    'out/login/index.html',
    'out/dashboard/index.html',
    'out/dashboard/accounts/index.html',
    'out/dashboard/global-settings/index.html',
    'out/dashboard/add-account/index.html',
    'out/dashboard/accounts/_/stock/index.html',
    'out/dashboard/accounts/_/timeline/index.html',
    'out/dashboard/accounts/_/queue/index.html',
    'out/dashboard/accounts/_/logs/index.html',
    'out/dashboard/settings/_/index.html',
    'out/dashboard/settings/_/comments/index.html',
    'out/dashboard/targets/_/index.html',
    'out/dashboard/logs/_/index.html',
    'out/dashboard/normal-posts/_/index.html',
  ];

  for (const rel of expectedStaticShells) {
    assert.equal(
      fs.existsSync(path.join(ROOT, rel)),
      true,
      `Missing static export file: ${rel}`
    );
  }
});
