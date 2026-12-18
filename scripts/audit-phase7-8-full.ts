import { PrismaClient } from '@prisma/client';
import fs from 'fs';
import path from 'path';

function getDirectUrl(): string {
  const envPath = path.resolve('.env.supabase.backup');
  if (fs.existsSync(envPath)) {
    const content = fs.readFileSync(envPath, 'utf-8');
    const match = content.match(/DIRECT_URL="([^"]+)"/) || content.match(/DATABASE_URL="([^"]+)"/);
    if (match) return match[1];
  }
  return process.env.DIRECT_URL || process.env.DATABASE_URL || '';
}

async function auditFull() {
  const prisma = new PrismaClient({ datasources: { db: { url: getDirectUrl() } } });

  try {
    const jobId = 'e889546c-d75a-4b8e-a68d-4e553a2fc345';
    const job = await prisma.postJob.findUnique({ where: { id: jobId } });
    const log = await prisma.postLog.findFirst({
      where: {
        xAccountId: '5d53402c-8636-4515-987d-e93d19a38824',
        replyContent: { contains: 'phase7_quote_test_20261107_02' },
      },
    });

    const targetAccount = await prisma.targetAccount.findUnique({
      where: { id: 'a7436d34-816c-47a8-a1a3-5250d548f1e7' },
    });

    // Check past FAILED jobs
    const p74 = await prisma.postJob.findUnique({ where: { id: 'a45dd59e-930e-49ae-bb18-9fe5498c8eaf' } });
    const p76 = await prisma.postJob.findUnique({ where: { id: '1d678949-71f6-4117-845e-a901a5e26ea4' } });

    console.log('=== AUDIT RESULTS ===');
    console.log('1. Target Job:');
    console.log('   ID:           ', job?.id);
    console.log('   Status:       ', job?.status);
    console.log('   AttemptCount: ', job?.attemptCount, '/', job?.maxAttempts);
    console.log('   ErrorCode:    ', job?.errorCode);
    console.log('   ErrorMessage: ', job?.errorMessage);
    console.log('   TargetTweetId:', (job?.payload as any)?.targetTweetId);
    console.log('   TargetText:   ', (job?.payload as any)?.extra?.targetTweetText);
    console.log('   ResolvedAt:   ', (job?.payload as any)?.extra?.resolvedAt);
    console.log('   ReadCostUsd:  ', (job?.payload as any)?.extra?.readCostUsd);

    console.log('\n2. Execution PostLog:');
    console.log('   ID:           ', log?.id);
    console.log('   Status:       ', log?.status);
    console.log('   OriginalPostId (Quoted Tweet ID):', log?.originalPostId);
    console.log('   NewPostId (Published Tweet ID): ', log?.newPostId);
    console.log('   ReplyContent: ', log?.replyContent);
    console.log('   CreatedAt:    ', log?.createdAt.toISOString());

    console.log('\n3. TargetAccount:');
    console.log('   xUserId:      ', targetAccount?.xUserId);

    console.log('\n4. Past Jobs Preserved:');
    console.log('   Phase 7-4 Job:', p74?.id, p74?.status, p74?.attemptCount);
    console.log('   Phase 7-6 Job:', p76?.id, p76?.status, p76?.attemptCount);

  } finally {
    await prisma.$disconnect();
  }
}

auditFull().catch(console.error);
