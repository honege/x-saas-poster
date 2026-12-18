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
  console.log("=== PHASE 6-15 PREFLIGHT AUDIT ===");
  const prisma = new PrismaClient({ datasources: { db: { url: getDirectUrl() } } });

  // 1. Account check
  const account = await prisma.xAccount.findUnique({ where: { id: '5d53402c-8636-4515-987d-e93d19a38824' } });
  console.log(`1. Target Account: @${account?.handle} (${account?.id}), Active: ${account?.isActive}, NormalPost: ${account?.normalPostEnabled}`);
  if (!account || !account.isActive) throw new Error("Target account not active or not found");

  // 2. New Job check
  const newJob = await prisma.postJob.findUnique({ where: { id: '7145da04-1b86-40c0-ad37-2c4ffc8640ab' } });
  console.log(`2. New Job:`, {
    id: newJob?.id,
    status: newJob?.status,
    attemptCount: newJob?.attemptCount,
    maxAttempts: newJob?.maxAttempts,
    scheduledAt: newJob?.scheduledAt.toISOString(),
    sourceStockId: newJob?.sourceStockId,
    idempotencyKey: newJob?.idempotencyKey,
  });
  if (
    !newJob ||
    newJob.status !== 'PENDING' ||
    newJob.attemptCount !== 0 ||
    newJob.maxAttempts !== 1 ||
    newJob.scheduledAt.toISOString() !== '2026-10-26T10:00:00.000Z'
  ) {
    throw new Error("New Job condition violated!");
  }

  // 3. Existing Stock check
  const stock = await prisma.normalPostStock.findUnique({ where: { id: '343b9b88-48ee-4413-ac56-d8ec9fa15d7a' } });
  console.log(`3. Existing Stock:`, {
    id: stock?.id,
    content: stock?.content,
    isPosted: stock?.isPosted,
  });
  if (!stock || stock.isPosted !== false || stock.content !== 'X-Driver 自動投稿テスト #001') {
    throw new Error("Stock condition violated!");
  }

  // 4. Old Job preservation check
  const oldJob = await prisma.postJob.findUnique({ where: { id: '370035fc-693a-44a7-93be-fa72b9b9a9b7' } });
  console.log(`4. Old Job:`, {
    id: oldJob?.id,
    status: oldJob?.status,
    attemptCount: oldJob?.attemptCount,
    maxAttempts: oldJob?.maxAttempts,
  });
  if (!oldJob || oldJob.status !== 'FAILED' || oldJob.attemptCount !== 1) {
    throw new Error("Old Job condition violated!");
  }

  // 5. Old PostLog preservation check
  const oldLog = await prisma.postLog.findUnique({ where: { id: 'e096ae1a-e8b8-466f-8ec1-c108684a2cf0' } });
  console.log(`5. Old PostLog:`, {
    id: oldLog?.id,
    status: oldLog?.status,
    xAccountId: oldLog?.xAccountId,
  });
  if (!oldLog || oldLog.status !== 'FAILED') {
    throw new Error("Old PostLog condition violated!");
  }

  // 6. Check slot execution history
  const slotLogs = await prisma.postLog.findMany({
    where: {
      replyContent: {
        contains: 'phase6_single_stock_test_20261026_retest',
      },
    },
  });
  console.log(`6. New slot execution logs count: ${slotLogs.length}`);
  if (slotLogs.length > 0) {
    throw new Error("New slot has already been used!");
  }

  await prisma.$disconnect();
  console.log("=== DB PREFLIGHT: ALL PASSED ===");
}

main().catch((err) => {
  console.error("Audit failed:", err);
  process.exit(1);
});
