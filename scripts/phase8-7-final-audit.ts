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
  const accountId = "8bdb8ad0-8eed-44ba-b8c9-042615e5608c";
  const stockId = "ea810f43-0903-4d30-b027-9fe5b1cbc412";
  const approval = JSON.parse(fs.readFileSync("scripts/phase8_7_approval.json", "utf-8"));
  const jobId = approval.jobId;

  console.log("=== Phase 8-7 Final Audit ===");

  // 1. Target Job Audit
  const job = await prisma.postJob.findUnique({
    where: { id: jobId },
  });
  console.log("[Job Audit]");
  console.log("  ID:", job?.id);
  console.log("  Status:", job?.status);
  console.log("  ScheduledAt UTC:", job?.scheduledAt.toISOString());
  console.log("  ScheduledAt JST:", job ? new Date(job.scheduledAt.getTime() + 9 * 3600000).toISOString() : "");
  console.log("  AttemptCount:", job?.attemptCount);
  console.log("  PublishedTweetId:", job?.publishedTweetId);
  console.log("  ErrorCode:", job?.errorCode);
  console.log("  UpdatedAt UTC:", job?.updatedAt.toISOString());
  console.log("  UpdatedAt JST:", job ? new Date(job.updatedAt.getTime() + 9 * 3600000).toISOString() : "");

  // 2. PostLog Audit
  const latestLog = await prisma.postLog.findFirst({
    where: { xAccountId: accountId },
    orderBy: { createdAt: "desc" },
  });
  console.log("[PostLog Audit]");
  console.log("  ID:", latestLog?.id);
  console.log("  Status:", latestLog?.status);
  console.log("  PostType:", latestLog?.postType);
  console.log("  NewPostId (TweetId):", latestLog?.newPostId);
  console.log("  CreatedAt UTC:", latestLog?.createdAt.toISOString());
  console.log("  CreatedAt JST:", latestLog ? new Date(latestLog.createdAt.getTime() + 9 * 3600000).toISOString() : "");

  // 3. Stock Conservation Audit
  const allStocks = await prisma.normalPostStock.findMany({
    where: { xAccountId: accountId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const unpostedStocks = allStocks.filter((s) => !s.isPosted);
  const postedStocks = allStocks.filter((s) => s.isPosted);

  console.log("[Stock Conservation Audit]");
  console.log("  Total Stocks:", allStocks.length, "(Expected: 101)");
  console.log("  Unposted Stocks:", unpostedStocks.length, "(Expected: 100)");
  console.log("  Posted Stocks:", postedStocks.length, "(Expected: 1)");
  console.log("  Posted Stock ID:", postedStocks[0]?.id);
  console.log("  Posted Stock Content:", postedStocks[0]?.content);
  console.log("  Posted Stock Matches Target:", postedStocks[0]?.id === stockId);

  // Check remaining 100 stocks
  const anyOtherPosted = unpostedStocks.some((s) => s.isPosted);
  console.log("  Other 100 Stocks Intact and Unposted:", !anyOtherPosted && unpostedStocks.length === 100);

  // 4. Other Account Audit (@yamadam0001)
  const yamadaAccount = await prisma.xAccount.findFirst({
    where: { handle: "yamadam0001" },
  });
  if (yamadaAccount) {
    const yamadaStocks = await prisma.normalPostStock.findMany({
      where: { xAccountId: yamadaAccount.id },
    });
    const yamadaJobs = await prisma.postJob.findMany({
      where: { xAccountId: yamadaAccount.id },
    });
    console.log("[Yamada Account Audit]");
    console.log("  Stocks Count:", yamadaStocks.length);
    console.log("  Jobs Count:", yamadaJobs.length);
  }

  // 5. Total PostJobs in Database
  const totalJobs = await prisma.postJob.count();
  console.log("[Global Jobs Count]:", totalJobs);
}

main().finally(() => prisma.$disconnect());
