import { execSync } from 'child_process';
import crypto from 'crypto';

function setVercelEnv(name: string, value: string, sensitive = false) {
  const sensFlag = sensitive ? '--sensitive' : '';
  execSync(`npx vercel env add ${name} production --force ${sensFlag} --yes`, {
    input: value,
    stdio: ['pipe', 'inherit', 'inherit'],
  });
}

async function main() {
  console.log('=== ACTIVATING PHASE 5-6 EXECUTION GATE ===');
  const token = 'appr_' + crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  const expiresAt = now + 15 * 60 * 1000;
  const accountId = '5d53402c-8636-4515-987d-e93d19a38824';
  const text = 'X-Driver 接続テスト';
  const textHash = crypto.createHash('sha256').update(text.trim(), 'utf8').digest('hex').toLowerCase();
  const slotScope = 'phase5_single_test_20261022';

  console.log('1. Setting X_TEST_POST_APPROVAL_TOKEN via secure stdin pipe (--sensitive)...');
  setVercelEnv('X_TEST_POST_APPROVAL_TOKEN', token, true);

  console.log('2. Setting timestamps and slot configuration via closed stdin pipe...');
  setVercelEnv('X_TEST_POST_APPROVED_CREATED_AT', String(now));
  setVercelEnv('X_TEST_POST_APPROVED_EXPIRES_AT', String(expiresAt));
  setVercelEnv('X_TEST_POST_APPROVED_ACCOUNT_ID', accountId);
  setVercelEnv('X_TEST_POST_APPROVED_TEXT_HASH', textHash);
  setVercelEnv('X_TEST_POST_SLOT_SCOPE', slotScope);
  setVercelEnv('X_TEST_POST_ENABLED', 'true');

  console.log('3. Triggering production deployment to bake environment variables...');
  execSync('npx vercel --prod --yes', {
    input: '',
    stdio: ['pipe', 'inherit', 'inherit'],
  });

  console.log('\n=== GATE ACTIVATED SUCCESSFULLY ===');
  console.log(`Target Account: @yamadam0001 (${accountId})`);
  console.log(`Approved Text:  ${text}`);
  console.log(`Approved Slot:  ${slotScope}`);
  console.log(`Window TTL:     15 minutes (Expires at: ${new Date(expiresAt).toISOString()})`);
  console.log('Token is stored securely in Vercel as sensitive (not displayed).');
  console.log('In the Web UI, leave the approval token field BLANK (server verifies automatically).');
}

main().catch((err) => {
  console.error('Activation failed:', err);
  process.exit(1);
});
