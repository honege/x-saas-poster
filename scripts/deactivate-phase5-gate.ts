import { execSync } from 'child_process';

async function main() {
  console.log('=== DEACTIVATING PHASE 5-6 EXECUTION GATE ===');

  console.log('1. Turning off test dispatch switch (X_TEST_POST_ENABLED=false)...');
  execSync('npx vercel env add X_TEST_POST_ENABLED production --force --yes', {
    input: 'false',
    stdio: ['pipe', 'inherit', 'inherit'],
  });

  console.log('2. Removing ephemeral approval variables...');
  const varsToRemove = [
    'X_TEST_POST_APPROVAL_TOKEN',
    'X_TEST_POST_APPROVED_EXPIRES_AT',
    'X_TEST_POST_APPROVED_CREATED_AT',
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

  console.log('\n=== GATE DEACTIVATED AND SEALED ===');
}

main().catch((err) => {
  console.error('Deactivation failed:', err);
  process.exit(1);
});
