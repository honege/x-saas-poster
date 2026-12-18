import { execSync } from 'child_process';
import { createScopedStockApprovalConfig } from '../src/lib/scopedStockApproval';

function setVercelEnv(name: string, value: string, sensitive = false) {
  const sensFlag = sensitive ? '--sensitive' : '';
  execSync(`npx vercel env add ${name} production --force ${sensFlag} --yes`, {
    input: value,
    stdio: ['pipe', 'inherit', 'inherit'],
  });
}

async function main() {
  console.log('=== ACTIVATING PHASE 6 SCOPED STOCK EXECUTION GATE ===');

  const config = createScopedStockApprovalConfig({
    now: new Date(),
    durationMinutes: 15,
    accountId: '5d53402c-8636-4515-987d-e93d19a38824',
    stockId: '343b9b88-48ee-4413-ac56-d8ec9fa15d7a',
    jobId: '7145da04-1b86-40c0-ad37-2c4ffc8640ab',
    text: 'X-Driver 自動投稿テスト #001',
    slotScope: 'phase6_single_stock_test_20261026_retest',
  });

  console.log('1. Setting X_SCOPED_STOCK_APPROVAL_TOKEN via secure stdin pipe (--sensitive)...');
  setVercelEnv('X_SCOPED_STOCK_APPROVAL_TOKEN', config.token, true);

  console.log('2. Setting timestamps, IDs, and slot configuration via closed stdin pipe...');
  setVercelEnv('X_SCOPED_STOCK_APPROVED_CREATED_AT', config.createdAtIso);
  setVercelEnv('X_SCOPED_STOCK_APPROVED_EXPIRES_AT', config.expiresAtIso);
  setVercelEnv('X_SCOPED_STOCK_APPROVED_ACCOUNT_ID', config.accountId);
  setVercelEnv('X_SCOPED_STOCK_APPROVED_STOCK_ID', config.stockId);
  setVercelEnv('X_SCOPED_STOCK_APPROVED_JOB_ID', config.jobId);
  setVercelEnv('X_SCOPED_STOCK_APPROVED_TEXT_HASH', config.textHash);
  setVercelEnv('X_SCOPED_STOCK_SLOT_SCOPE', config.slotScope);
  setVercelEnv('X_SCOPED_STOCK_DISPATCH_ENABLED', 'true');

  console.log('3. Triggering production deployment to bake environment variables...');
  execSync('npx vercel --prod --yes', {
    input: '',
    stdio: ['pipe', 'inherit', 'inherit'],
  });

  console.log('\n=== GATE ACTIVATED SUCCESSFULLY ===');
  console.log(`Target Account: @yamadam0001 (${config.accountId})`);
  console.log(`Approved Text:  ${config.text}`);
  console.log(`Approved Slot:  ${config.slotScope}`);
  console.log(`Window TTL:     15 minutes (Expires at: ${config.expiresAtIso})`);
  console.log('Token is stored securely in Vercel as sensitive (not displayed).');
  console.log('In the Web UI, leave the approval token field BLANK (server verifies automatically).');
}

main().catch((err) => {
  console.error('Activation failed:', err);
  process.exit(1);
});
