import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCliArgs,
  runVerifyRuntime,
  executeCli,
} from '../scripts/xserver-cli-runner';
import { encryptSecret, decryptSecret } from '../src/lib/crypto';

test('parseCliArgs parses valid modes and options', () => {
  const w = parseCliArgs(['--mode=worker', '--limit=10', '--force-catchup=1']);
  assert.equal(w.mode, 'worker');
  assert.equal(w.limit, 10);
  assert.equal(w.forceCatchup, true);

  const ds = parseCliArgs(['--mode=daily-schedule', '--days=3', '--recovery=90']);
  assert.equal(ds.mode, 'daily-schedule');
  assert.equal(ds.days, 3);
  assert.equal(ds.recovery, 90);

  const hc = parseCliArgs(['--mode=health-check']);
  assert.equal(hc.mode, 'health-check');
});

test('parseCliArgs rejects unknown or missing mode', () => {
  assert.throws(() => parseCliArgs([]), /Invalid or missing --mode/);
  assert.throws(() => parseCliArgs(['--mode=unknown']), /Invalid or missing --mode/);
});

test('runVerifyRuntime passes AES-256-GCM and PrismaClient load checks', () => {
  const res = runVerifyRuntime();
  assert.equal(res.success, true);
  assert.equal(res.mode, 'verify-runtime');
  assert.equal(res.aes256GcmOk, true);
  assert.equal(res.prismaClientLoaded, true);
});

test('executeCli fails closed with zero-DB fast-exit when X_API_DISPATCH_ENABLED is false', async () => {
  const prevDispatch = process.env.X_API_DISPATCH_ENABLED;
  const prevScoped = process.env.X_SCOPED_STOCK_DISPATCH_ENABLED;
  process.env.X_API_DISPATCH_ENABLED = 'false';
  process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = 'false';

  try {
    for (const mode of ['worker', 'daily-schedule', 'auto-reply', 'auto-cleanup'] as const) {
      const res: any = await executeCli([`--mode=${mode}`]);
      assert.equal(res.success, true, `${mode} should return success=true when safely paused`);
      assert.equal(res.paused, true, `${mode} should report paused=true`);
      assert.equal(res.zeroDbFastExit, true, `${mode} should zero-DB fast-exit when paused`);
    }
  } finally {
    if (prevDispatch === undefined) delete process.env.X_API_DISPATCH_ENABLED;
    else process.env.X_API_DISPATCH_ENABLED = prevDispatch;
    if (prevScoped === undefined) delete process.env.X_SCOPED_STOCK_DISPATCH_ENABLED;
    else process.env.X_SCOPED_STOCK_DISPATCH_ENABLED = prevScoped;
  }
});

test('crypto getMasterKey trims trailing CR/LF/whitespace identically to PHP XDriverCrypto', () => {
  const baseKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  const enc = encryptSecret('byok-sample-secret', baseKey);
  assert.equal(decryptSecret(enc, baseKey + '\r'), 'byok-sample-secret');
  assert.equal(decryptSecret(enc, baseKey + '\r\n'), 'byok-sample-secret');
  assert.equal(decryptSecret(enc, '  ' + baseKey + '  '), 'byok-sample-secret');
});
