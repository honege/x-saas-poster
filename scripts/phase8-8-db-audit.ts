import { PrismaClient } from "@prisma/client";
import * as fs from "fs";

function getDirectUrl(): string {
  const envPath = ".env.supabase.backup";
  if (fs.existsSync(envPath)) {
    const content = fs.readFileSync(envPath, "utf-8");
    const match = content.match(/DIRECT_URL="([^"]+)"/) || content.match(/DATABASE_URL="([^"]+)"/);
    if (match) return match[1];
  }
  const vcheckPath = ".env.vcheck";
  if (fs.existsSync(vcheckPath)) {
    const content = fs.readFileSync(vcheckPath, "utf-8");
    const match = content.match(/DIRECT_URL="?([^"\n\r]+)"?/) || content.match(/DATABASE_URL="?([^"\n\r]+)"?/);
    if (match) return match[1];
  }
  return process.env.DIRECT_URL || process.env.DATABASE_URL || "";
}

const prisma = new PrismaClient({
  datasources: { db: { url: getDirectUrl() } },
});

async function main() {
  console.log("=== Phase 8-8 DB READ-ONLY Audit ===");

  // 1. Accounts
  const accounts = await prisma.xAccount.findMany({
    select: {
      id: true,
      handle: true,
      isActive: true,
      normalPostEnabled: true,
      normalPostOrder: true,
      normalPostInterval: true,
      normalPostFluctuation: true,
      dailyPostCount: true,
      dailyApiLimit: true,
    },
  });
  console.log(`\n[Accounts] Total: ${accounts.length}`);
  for (const acc of accounts) {
    console.log(`  - @${acc.handle} (${acc.id})`);
    console.log(`    isActive: ${acc.isActive}, normalPostEnabled: ${acc.normalPostEnabled}`);
    console.log(`    order: ${acc.normalPostOrder}, fluctuation: ${acc.normalPostFluctuation}m, dailyCount: ${acc.dailyPostCount}/${acc.dailyApiLimit}`);
  }

  // 2. Stocks
  for (const acc of accounts) {
    const totalStocks = await prisma.normalPostStock.count({ where: { xAccountId: acc.id } });
    const pendingStocks = await prisma.normalPostStock.count({ where: { xAccountId: acc.id, isPosted: false } });
    const postedStocks = await prisma.normalPostStock.count({ where: { xAccountId: acc.id, isPosted: true } });
    console.log(`\n[Stocks for @${acc.handle}] Total: ${totalStocks}, Pending: ${pendingStocks}, Posted: ${postedStocks}`);
  }

  // 3. PostJobs summary by status & type
  const jobs = await prisma.postJob.findMany({
    orderBy: { scheduledAt: "asc" },
  });
  console.log(`\n[PostJobs] Total: ${jobs.length}`);

  const byStatus: Record<string, number> = {};
  const byType: Record<string, number> = {};
  for (const j of jobs) {
    byStatus[j.status] = (byStatus[j.status] || 0) + 1;
    byType[j.jobType] = (byType[j.jobType] || 0) + 1;
  }
  console.log("  By Status:", byStatus);
  console.log("  By Type:", byType);

  // 4. Detailed PENDING jobs
  const pendingJobs = jobs.filter((j) => j.status === "PENDING");
  console.log(`\n[PENDING Jobs Detail] Count: ${pendingJobs.length}`);
  for (const j of pendingJobs) {
    const scheduledAtJst = new Date(j.scheduledAt.getTime() + 9 * 3600000).toISOString();
    console.log(`  - Job ${j.id}: type=${j.jobType}, account=${j.xAccountId}, scheduledAtUtc=${j.scheduledAt.toISOString()}, scheduledAtJst=${scheduledAtJst}, sourceStockId=${j.sourceStockId}`);
  }

  // 5. FAILED / UNKNOWN jobs
  const failedJobs = jobs.filter((j) => j.status === "FAILED");
  console.log(`\n[FAILED Jobs Count]: ${failedJobs.length}`);
  for (const j of failedJobs) {
    console.log(`  - Job ${j.id}: type=${j.jobType}, errorCode=${j.errorCode}, errorMessage=${j.errorMessage}`);
  }
}

main().finally(() => prisma.$disconnect());
