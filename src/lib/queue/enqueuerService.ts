import { PrismaClient, JobStatus, JobType, PostJob } from "@prisma/client";
import { prisma as defaultPrisma } from "../prisma";
import { createPostJob } from "./jobQueueService";
import { generateIdempotencyKey } from "./idempotency";
import { JobPayloadSnapshot } from "./types";

export type StockCategory = "NORMAL" | "BUZZ";
export type StockLineType = "TEXT_A" | "TEXT_B" | "MEDIA" | "ALL";

export interface EnqueueNormalPostOptions {
  xAccountId: string;
  scheduledAt: Date;
  category?: StockCategory; // NORMAL or BUZZ
  stockType?: StockLineType; // Optional strict line filter (never falls back across lines)
  order?: "RANDOM" | "SEQUENTIAL";
  customTextOverride?: string;
  customIdempotencyKey?: string;
}

export interface EnqueueResult {
  success: boolean;
  job?: PostJob;
  skippedReason?: string;
  sourceStockId?: string;
  snapshotContent?: string;
}

/**
 * Selects an unposted stock item, freezes snapshot payload, and creates a PostJob.
 * Enforces NO RE-SELECTION at worker execution time (Payload is permanently frozen).
 */
export async function enqueueNormalPost(
  options: EnqueueNormalPostOptions,
  prisma: PrismaClient = defaultPrisma
): Promise<EnqueueResult> {
  const { xAccountId, scheduledAt, category = "NORMAL", stockType, order = "RANDOM" } = options;

  // 1. Check account exists (minimal column select to reduce DB egress)
  const account = await prisma.xAccount.findUnique({
    where: { id: xAccountId },
    select: { id: true },
  });

  if (!account) {
    return { success: false, skippedReason: "ACCOUNT_NOT_FOUND" };
  }

  // 2. Fetch unposted stock candidates (only required fields)
  // Strict stockType filtering: if a line has 0 stocks, NEVER replenish from another line.
  const whereClause: any = {
    xAccountId,
    isPosted: false,
  };
  if (stockType === "TEXT_A" || stockType === "TEXT_B" || stockType === "MEDIA") {
    whereClause.stockType = stockType;
  }
  const unpostedStocks = await prisma.normalPostStock.findMany({
    where: whereClause,
    select: {
      id: true,
      content: true,
      mediaUrls: true,
      replyContent: true,
      replyMediaUrls: true,
      stockType: true,
    },
    orderBy: [
      { createdAt: "asc" },
      { id: "asc" },
    ],
  });

  if (unpostedStocks.length === 0) {
    return { success: false, skippedReason: "NO_UNPOSTED_STOCK_AVAILABLE" };
  }

  // 3. Prevent duplicate reservation: fetch only sourceStockId (exclude heavy payload JSON)
  const existingJobs = await prisma.postJob.findMany({
    where: {
      xAccountId,
      status: { in: [JobStatus.PENDING, JobStatus.PROCESSING] },
      sourceStockId: { not: null },
    },
    select: {
      sourceStockId: true,
    },
  });

  const alreadyReservedStockIds = new Set(
    existingJobs.map((j) => j.sourceStockId).filter((id): id is string => Boolean(id))
  );

  const availableCandidates = unpostedStocks.filter((s) => !alreadyReservedStockIds.has(s.id));

  if (availableCandidates.length === 0) {
    return { success: false, skippedReason: "ALL_STOCKS_ALREADY_RESERVED" };
  }

  // 4. Select stock item according to order (RANDOM or SEQUENTIAL)
  let selectedStock = availableCandidates[0];
  if (order === "RANDOM" && availableCandidates.length > 1) {
    const randomIndex = Math.floor(Math.random() * availableCandidates.length);
    selectedStock = availableCandidates[randomIndex];
  }

  // 5. Freeze payload snapshot permanently (NO re-randomization during worker execution)
  const mediaUrlsArray = selectedStock.mediaUrls
    ? selectedStock.mediaUrls.split(",").map((u) => u.trim()).filter(Boolean)
    : [];

  const replyMediaUrlsArray = selectedStock.replyMediaUrls
    ? selectedStock.replyMediaUrls.split(",").map((u) => u.trim()).filter(Boolean)
    : [];

  const payloadSnapshot: JobPayloadSnapshot = {
    content: options.customTextOverride || selectedStock.content,
    mediaUrls: mediaUrlsArray.length > 0 ? mediaUrlsArray : undefined,
    replyContent: selectedStock.replyContent || undefined,
    replyMediaUrls: replyMediaUrlsArray.length > 0 ? replyMediaUrlsArray : undefined,
    sourceStockId: selectedStock.id,
    xAccountId,
    jobType: JobType.NORMAL_POST,
    extra: {
      category,
      stockType: (selectedStock as any).stockType || stockType || "TEXT_A",
      order,
      enqueuedAt: new Date().toISOString(),
    },
  };

  // 6. Generate deterministic idempotency key for this slot
  const idempotencyKey =
    options.customIdempotencyKey ||
    generateIdempotencyKey({
      xAccountId,
      jobType: JobType.NORMAL_POST,
      scheduledAt,
      sourceIdentifier: selectedStock.id,
    });

  // 7. Create PostJob record
  try {
    const job = await createPostJob(
      {
        xAccountId,
        jobType: JobType.NORMAL_POST,
        scheduledAt,
        idempotencyKey,
        payload: payloadSnapshot,
        sourceStockId: selectedStock.id,
        maxAttempts: 3,
      },
      prisma
    );

    return {
      success: true,
      job,
      sourceStockId: selectedStock.id,
      snapshotContent: payloadSnapshot.content,
    };
  } catch (err: any) {
    if (err?.code === "P2002" || String(err?.message).includes("Unique constraint")) {
      return { success: false, skippedReason: "DUPLICATE_IDEMPOTENCY_SLOT" };
    }
    throw err;
  }
}
