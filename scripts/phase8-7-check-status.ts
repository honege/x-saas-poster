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

async function checkJobStatus() {
  const approval = JSON.parse(fs.readFileSync("scripts/phase8_7_approval.json", "utf-8"));
  const jobId = approval.jobId;
  const stockId = approval.stockId;
  const accountId = approval.xAccountId;

  const job = await prisma.postJob.findUnique({
    where: { id: jobId },
  });

  const stock = await prisma.normalPostStock.findUnique({
    where: { id: stockId },
  });

  const postLogs = await prisma.postLog.findMany({
    where: { xAccountId: accountId },
    orderBy: { createdAt: "desc" },
    take: 3,
  });

  console.log("=== Job & DB Status Check ===");
  console.log("Job ID:", job?.id);
  console.log("Job Status:", job?.status);
  console.log("Job AttemptCount:", job?.attemptCount);
  console.log("Job WorkerId:", job?.workerId);
  console.log("Job ErrorCode:", job?.errorCode);
  console.log("Job ErrorMessage:", job?.errorMessage);
  console.log("Stock ID:", stock?.id);
  console.log("Stock isPosted:", stock?.isPosted);
  console.log("Recent PostLogs:", postLogs.map((l) => ({
    id: l.id,
    postType: l.postType,
    status: l.status,
    newPostId: l.newPostId,
    createdAt: l.createdAt.toISOString(),
  })));
}

checkJobStatus().finally(() => prisma.$disconnect());
