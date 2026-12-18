import { PrismaClient, JobType, JobStatus } from "@prisma/client";
import { computeStockTextHash, createScopedStockApprovalConfig } from "../src/lib/scopedStockApproval";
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
  const content = "レジで噛む😇たった一言なのに帰るまで反省してる😂💀";
  const textHash = computeStockTextHash(content);

  console.log("=== Creating Phase 8-7 Single PostJob ===");

  // Verify Stock exists and unposted
  const stock = await prisma.normalPostStock.findUnique({
    where: { id: stockId },
  });
  if (!stock || stock.isPosted || stock.content !== content) {
    throw new Error(`Stock verification failed: isPosted=${stock?.isPosted}, content="${stock?.content}"`);
  }

  // Set scheduledAt to 2 minutes in the future from now
  const now = new Date();
  // Target: exactly +2.5 minutes (to allow Vercel env update and next Cron minute)
  const scheduledAt = new Date(now.getTime() + 150 * 1000); // 2.5 minutes ahead
  // Round to start of minute for clean cron pick
  scheduledAt.setSeconds(0, 0);

  const idempotencyKey = `phase8_7_single:${accountId}:${stockId}:${scheduledAt.getTime()}`;

  const job = await prisma.postJob.create({
    data: {
      xAccountId: accountId,
      sourceStockId: stockId,
      jobType: JobType.NORMAL_POST,
      status: JobStatus.PENDING,
      scheduledAt,
      idempotencyKey,
      maxAttempts: 1,
      attemptCount: 0,
      payload: {
        content,
        sourceStockId: stockId,
        xAccountId: accountId,
        jobType: JobType.NORMAL_POST,
        extra: {
          phase: "Phase 8-7",
          textHash,
          scheduledAtUtc: scheduledAt.toISOString(),
          scheduledAtJst: new Date(scheduledAt.getTime() + 9 * 3600000).toISOString(),
        },
      },
    },
  });

  console.log(`[Job Created] ID: ${job.id}`);
  console.log(`[Job Created] ScheduledAt UTC: ${job.scheduledAt.toISOString()}`);
  console.log(`[Job Created] ScheduledAt JST: ${new Date(job.scheduledAt.getTime() + 9 * 3600000).toISOString()}`);
  console.log(`[Job Created] Content: "${content}"`);
  console.log(`[Job Created] TextHash: ${textHash}`);

  // Create Approval Config (15 minutes window)
  const approvalConfig = createScopedStockApprovalConfig({
    now,
    durationMinutes: 15,
    accountId,
    stockId,
    jobId: job.id,
    text: content,
  });

  const approvalInfo = {
    jobId: job.id,
    xAccountId: accountId,
    stockId,
    content,
    textHash,
    scheduledAtUtc: job.scheduledAt.toISOString(),
    scheduledAtJst: new Date(job.scheduledAt.getTime() + 9 * 3600000).toISOString(),
    approvalToken: approvalConfig.token,
    createdAtIso: approvalConfig.createdAtIso,
    expiresAtIso: approvalConfig.expiresAtIso,
  };

  fs.writeFileSync("scripts/phase8_7_approval.json", JSON.stringify(approvalInfo, null, 2), "utf-8");
  console.log("[Approval] Saved approval info to scripts/phase8_7_approval.json");
}

main().finally(() => prisma.$disconnect());
