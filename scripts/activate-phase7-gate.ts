import { execSync } from 'child_process';
import { createScopedQuoteApprovalConfig, DEFAULT_PHASE7_APPROVED_ACCOUNT_ID, DEFAULT_PHASE7_SLOT_SCOPE } from '../src/lib/scopedQuoteApproval';

function setVercelEnv(name: string, value: string, sensitive = false) {
  const sensFlag = sensitive ? '--sensitive' : '';
  execSync(`npx vercel env add ${name} production --force ${sensFlag} --yes`, {
    input: value,
    stdio: ['pipe', 'inherit', 'inherit'],
  });
}

async function main() {
  console.log('=== ACTIVATING PHASE 7 SCOPED QUOTE EXECUTION GATE ===');

  const accountId = process.env.TEST_PHASE7_ACCOUNT_ID || '5d53402c-8636-4515-987d-e93d19a38824';
  const targetHandle = process.env.TEST_PHASE7_TARGET_HANDLE || 'rurutannnnnn107';
  const jobId = process.env.TEST_PHASE7_JOB_ID || 'e889546c-d75a-4b8e-a68d-4e553a2fc345';
  const commentText = process.env.TEST_PHASE7_COMMENT_TEXT || 'X-Driver 自動引用テスト #001';
  const slotScope = process.env.TEST_PHASE7_SLOT_SCOPE || 'phase7_quote_test_20261107_02';

  const config = createScopedQuoteApprovalConfig({
    now: new Date(),
    durationMinutes: 15,
    accountId,
    targetHandle,
    jobId: jobId || undefined,
    text: commentText,
    slotScope,
  });

  console.log('1. Setting X_SCOPED_QUOTE_APPROVAL_TOKEN via secure stdin pipe (--sensitive)...');
  setVercelEnv('X_SCOPED_QUOTE_APPROVAL_TOKEN', config.token, true);

  console.log('2. Setting timestamps, IDs, and slot configuration via closed stdin pipe...');
  setVercelEnv('X_SCOPED_QUOTE_APPROVED_CREATED_AT', config.createdAtIso);
  setVercelEnv('X_SCOPED_QUOTE_APPROVED_EXPIRES_AT', config.expiresAtIso);
  setVercelEnv('X_SCOPED_QUOTE_APPROVED_ACCOUNT_ID', config.accountId);
  if (config.targetHandle) {
    setVercelEnv('X_SCOPED_QUOTE_APPROVED_TARGET_HANDLE', config.targetHandle);
  }
  if (config.jobId) {
    setVercelEnv('X_SCOPED_QUOTE_APPROVED_JOB_ID', config.jobId);
  }
  setVercelEnv('X_SCOPED_QUOTE_APPROVED_TEXT_HASH', config.textHash);
  setVercelEnv('X_SCOPED_QUOTE_SLOT_SCOPE', config.slotScope);
  setVercelEnv('X_SCOPED_QUOTE_DISPATCH_ENABLED', 'true');

  console.log('3. Triggering production deployment to bake environment variables...');
  execSync('npx vercel --prod --yes', {
    input: '',
    stdio: ['pipe', 'inherit', 'inherit'],
  });

  console.log('\n=== PHASE 7 GATE ACTIVATED SUCCESSFULLY ===');
  console.log(`Target Account: @yamadam0001 (${config.accountId})`);
  console.log(`Target Quote Handle: @${config.targetHandle}`);
  console.log(`Approved Comment:    ${config.text}`);
  console.log(`Approved Slot:       ${config.slotScope}`);
  console.log(`Window TTL:          15 minutes (Expires at: ${config.expiresAtIso})`);
  console.log('Token is stored securely in Vercel as sensitive (not displayed).');
}

main().catch((err) => {
  console.error('Phase 7 activation failed:', err);
  process.exit(1);
});
