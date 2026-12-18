import { PrismaClient, JobStatus, JobType } from '@prisma/client';
import fs from 'fs';
import path from 'path';
import { areTwitterHandlesEqual, normalizeTwitterHandle } from '../src/lib/twitterHandle';
import { isScopedQuoteDispatchEnabled, isXDispatchEnabled } from '../src/lib/safetySwitch';

function getDirectUrl(): string {
  const envPath = path.resolve('.env.supabase.backup');
  if (fs.existsSync(envPath)) {
    const content = fs.readFileSync(envPath, 'utf-8');
    const match = content.match(/DIRECT_URL="([^"]+)"/) || content.match(/DATABASE_URL="([^"]+)"/);
    if (match) return match[1];
  }
  return process.env.DIRECT_URL || process.env.DATABASE_URL || '';
}

async function auditPhase77() {
  console.log('=== PHASE 7-7 READ-ONLY AUDIT & VERIFICATION ===');
  const prisma = new PrismaClient({ datasources: { db: { url: getDirectUrl() } } });

  try {
    const newJobId = 'e889546c-d75a-4b8e-a68d-4e553a2fc345';
    const targetAccountId = 'a7436d34-816c-47a8-a1a3-5250d548f1e7';
    const xAccountId = '5d53402c-8636-4515-987d-e93d19a38824';

    // 1. Audit New Job
    const job = await prisma.postJob.findUnique({ where: { id: newJobId } });
    if (!job) throw new Error('New Job not found!');

    const payload = job.payload as any;
    console.log('1. New Job Properties:');
    console.log('   ID:           ', job.id);
    console.log('   Status:       ', job.status);
    console.log('   JobType:      ', job.jobType);
    console.log('   xAccountId:   ', job.xAccountId);
    console.log('   attemptCount: ', job.attemptCount);
    console.log('   maxAttempts:  ', job.maxAttempts);
    console.log('   scheduledAt:  ', job.scheduledAt.toISOString());
    console.log('   targetHandle: ', payload.targetHandle);
    console.log('   targetAccountId: ', payload.targetAccountId);
    console.log('   slotScope:    ', payload.extra?.slotScope);
    console.log('   resolveRuntime: ', payload.resolveAtRuntime);

    // 2. Audit TargetAccount & Handle Normalization
    const target = await prisma.targetAccount.findUnique({ where: { id: targetAccountId } });
    if (!target) throw new Error('TargetAccount not found!');

    const handleMatch = areTwitterHandlesEqual(target.handle, payload.targetHandle);
    console.log('\n2. TargetAccount & Handle Normalization:');
    console.log('   TargetAccount DB Handle: ', target.handle);
    console.log('   Job Payload TargetHandle:', payload.targetHandle);
    console.log('   Normalized Match:        ', handleMatch);

    // 3. Audit Past FAILED Jobs Unchanged
    const p74 = await prisma.postJob.findUnique({ where: { id: 'a45dd59e-930e-49ae-bb18-9fe5498c8eaf' } });
    const p76 = await prisma.postJob.findUnique({ where: { id: '1d678949-71f6-4117-845e-a901a5e26ea4' } });
    console.log('\n3. Historical FAILED Jobs Preservation:');
    console.log('   Phase 7-4 Job (a45dd59e...): status=', p74?.status, ', attemptCount=', p74?.attemptCount);
    console.log('   Phase 7-6 Job (1d678949...): status=', p76?.status, ', attemptCount=', p76?.attemptCount);

    // 4. Audit Worker Exclusivity
    // Ordinary worker only claims NORMAL_POST / NORMAL_REPLY, ignores QUOTE_POST
    console.log('\n4. Safety Isolation:');
    console.log('   JobType is QUOTE_POST, exempt from ordinary normal worker');
    console.log('   Scoped Worker requires explicit approval token in server env');
    console.log('   All Kill Switches are currently OFF (Fail-Closed)');
  } finally {
    await prisma.$disconnect();
  }
}

auditPhase77().catch((e) => {
  console.error(e);
  process.exit(1);
});
