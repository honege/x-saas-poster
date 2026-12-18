import { execSync, spawnSync } from 'child_process';
import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import { prisma } from '../src/lib/prisma';
import fs from 'fs';

async function main() {
  console.log('=== [Phase 8-16] Step 7: Setting X_API_DISPATCH_ENABLED=true ===\n');

  // Safety pre-check: verify ALL accounts in DB are currently OFF
  const accounts = await prisma.xAccount.findMany();
  for (const acc of accounts) {
    if (acc.normalPostEnabled !== false) {
      throw new Error(`ABORT: Account ${acc.handle} is NOT OFF (normalPostEnabled=${acc.normalPostEnabled})! All accounts must be OFF before setting gate.`);
    }
  }
  console.log('✓ Pre-check confirmed: ALL accounts are strictly OFF in DB.\n');

  // Set X_API_DISPATCH_ENABLED=true in Vercel Production
  console.log('Setting X_API_DISPATCH_ENABLED=true in Vercel Production...');
  
  // First remove any existing value
  spawnSync('npx.cmd', ['vercel', 'env', 'rm', 'X_API_DISPATCH_ENABLED', 'production', '--yes'], {
    shell: true,
    stdio: 'ignore',
    encoding: 'utf-8',
    cwd: process.cwd(),
  });

  // Then add fresh value 'true'
  const addRes = spawnSync('npx.cmd', ['vercel', 'env', 'add', 'X_API_DISPATCH_ENABLED', 'production'], {
    shell: true,
    input: 'true\n',
    encoding: 'utf-8',
    cwd: process.cwd(),
  });

  console.log(`Add result status: ${addRes.status}`);
  if (addRes.stderr) console.log(`Add stderr: ${addRes.stderr}`);
  if (addRes.stdout) console.log(`Add stdout: ${addRes.stdout}`);

  // Verify by pulling env
  console.log('Verifying production env value...');
  execSync('npx.cmd vercel env pull .env.vcheck_p816 --yes --environment=production', {
    cwd: process.cwd(),
    encoding: 'utf-8',
  });

  const content = fs.readFileSync('.env.vcheck_p816', 'utf-8');
  fs.unlinkSync('.env.vcheck_p816');

  const match = content.match(/^X_API_DISPATCH_ENABLED=(.*)$/m);
  const val = match ? match[1].trim().replace(/^"|"$/g, '') : null;
  console.log(`Pulled X_API_DISPATCH_ENABLED from production: "${val}"`);

  if (val !== 'true') {
    throw new Error(`CRITICAL: Expected X_API_DISPATCH_ENABLED=true, but got "${val}"`);
  }
  console.log('✓ Confirmed: Production environment variable X_API_DISPATCH_ENABLED is now "true".\n');
}

main().catch((err) => {
  console.error('Failed:', err);
  process.exit(1);
}).finally(() => prisma.$disconnect());
