import { execSync } from 'child_process';

async function main() {
  console.log('=== DEACTIVATING PHASE 6 SCOPED STOCK EXECUTION GATE ===');

  console.log('1. Turning off scoped stock dispatch switch (X_SCOPED_STOCK_DISPATCH_ENABLED=false)...');
  execSync('npx vercel env add X_SCOPED_STOCK_DISPATCH_ENABLED production --force --yes', {
    input: 'false',
    stdio: ['pipe', 'inherit', 'inherit'],
  });

  console.log('2. Removing ephemeral approval variables...');
  const varsToRemove = [
    'X_SCOPED_STOCK_APPROVAL_TOKEN',
    'X_SCOPED_STOCK_APPROVED_EXPIRES_AT',
    'X_SCOPED_STOCK_APPROVED_CREATED_AT',
    'X_SCOPED_STOCK_APPROVED_STOCK_ID',
    'X_SCOPED_STOCK_APPROVED_JOB_ID',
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

  console.log('\n=== PHASE 6 GATE DEACTIVATED AND SEALED ===');
}

main().catch((err) => {
  console.error('Deactivation failed:', err);
  process.exit(1);
});
