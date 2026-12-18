import { execSync } from 'child_process';

const raw = execSync('npx vercel env pull .env.vcheck --yes --environment=production', {
  cwd: process.cwd(),
  encoding: 'utf-8',
});

import fs from 'fs';
const content = fs.readFileSync('.env.vcheck', 'utf-8');
fs.unlinkSync('.env.vcheck');

const lines = content.split('\n');
const envMap: Record<string, string> = {};
for (const line of lines) {
  const match = line.match(/^([^=]+)=(.*)$/);
  if (match) {
    envMap[match[1].trim()] = match[2].trim().replace(/^"|"$/g, '');
  }
}

console.log('--- Production Kill Switches Verification ---');
console.log('X_API_DISPATCH_ENABLED:', envMap['X_API_DISPATCH_ENABLED']);
console.log('X_TEST_POST_ENABLED:', envMap['X_TEST_POST_ENABLED']);
console.log('X_SCOPED_STOCK_DISPATCH_ENABLED:', envMap['X_SCOPED_STOCK_DISPATCH_ENABLED']);
console.log('X_SCOPED_QUOTE_DISPATCH_ENABLED:', envMap['X_SCOPED_QUOTE_DISPATCH_ENABLED']);
console.log('LINE_DISPATCH_ENABLED:', envMap['LINE_DISPATCH_ENABLED']);
console.log('X_TEST_READ_ENABLED:', envMap['X_TEST_READ_ENABLED'] || '(unset = false)');
console.log('X_SCOPED_QUOTE_APPROVAL_TOKEN:', envMap['X_SCOPED_QUOTE_APPROVAL_TOKEN'] || '(unset)');
console.log('X_SCOPED_QUOTE_APPROVED_JOB_ID:', envMap['X_SCOPED_QUOTE_APPROVED_JOB_ID'] || '(unset)');
