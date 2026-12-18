import { PrismaClient } from "@prisma/client";
import { cleanCellText, isHeaderRow } from "../src/lib/stockImportService";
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
  const stocks = await prisma.normalPostStock.findMany({
    where: { xAccountId: accountId },
    orderBy: [
      { createdAt: "asc" },
      { id: "asc" },
    ],
  });

  console.log(`Total stocks found: ${stocks.length}`);

  let headerCount = 0;
  let quoteStripCount = 0;
  let unchangeCount = 0;

  const diffReport = stocks.map((s, idx) => {
    const isHeader = isHeaderRow(s.content) || s.content.trim() === "投稿" || s.content.trim() === '"投稿"';
    const cleaned = cleanCellText(s.content);
    const hasDiff = s.content !== cleaned;

    if (isHeader) {
      headerCount++;
    } else if (hasDiff) {
      quoteStripCount++;
    } else {
      unchangeCount++;
    }

    return {
      index: idx,
      id: s.id,
      createdAt: s.createdAt.toISOString(),
      action: isHeader ? "DELETE_HEADER" : hasDiff ? "CLEAN_QUOTES" : "NO_CHANGE",
      original: s.content,
      cleaned: isHeader ? "(DELETE)" : cleaned,
    };
  });

  console.log(`Summary:`);
  console.log(`  Header deletion candidates: ${headerCount}`);
  console.log(`  Quote clean candidates: ${quoteStripCount}`);
  console.log(`  No change: ${unchangeCount}`);

  fs.writeFileSync("scripts/existing_stocks_diff.json", JSON.stringify(diffReport, null, 2), "utf-8");
  console.log("Saved diff to scripts/existing_stocks_diff.json");
}

main().finally(() => prisma.$disconnect());
