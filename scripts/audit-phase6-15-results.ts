import { PrismaClient } from '@prisma/client';
import fs from 'fs';
import path from 'path';

function getDirectUrl(): string {
  const envPath = path.resolve('.env.supabase.backup');
  const content = fs.readFileSync(envPath, 'utf-8');
  const match = content.match(/DIRECT_URL="([^"]+)"/) || content.match(/DATABASE_URL="([^"]+)"/);
  return match![1];
}

async function audit() {
  console.log("=== PHASE 6-15 READ-ONLY POST-EXECUTION AUDIT ===");
  const prisma = new PrismaClient({ datasources: { db: { url: getDirectUrl() } } });

  // 1. Target Account
  const acc = await prisma.xAccount.findUnique({
    where: { id: '5d53402c-8636-4515-987d-e93d19a38824' },
  });
  console.log("\n[1] Target Account:", {
    id: acc?.id,
    handle: acc?.handle,
    isActive: acc?.isActive,
  });

  // 2. New Job (7145da04-1b86-40c0-ad37-2c4ffc8640ab)
  const newJob = await prisma.postJob.findUnique({
    where: { id: '7145da04-1b86-40c0-ad37-2c4ffc8640ab' },
  });
  console.log("\n[2] Retest Job:", {
    id: newJob?.id,
    status: newJob?.status,
    attemptCount: newJob?.attemptCount,
    maxAttempts: newJob?.maxAttempts,
    publishedTweetId: newJob?.publishedTweetId,
    errorCode: newJob?.errorCode,
    errorMessage: newJob?.errorMessage,
    lockedAt: newJob?.lockedAt?.toISOString(),
    publishedAt: newJob?.publishedAt?.toISOString(),
    updatedAt: newJob?.updatedAt?.toISOString(),
  });

  // 3. Stock (343b9b88-48ee-4413-ac56-d8ec9fa15d7a)
  const stock = await prisma.normalPostStock.findUnique({
    where: { id: '343b9b88-48ee-4413-ac56-d8ec9fa15d7a' },
  });
  console.log("\n[3] Stock:", {
    id: stock?.id,
    content: stock?.content,
    isPosted: stock?.isPosted,
  });

  // 4. New PostLog
  const newPostLogs = await prisma.postLog.findMany({
    where: {
      xAccountId: '5d53402c-8636-4515-987d-e93d19a38824',
      replyContent: { contains: 'phase6_single_stock_test_20261026_retest' },
    },
  });
  console.log("\n[4] Retest Slot PostLogs count:", newPostLogs.length);
  for (const log of newPostLogs) {
    console.log("   - Log Details:", {
      id: log.id,
      postType: log.postType,
      status: log.status,
      newPostId: log.newPostId,
      replyContent: log.replyContent,
      createdAt: log.createdAt.toISOString(),
    });
  }

  // 5. Old FAILED records preservation check
  const oldJob = await prisma.postJob.findUnique({
    where: { id: '370035fc-693a-44a7-93be-fa72b9b9a9b7' },
  });
  const oldLog = await prisma.postLog.findUnique({
    where: { id: 'e096ae1a-e8b8-466f-8ec1-c108684a2cf0' },
  });
  console.log("\n[5] Preserved Historical Records:");
  console.log("   - Old Job 370035fc... :", {
    status: oldJob?.status,
    attempts: `${oldJob?.attemptCount}/${oldJob?.maxAttempts}`,
    errorCode: oldJob?.errorCode,
  });
  console.log("   - Old Log e096ae1a... :", {
    status: oldLog?.status,
    newPostId: oldLog?.newPostId,
    replyContent: oldLog?.replyContent?.slice(0, 60),
  });

  // 6. Total Jobs & other accounts audit
  const totalJobs = await prisma.postJob.count();
  const allAccounts = await prisma.xAccount.findMany({ select: { id: true, handle: true } });
  console.log("\n[6] Global Audit:");
  console.log(`   - Total PostJobs in DB: ${totalJobs}`);
  console.log(`   - Total XAccounts: ${allAccounts.length}`);

  await prisma.$disconnect();
  console.log("\n=== AUDIT COMPLETE ===");
}

audit().catch(console.error);
