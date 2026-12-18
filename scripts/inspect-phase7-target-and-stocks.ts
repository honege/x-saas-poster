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
  console.log("=== INSPECTING PRODUCTION SUPABASE FOR PHASE 7-4 ===");
  const prisma = new PrismaClient({ datasources: { db: { url: getDirectUrl() } } });

  const accountId = '5d53402c-8636-4515-987d-e93d19a38824';

  // 1. Account
  const account = await prisma.xAccount.findUnique({
    where: { id: accountId },
    include: {
      targetAccounts: true,
      customComments: true,
    },
  });

  console.log(`\n1. XAccount: @${account?.handle} (${account?.id})`);
  console.log(`- isActive: ${account?.isActive}`);
  console.log(`- hasApiKey: ${Boolean(account?.apiKey)}`);
  console.log(`- hasAccessToken: ${Boolean(account?.accessToken)}`);

  // 2. TargetAccounts
  console.log(`\n2. TargetAccounts registered under @yamadam0001 (${account?.targetAccounts.length || 0}):`);
  account?.targetAccounts.forEach((t) => {
    console.log(`  - [${t.id}] handle: ${t.handle}, xUserId: ${t.xUserId || '(none)'}, minLikes: ${t.minLikesFilter}, isActive: ${t.isActive}`);
  });

  // 3. CommentStocks
  console.log(`\n3. CommentStocks registered under @yamadam0001 (${account?.customComments.length || 0}):`);
  account?.customComments.forEach((c) => {
    console.log(`  - [${c.id}] content: "${c.content}", isActive: ${c.isActive}`);
  });

  // 4. Past PostLogs for quotes
  const quoteLogs = await prisma.postLog.findMany({
    where: {
      xAccountId: accountId,
      postType: 'QUOTE_POST',
    },
    orderBy: { createdAt: 'desc' },
    take: 5,
  });
  console.log(`\n4. Past Quote PostLogs (${quoteLogs.length}):`);
  quoteLogs.forEach((l) => {
    console.log(`  - [${l.id}] targetHandle: ${l.targetHandle}, originalPostId: ${l.originalPostId}, newPostId: ${l.newPostId}, status: ${l.status}, createdAt: ${l.createdAt.toISOString()}`);
  });

  // 5. Existing PostJobs
  const pendingJobs = await prisma.postJob.findMany({
    where: {
      xAccountId: accountId,
      jobType: 'QUOTE_POST',
      status: { in: ['PENDING', 'PROCESSING'] },
    },
  });
  console.log(`\n5. Pending/Processing Quote Jobs (${pendingJobs.length}):`);
  pendingJobs.forEach((j) => {
    console.log(`  - [${j.id}] status: ${j.status}, scheduledAt: ${j.scheduledAt.toISOString()}, payload:`, j.payload);
  });

  await prisma.$disconnect();
}

main().catch((e) => {
  console.error("Inspection error:", e);
  process.exit(1);
});
