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

async function run() {
  const accountId = "8bdb8ad0-8eed-44ba-b8c9-042615e5608c";
  const total = await prisma.normalPostStock.count({ where: { xAccountId: accountId } });
  const pending = await prisma.normalPostStock.count({ where: { xAccountId: accountId, isPosted: false } });
  const posted = await prisma.normalPostStock.count({ where: { xAccountId: accountId, isPosted: true } });
  const first = await prisma.normalPostStock.findFirst({
    where: { xAccountId: accountId, isPosted: false },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  console.log("=== Current DB State ===");
  console.log("Total:", total);
  console.log("Pending (Unposted):", pending);
  console.log("Posted:", posted);
  console.log("First Stock ID (Next to Post):", first?.id);
  console.log("First Stock Content:", first?.content);
  console.log("First Stock CreatedAt:", first?.createdAt.toISOString());
}

run().finally(() => prisma.$disconnect());
