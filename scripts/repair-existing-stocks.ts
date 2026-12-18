import { PrismaClient } from "@prisma/client";
import { cleanCellText } from "../src/lib/stockImportService";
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
  datasources: {
    db: { url: getDirectUrl() },
  },
});

async function main() {
  const accountId = "8bdb8ad0-8eed-44ba-b8c9-042615e5608c";
  const headerStockId = "57800097-6356-4e44-8d7a-3c649a1e01a9";

  console.log(`=== Phase 8-6B: Stock Backup and Repair ===`);

  // 1. Fetch current stocks
  const currentStocks = await prisma.normalPostStock.findMany({
    where: { xAccountId: accountId },
    orderBy: [
      { createdAt: "asc" },
      { id: "asc" },
    ],
  });

  console.log(`[Backup] Found ${currentStocks.length} stocks for account ${accountId}`);

  // Save full backup to timestamped file
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupFilename = `scripts/backup_stocks_${accountId}_${timestamp}.json`;
  fs.writeFileSync(backupFilename, JSON.stringify(currentStocks, null, 2), "utf-8");
  console.log(`[Backup] Successfully saved full backup to ${backupFilename}`);

  // Also write to permanent latest backup
  const latestBackupFilename = `scripts/backup_stocks_${accountId}_latest.json`;
  fs.writeFileSync(latestBackupFilename, JSON.stringify(currentStocks, null, 2), "utf-8");
  console.log(`[Backup] Successfully saved latest backup to ${latestBackupFilename}`);

  // 2. Identify header stock
  const headerStock = currentStocks.find((s) => s.id === headerStockId);
  if (headerStock) {
    console.log(`[Header] Found target header stock: ${headerStock.id} with content: "${headerStock.content}"`);
    if (headerStock.content.trim() === "投稿" || headerStock.content.trim() === '"投稿"') {
      await prisma.normalPostStock.delete({
        where: { id: headerStockId },
      });
      console.log(`[Header] Successfully deleted header stock ${headerStockId}`);
    } else {
      console.warn(`[Header] Content does not match "投稿" ("${headerStock.content}"). Skipping deletion for safety!`);
    }
  } else {
    console.log(`[Header] Target header stock ${headerStockId} not found (already deleted or cleaned).`);
  }

  // 3. Process remaining stocks (clean outer quotes, keep inner content, emojis, createdAts)
  const remainingStocks = await prisma.normalPostStock.findMany({
    where: { xAccountId: accountId },
    orderBy: [
      { createdAt: "asc" },
      { id: "asc" },
    ],
  });

  console.log(`[Clean] Processing quotes for ${remainingStocks.length} remaining stocks...`);

  let updatedCount = 0;
  let skippedNoChangeCount = 0;

  for (const stock of remainingStocks) {
    const rawContent = stock.content;
    const cleanedContent = cleanCellText(rawContent);

    if (rawContent !== cleanedContent) {
      await prisma.normalPostStock.update({
        where: { id: stock.id },
        data: { content: cleanedContent },
      });
      updatedCount++;
    } else {
      skippedNoChangeCount++;
    }
  }

  console.log(`[Clean] Updated: ${updatedCount}, No change: ${skippedNoChangeCount}`);

  // 4. Verification
  const finalStocks = await prisma.normalPostStock.findMany({
    where: { xAccountId: accountId },
    orderBy: [
      { createdAt: "asc" },
      { id: "asc" },
    ],
  });

  const unpostedCount = finalStocks.filter((s) => !s.isPosted).length;
  const postedCount = finalStocks.filter((s) => s.isPosted).length;

  console.log(`\n=== Final Verification ===`);
  console.log(`Total count: ${finalStocks.length} (Expected: 101)`);
  console.log(`Unposted count: ${unpostedCount} (Expected: 101)`);
  console.log(`Posted count: ${postedCount} (Expected: 0)`);

  const quotesRemaining = finalStocks.filter((s) => s.content.startsWith('"') && s.content.endsWith('"'));
  console.log(`Outer quotes remaining: ${quotesRemaining.length} (Expected: 0)`);

  const nextStock = finalStocks[0];
  console.log(`Next sequential stock ID: ${nextStock?.id}`);
  console.log(`Next sequential stock content: ${nextStock?.content}`);
  console.log(`Expected target ID: ea810f43-0903-4d30-b027-9fe5b1cbc412`);
}

main().finally(() => prisma.$disconnect());
