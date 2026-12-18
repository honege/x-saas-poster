import { execSync } from 'child_process';

async function main() {
  console.log('=== DEACTIVATING PHASE 7 SCOPED QUOTE EXECUTION GATE ===');

  console.log('1. Turning off scoped quote dispatch switch (X_SCOPED_QUOTE_DISPATCH_ENABLED=false)...');
  execSync('npx vercel env add X_SCOPED_QUOTE_DISPATCH_ENABLED production --force --yes', {
    input: 'false',
    stdio: ['pipe', 'inherit', 'inherit'],
  });

  console.log('2. Removing ephemeral approval variables...');
  const varsToRemove = [
    'X_SCOPED_QUOTE_APPROVAL_TOKEN',
    'X_SCOPED_QUOTE_APPROVED_EXPIRES_AT',
    'X_SCOPED_QUOTE_APPROVED_CREATED_AT',
    'X_SCOPED_QUOTE_APPROVED_ACCOUNT_ID',
    'X_SCOPED_QUOTE_APPROVED_TARGET_HANDLE',
    'X_SCOPED_QUOTE_APPROVED_JOB_ID',
    'X_SCOPED_QUOTE_APPROVED_TARGET_TWEET_ID',
    'X_SCOPED_QUOTE_APPROVED_TEXT_HASH',
    'X_SCOPED_QUOTE_SLOT_SCOPE',
  ];

  for (const v of varsToRemove) {
    try {
      execSync(`npx vercel env rm ${v} production --yes`, {
        input: '',
        stdio: ['pipe', 'inherit', 'inherit'],
      });
    } catch {}
  }

  console.log('3. Triggering production redeployment to seal the gate...');
  execSync('npx vercel --prod --yes', {
    input: '',
    stdio: ['pipe', 'inherit', 'inherit'],
  });

  console.log('\n=== PHASE 7 GATE DEACTIVATED AND SEALED ===');
}

main().catch((err) => {
  console.error('Phase 7 deactivation failed:', err);
  process.exit(1);
});
