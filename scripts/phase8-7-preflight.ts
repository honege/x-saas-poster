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

async function preflightCheck() {
  const accountId = "8bdb8ad0-8eed-44ba-b8c9-042615e5608c";
  const stockId = "ea810f43-0903-4d30-b027-9fe5b1cbc412";
  const expectedContent = "レジで噛む😇たった一言なのに帰るまで反省してる😂💀";

  console.log("=== Phase 8-7 Preflight Audit ===");

  // 1. Account Check
  const account = await prisma.xAccount.findUnique({
    where: { id: accountId },
  });
  if (!account) {
    throw new Error(`Account not found: ${accountId}`);
  }
  console.log(`[Account] Found: ${account.handle} (ID: ${account.id})`);
  console.log(`[Account] Active: ${account.isActive}, BYOK Keys: apiKey=${Boolean(account.apiKey)}, apiSecret=${Boolean(account.apiSecret)}, accessToken=${Boolean(account.accessToken)}, accessSecret=${Boolean(account.accessSecret)}`);

  // 2. Target Stock Check
  const targetStock = await prisma.normalPostStock.findUnique({
    where: { id: stockId },
  });
  if (!targetStock) {
    throw new Error(`Target stock not found: ${stockId}`);
  }
  console.log(`[Stock] ID: ${targetStock.id}`);
  console.log(`[Stock] Content: "${targetStock.content}"`);
  console.log(`[Stock] Expected Content: "${expectedContent}"`);
  console.log(`[Stock] Content Match: ${targetStock.content === expectedContent}`);
  console.log(`[Stock] isPosted: ${targetStock.isPosted} (Expected: false)`);
  console.log(`[Stock] MediaUrls: "${targetStock.mediaUrls || ""}" (Expected: empty/null)`);
  console.log(`[Stock] ReplyContent: "${targetStock.replyContent || ""}" (Expected: empty/null)`);
  console.log(`[Stock] ReplyMediaUrls: "${targetStock.replyMediaUrls || ""}" (Expected: empty/null)`);

  if (targetStock.content !== expectedContent) {
    throw new Error(`Content mismatch! DB="${targetStock.content}", Expected="${expectedContent}"`);
  }
  if (targetStock.isPosted !== false) {
    throw new Error(`Stock already posted!`);
  }
  if (targetStock.mediaUrls || targetStock.replyContent || targetStock.replyMediaUrls) {
    throw new Error(`Stock has media or reply!`);
  }

  // 3. Existing Jobs for Target Stock
  const existingJobs = await prisma.postJob.findMany({
    where: { sourceStockId: stockId },
  });
  console.log(`[Jobs] Existing jobs for stock: ${existingJobs.length}`);
  if (existingJobs.length > 0) {
    console.log(`[Jobs] Details:`, existingJobs.map((j) => ({ id: j.id, status: j.status, scheduledAt: j.scheduledAt })));
  }

  // 4. Other Stocks Count & State
  const allStocks = await prisma.normalPostStock.findMany({
    where: { xAccountId: accountId },
  });
  const unpostedStocks = allStocks.filter((s) => !s.isPosted);
  const postedStocks = allStocks.filter((s) => s.isPosted);
  console.log(`[All Stocks] Total: ${allStocks.length} (Expected: 101)`);
  console.log(`[All Stocks] Unposted: ${unpostedStocks.length} (Expected: 101)`);
  console.log(`[All Stocks] Posted: ${postedStocks.length} (Expected: 0)`);

  // 5. Existing PostLogs for Target Account
  const postLogs = await prisma.postLog.findMany({
    where: { xAccountId: accountId },
    orderBy: { createdAt: "desc" },
    take: 5,
  });
  console.log(`[PostLogs] Recent logs for account: ${postLogs.length}`);

  // 6. Other Account (@yamadam0001) Check
  const yamadaAccount = await prisma.xAccount.findFirst({
    where: { handle: "yamadam0001" },
  });
  if (yamadaAccount) {
    const yamadaStocks = await prisma.normalPostStock.findMany({
      where: { xAccountId: yamadaAccount.id },
    });
    console.log(`[Yamada Account] Handle: ${yamadaAccount.handle}, Stocks: ${yamadaStocks.length}`);
  }

  console.log("=== Preflight Audit Passed Successfully ===");
}

preflightCheck().finally(() => prisma.$disconnect());
