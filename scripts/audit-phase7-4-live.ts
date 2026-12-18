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
  console.log("=== COMPREHENSIVE READ-ONLY AUDIT FOR PHASE 7-4 ===");
  const prisma = new PrismaClient({ datasources: { db: { url: getDirectUrl() } } });

  const accountId = '5d53402c-8636-4515-987d-e93d19a38824';

  // 1. All TargetAccounts
  const targetAccounts = await prisma.targetAccount.findMany({
    where: { xAccountId: accountId },
  });
  console.log(`\n[TargetAccount] Count: ${targetAccounts.length}`);
  for (const t of targetAccounts) {
    console.log(JSON.stringify(t));
  }

  // 2. All PostJobs for account
  const postJobs = await prisma.postJob.findMany({
    where: { xAccountId: accountId },
    orderBy: { createdAt: 'desc' },
  });
  console.log(`\n[PostJob for @yamadam0001] Count: ${postJobs.length}`);
  for (const j of postJobs) {
    console.log(JSON.stringify({
      id: j.id,
      jobType: j.jobType,
      status: j.status,
      scheduledAt: j.scheduledAt,
      idempotencyKey: j.idempotencyKey,
      attemptCount: j.attemptCount,
      maxAttempts: j.maxAttempts,
      errorCode: j.errorCode,
      errorMessage: j.errorMessage,
      publishedTweetId: j.publishedTweetId,
      createdAt: j.createdAt,
      updatedAt: j.updatedAt,
      payload: j.payload,
    }));
  }

  // 3. All PostLogs for account
  const postLogs = await prisma.postLog.findMany({
    where: { xAccountId: accountId },
    orderBy: { createdAt: 'desc' },
  });
  console.log(`\n[PostLog for @yamadam0001] Count: ${postLogs.length}`);
  for (const l of postLogs) {
    console.log(JSON.stringify(l));
  }

  // 4. Any TargetTweetStock
  const tweetStocks = await prisma.targetTweetStock.findMany({
    where: { xAccountId: accountId },
  });
  console.log(`\n[TargetTweetStock] Count: ${tweetStocks.length}`);
  for (const s of tweetStocks) {
    console.log(JSON.stringify(s));
  }

  // 5. Any Jobs across ALL accounts with slot or handle 'rurutannnnnn107' or created/scheduled around 2026-10-27
  const quoteJobsAll = await prisma.postJob.findMany({
    where: {
      OR: [
        { jobType: 'QUOTE_POST' },
        { idempotencyKey: { contains: 'rurutannnnnn107' } },
        { idempotencyKey: { contains: 'phase7' } },
      ],
    },
    orderBy: { createdAt: 'desc' },
  });
  console.log(`\n[All Quote / Phase7 Jobs Across DB] Count: ${quoteJobsAll.length}`);
  for (const q of quoteJobsAll) {
    console.log(JSON.stringify(q));
  }

  await prisma.$disconnect();
}

main().catch((e) => {
  console.error("Audit error:", e);
  process.exit(1);
});
