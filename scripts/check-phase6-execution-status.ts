import { PrismaClient } from '@prisma/client';
import fs from 'fs';
import path from 'path';

function getDirectUrl(): string {
  const envPath = path.resolve('.env.supabase.backup');
  const content = fs.readFileSync(envPath, 'utf-8');
  const match = content.match(/DIRECT_URL="([^"]+)"/) || content.match(/DATABASE_URL="([^"]+)"/);
  return match![1];
}

async function main() {
  const prisma = new PrismaClient({ datasources: { db: { url: getDirectUrl() } } });

  const job = await prisma.postJob.findUnique({
    where: { id: '7145da04-1b86-40c0-ad37-2c4ffc8640ab' },
  });

  const stock = await prisma.normalPostStock.findUnique({
    where: { id: '343b9b88-48ee-4413-ac56-d8ec9fa15d7a' },
  });

  const logs = await prisma.postLog.findMany({
    where: {
      xAccountId: '5d53402c-8636-4515-987d-e93d19a38824',
    },
    orderBy: { createdAt: 'desc' },
    take: 3,
  });

  console.log(JSON.stringify({
    job: {
      id: job?.id,
      status: job?.status,
      attemptCount: job?.attemptCount,
      maxAttempts: job?.maxAttempts,
      publishedTweetId: job?.publishedTweetId,
      errorCode: job?.errorCode,
      errorMessage: job?.errorMessage,
      updatedAt: job?.updatedAt?.toISOString(),
    },
    stock: {
      id: stock?.id,
      isPosted: stock?.isPosted,
    },
    latestLogs: logs.map(l => ({
      id: l.id,
      status: l.status,
      newPostId: l.newPostId,
      replyContent: l.replyContent?.slice(0, 80),
      createdAt: l.createdAt?.toISOString(),
    })),
  }, null, 2));

  await prisma.$disconnect();
}

main().catch(console.error);
