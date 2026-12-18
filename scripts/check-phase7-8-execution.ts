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

async function checkJob() {
  const prisma = new PrismaClient({ datasources: { db: { url: getDirectUrl() } } });

  try {
    const jobId = 'e889546c-d75a-4b8e-a68d-4e553a2fc345';
    const job = await prisma.postJob.findUnique({ where: { id: jobId } });
    const logs = await prisma.postLog.findMany({
      where: { xAccountId: '5d53402c-8636-4515-987d-e93d19a38824' },
      orderBy: { createdAt: 'desc' },
      take: 3,
    });

    console.log('--- Current Job Status ---');
    console.log('Status:      ', job?.status);
    console.log('AttemptCount:', job?.attemptCount);
    console.log('Payload:     ', JSON.stringify(job?.payload, null, 2));
    console.log('ErrorCode:   ', job?.errorCode);
    console.log('ErrorMessage:', job?.errorMessage);
    console.log('PublishedTweetId:', job?.publishedTweetId);

    console.log('\n--- Recent PostLogs ---');
    console.log(JSON.stringify(logs, null, 2));

    return { status: job?.status, job };
  } finally {
    await prisma.$disconnect();
  }
}

checkJob().catch(console.error);
