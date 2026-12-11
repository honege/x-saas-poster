import Papa from "papaparse";
import { PrismaClient, NormalPostStock } from "@prisma/client";
import { prisma as defaultPrisma } from "./prisma";

export interface RawCsvStockInput {
  content: string;
  mediaUrls?: string | null;
  replyContent?: string | null;
  replyMediaUrls?: string | null;
}

export interface ImportNormalPostStocksResult {
  success: boolean;
  insertedCount: number;
  skippedDuplicateCount: number;
  skippedEmptyOrHeaderCount: number;
  insertedStocks: NormalPostStock[];
}

export const KNOWN_CONTENT_HEADER_LABELS = new Set([
  "content",
  "text",
  "本文",
  "投稿",
  "投稿本文",
  "メイン投稿文",
  "投稿内容",
  "post",
  "tweet",
  "ツイート",
  "ポスト",
  "つぶやき",
]);

export const KNOWN_MEDIA_HEADER_LABELS = new Set([
  "media",
  "mediaurl",
  "mediaurls",
  "画像",
  "画像url",
  "メディア",
]);

export const KNOWN_REPLY_HEADER_LABELS = new Set([
  "reply",
  "replycontent",
  "返信",
  "返信本文",
  "ツリー",
  "リプライ",
]);

/**
 * Cleans a cell's raw text:
 * 1. Strips UTF-8 BOM (\uFEFF)
 * 2. Trims leading/trailing whitespace
 * 3. Safely strips outer wrapping quotes (`^"(.*)"$`) if present
 * 4. Restores RFC 4180 escaped double quotes (`""` -> `"`)
 * Preserves all Japanese characters, emojis, and valid quotes within text.
 */
export function cleanCellText(raw: string | null | undefined): string {
  if (raw == null) return "";
  let text = String(raw).replace(/^\uFEFF/, "").trim();
  if (!text) return "";

  // If wrapped in outer quotes, strip outer pair
  if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) {
    text = text.slice(1, -1).trim();
  }

  // Restore RFC 4180 escaped quotes ("" -> ")
  text = text.replace(/""/g, '"');

  return text;
}

/**
 * Checks if a parsed row is a CSV header row.
 */
export function isHeaderRow(
  firstCell: string,
  secondCell?: string,
  thirdCell?: string
): boolean {
  const norm1 = firstCell.toLowerCase().replace(/[\s_-]/g, "");
  if (KNOWN_CONTENT_HEADER_LABELS.has(norm1)) {
    return true;
  }
  if (secondCell) {
    const norm2 = secondCell.toLowerCase().replace(/[\s_-]/g, "");
    if (KNOWN_MEDIA_HEADER_LABELS.has(norm2)) {
      return true;
    }
  }
  if (thirdCell) {
    const norm3 = thirdCell.toLowerCase().replace(/[\s_-]/g, "");
    if (KNOWN_REPLY_HEADER_LABELS.has(norm3)) {
      return true;
    }
  }
  return false;
}

/**
 * Parses a CSV string into RawCsvStockInput rows following the X-Driver 4-column format:
 * Col A (0): content (Required)
 * Col B (1): mediaUrls (Optional, comma-separated)
 * Col C (2): replyContent (Optional, self-reply thread text)
 * Col D (3): replyMediaUrls (Optional, comma-separated)
 */
export function parseStockCsvString(csvText: string): {
  rows: RawCsvStockInput[];
  skippedEmptyOrHeaderCount: number;
} {
  const parsed = Papa.parse<string[]>(csvText, {
    skipEmptyLines: true,
  });

  const rows: RawCsvStockInput[] = [];
  let skippedEmptyOrHeaderCount = 0;

  for (let i = 0; i < parsed.data.length; i++) {
    const row = parsed.data[i];
    if (!Array.isArray(row) || row.length === 0) {
      skippedEmptyOrHeaderCount++;
      continue;
    }

    const cleanContent = cleanCellText(row[0]);
    const cleanMedia = cleanCellText(row[1]);
    const cleanReply = cleanCellText(row[2]);
    const cleanReplyMedia = cleanCellText(row[3]);

    if (!cleanContent) {
      skippedEmptyOrHeaderCount++;
      continue;
    }

    // Skip optional header row on line 0
    if (i === 0 && isHeaderRow(cleanContent, cleanMedia, cleanReply)) {
      skippedEmptyOrHeaderCount++;
      continue;
    }

    rows.push({
      content: cleanContent,
      mediaUrls: cleanMedia || null,
      replyContent: cleanReply || null,
      replyMediaUrls: cleanReplyMedia || null,
    });
  }

  return { rows, skippedEmptyOrHeaderCount };
}

/**
 * Imports normal post stocks for a specific XAccount with strict account isolation
 * and duplicate content prevention (both intra-batch and against existing DB stocks).
 */
export async function importNormalPostStocks(
  params: {
    xAccountId: string;
    stocks: RawCsvStockInput[];
  },
  prisma: PrismaClient = defaultPrisma
): Promise<ImportNormalPostStocksResult> {
  const { xAccountId, stocks } = params;

  // 1. Fetch existing stocks for this specific account to prevent duplicate registration
  const existingStocks = await prisma.normalPostStock.findMany({
    where: { xAccountId },
    select: { content: true },
  });

  const existingContentSet = new Set(
    existingStocks.map((s) => cleanCellText(s.content))
  );

  const seenInBatch = new Set<string>();
  const uniqueToInsert: RawCsvStockInput[] = [];
  let skippedDuplicateCount = 0;
  let skippedEmptyOrHeaderCount = 0;

  for (let i = 0; i < stocks.length; i++) {
    const item = stocks[i];
    const cleanContent = cleanCellText(item?.content);

    if (!cleanContent) {
      skippedEmptyOrHeaderCount++;
      continue;
    }

    const cleanMedia = cleanCellText(item?.mediaUrls);
    const cleanReply = cleanCellText(item?.replyContent);
    const cleanReplyMedia = cleanCellText(item?.replyMediaUrls);

    // Skip header row if passed into import
    if (i === 0 && isHeaderRow(cleanContent, cleanMedia, cleanReply)) {
      skippedEmptyOrHeaderCount++;
      continue;
    }

    if (existingContentSet.has(cleanContent) || seenInBatch.has(cleanContent)) {
      skippedDuplicateCount++;
      continue;
    }

    seenInBatch.add(cleanContent);
    uniqueToInsert.push({
      content: cleanContent,
      mediaUrls: cleanMedia || null,
      replyContent: cleanReply || null,
      replyMediaUrls: cleanReplyMedia || null,
    });
  }

  const insertedStocks: NormalPostStock[] = [];
  for (const stockData of uniqueToInsert) {
    const created = await prisma.normalPostStock.create({
      data: {
        xAccountId,
        content: stockData.content,
        mediaUrls: stockData.mediaUrls ?? null,
        replyContent: stockData.replyContent ?? null,
        replyMediaUrls: stockData.replyMediaUrls ?? null,
        isPosted: false,
      },
    });
    insertedStocks.push(created);
  }

  return {
    success: true,
    insertedCount: insertedStocks.length,
    skippedDuplicateCount,
    skippedEmptyOrHeaderCount,
    insertedStocks,
  };
}
