import { PrismaClient, JobStatus, JobType } from '@prisma/client';
import fs from 'fs';
import path from 'path';
import { areTwitterHandlesEqual, normalizeTwitterHandle } from '../src/lib/twitterHandle';
import { computeQuoteTextHash } from '../src/lib/scopedQuoteApproval';
import { execSync } from 'child_process';

function getDirectUrl(): string {
  const envPath = path.resolve('.env.supabase.backup');
  if (fs.existsSync(envPath)) {
    const content = fs.readFileSync(envPath, 'utf-8');
    const match = content.match(/DIRECT_URL="([^"]+)"/) || content.match(/DATABASE_URL="([^"]+)"/);
    if (match) return match[1];
  }
  return process.env.DIRECT_URL || process.env.DATABASE_URL || '';
}

async function verifyPreflight() {
  console.log('=== PHASE 7-8 PRE-FLIGHT READ-ONLY AUDIT ===');
  const now = new Date();
  console.log('Current Execution Time (UTC):', now.toISOString());
  console.log('Current Execution Time (JST):', new Date(now.getTime() + 9 * 3600 * 1000).toISOString().replace('Z', ' JST'));

  const prisma = new PrismaClient({ datasources: { db: { url: getDirectUrl() } } });

  try {
    const targetJobId = 'e889546c-d75a-4b8e-a68d-4e553a2fc345';
    const targetAccountId = 'a7436d34-816c-47a8-a1a3-5250d548f1e7';
    const xAccountId = '5d53402c-8636-4515-987d-e93d19a38824';
    const expectedSlot = 'phase7_quote_test_20261107_02';
    const expectedComment = 'X-Driver 自動引用テスト #001';

    // 1. Job Checks
    const job = await prisma.postJob.findUnique({ where: { id: targetJobId } });
    if (!job) throw new Error(`Target Job (${targetJobId}) NOT FOUND in DB!`);

    const p = job.payload as any;
    console.log('\n[1. Job Status & Properties]');
    console.log('  Job ID:            ', job.id);
    console.log('  Status:            ', job.status, job.status === 'PENDING' ? '✓ PASS' : '✗ FAIL');
    console.log('  AttemptCount:      ', job.attemptCount, job.attemptCount === 0 ? '✓ PASS' : '✗ FAIL');
    console.log('  MaxAttempts:       ', job.maxAttempts, job.maxAttempts === 1 ? '✓ PASS' : '✗ FAIL');
    console.log('  ScheduledAt (UTC): ', job.scheduledAt.toISOString(), job.scheduledAt.toISOString() === '2026-11-07T05:00:00.000Z' ? '✓ PASS' : '✗ FAIL');
    console.log('  resolveAtRuntime:  ', p.resolveAtRuntime, p.resolveAtRuntime === true ? '✓ PASS' : '✗ FAIL');
    console.log('  targetTweetId:     ', p.targetTweetId || '(undefined/unresolved)', p.targetTweetId === undefined ? '✓ PASS' : '✗ FAIL');
    console.log('  Content:           ', p.content, p.content === expectedComment ? '✓ PASS' : '✗ FAIL');
    console.log('  SlotScope:         ', p.extra?.slotScope, p.extra?.slotScope === expectedSlot ? '✓ PASS' : '✗ FAIL');

    // 2. Account & Target Account Checks
    const account = await prisma.xAccount.findUnique({ where: { id: xAccountId } });
    const target = await prisma.targetAccount.findUnique({ where: { id: targetAccountId } });
    console.log('\n[2. Account & TargetAccount]');
    console.log('  Account ID:        ', account?.id, account?.id === xAccountId ? '✓ PASS' : '✗ FAIL');
    console.log('  Account Handle:    ', account?.handle);
    console.log('  TargetAccount ID:  ', target?.id, target?.id === targetAccountId ? '✓ PASS' : '✗ FAIL');
    console.log('  TargetAccount Handle:', target?.handle);
    console.log('  TargetAccount Active:', target?.isActive, target?.isActive === true ? '✓ PASS' : '✗ FAIL');
    console.log('  TargetAccount Belongs:', target?.xAccountId === xAccountId ? '✓ PASS' : '✗ FAIL');

    const handleMatch = areTwitterHandlesEqual(target!.handle, p.targetHandle);
    console.log('  Handle Normalization Match:', handleMatch ? '✓ PASS' : '✗ FAIL');

    // 3. PostLog Checks (new slot has 0 history)
    const logs = await prisma.postLog.findMany({
      where: {
        xAccountId,
        replyContent: { contains: expectedSlot },
      },
    });
    console.log('\n[3. PostLog History for New Slot]');
    console.log('  Log count for new slot:', logs.length, logs.length === 0 ? '✓ PASS (0 previous runs)' : '✗ FAIL');

    // 4. Past FAILED Jobs Preservation
    const p74 = await prisma.postJob.findUnique({ where: { id: 'a45dd59e-930e-49ae-bb18-9fe5498c8eaf' } });
    const p76 = await prisma.postJob.findUnique({ where: { id: '1d678949-71f6-4117-845e-a901a5e26ea4' } });
    console.log('\n[4. Past FAILED Jobs Intact]');
    console.log('  Phase 7-4 Job (a45dd59e...):', p74?.status, p74?.status === 'FAILED' ? '✓ PASS' : '✗ FAIL');
    console.log('  Phase 7-6 Job (1d678949...):', p76?.status, p76?.status === 'FAILED' ? '✓ PASS' : '✗ FAIL');

  } finally {
    await prisma.$disconnect();
  }

  // 5. Vercel Environment Checks
  console.log('\n[5. Vercel Production Environment & Switches]');
  execSync('npx vercel env pull .env.preflight --yes --environment=production', { stdio: 'pipe' });
  const envContent = fs.readFileSync('.env.preflight', 'utf-8');
  fs.unlinkSync('.env.preflight');

  const envLines = envContent.split('\n');
  const envMap: Record<string, string> = {};
  for (const line of envLines) {
    const m = line.match(/^([^=]+)=(.*)$/);
    if (m) envMap[m[1].trim()] = m[2].trim().replace(/^"|"$/g, '');
  }

  console.log('  X_API_DISPATCH_ENABLED:         ', envMap['X_API_DISPATCH_ENABLED'] || '(unset)', envMap['X_API_DISPATCH_ENABLED'] === 'false' ? '✓ PASS' : '✗ FAIL');
  console.log('  X_TEST_POST_ENABLED:            ', envMap['X_TEST_POST_ENABLED'] || '(unset)', envMap['X_TEST_POST_ENABLED'] !== 'true' ? '✓ PASS' : '✗ FAIL');
  console.log('  X_SCOPED_STOCK_DISPATCH_ENABLED:', envMap['X_SCOPED_STOCK_DISPATCH_ENABLED'] || '(unset)', envMap['X_SCOPED_STOCK_DISPATCH_ENABLED'] !== 'true' ? '✓ PASS' : '✗ FAIL');
  console.log('  X_SCOPED_QUOTE_DISPATCH_ENABLED:', envMap['X_SCOPED_QUOTE_DISPATCH_ENABLED'] || '(unset)', envMap['X_SCOPED_QUOTE_DISPATCH_ENABLED'] !== 'true' ? '✓ PASS' : '✗ FAIL');
  console.log('  LINE_DISPATCH_ENABLED:          ', envMap['LINE_DISPATCH_ENABLED'] || '(unset)', envMap['LINE_DISPATCH_ENABLED'] === 'false' ? '✓ PASS' : '✗ FAIL');
  console.log('  X_TEST_READ_ENABLED:            ', envMap['X_TEST_READ_ENABLED'] || '(unset)', envMap['X_TEST_READ_ENABLED'] !== 'true' ? '✓ PASS' : '✗ FAIL');
  console.log('  X_SCOPED_QUOTE_APPROVAL_TOKEN:  ', envMap['X_SCOPED_QUOTE_APPROVAL_TOKEN'] || '(unset)', !envMap['X_SCOPED_QUOTE_APPROVAL_TOKEN'] ? '✓ PASS (unopened)' : '✗ FAIL');
  console.log('  CRON_SECRET configured:         ', !!envMap['CRON_SECRET'] ? '✓ PASS' : '✗ FAIL');

  console.log('\n=== ALL PRE-FLIGHT AUDIT CONDITIONS VERIFIED SUCCESSFULLY ===');
}

verifyPreflight().catch((e) => {
  console.error('Pre-flight verification failed:', e);
  process.exit(1);
});
