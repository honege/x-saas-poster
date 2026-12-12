import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isXDispatchEnabled } from "@/lib/safetySwitch";
import { PrismaClient } from "@prisma/client";

export const dynamic = "force-dynamic";

export interface AccountOverviewItem {
  id: string;
  handle: string;
  isActive: boolean;
  normalPostEnabled: boolean;
  postingApiProvider: string;
  pendingStockCount: number;
  nextScheduledAt: string | null;
  nextJobType: string | null;
  latestSuccessPost: {
    postId: string;
    postUrl: string;
    postedAt: string;
    contentPreview: string;
    postType: string;
  } | null;
}

export interface AccountsOverviewResponse {
  success: true;
  isSystemDispatchEnabled: boolean;
  summary: {
    totalAccounts: number;
    autoPostOnCount: number;
    autoPostOffCount: number;
    totalPendingStocks: number;
  };
  accounts: AccountOverviewItem[];
}

const KNOWN_MOCK_POST_LOG_IDS = [
  "d7b46dc9-cf90-49bb-b59d-ded3fd985ea0",
  "962f93ed-b34a-4ee2-937f-b7aa5ba65992",
];

function truncatePreview(text: string | null | undefined, maxLen = 140): string {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
}

/**
 * Pure aggregated DB query service (Zero X API calls, Zero N+1 queries, Zero secret fields).
 * Exported separately so both Server Components and isolated tests can invoke it directly.
 */
export async function buildAccountsOverviewForUser(
  userId: string,
  db: PrismaClient = prisma
): Promise<AccountsOverviewResponse> {
  const now = new Date();

  // 1. Fetch user's XAccounts (strictly safe public columns only — NEVER secrets/tokens/keys)
  const rawAccounts = await db.xAccount.findMany({
    where: { userId },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      handle: true,
      isActive: true,
      normalPostEnabled: true,
      postingApiProvider: true,
    },
  });

  if (rawAccounts.length === 0) {
    return {
      success: true,
      isSystemDispatchEnabled: isXDispatchEnabled(),
      summary: {
        totalAccounts: 0,
        autoPostOnCount: 0,
        autoPostOffCount: 0,
        totalPendingStocks: 0,
      },
      accounts: [],
    };
  }

  const accountIds = rawAccounts.map((a) => a.id);

  // 2. Aggregated queries in parallel (constant query count regardless of account count!)
  const [stockCounts, nextPendingJobs, latestSuccessLogs] = await Promise.all([
    db.normalPostStock.groupBy({
      by: ["xAccountId"],
      where: {
        xAccountId: { in: accountIds },
        isPosted: false,
      },
      _count: { _all: true },
    }),
    db.postJob.findMany({
      where: {
        xAccountId: { in: accountIds },
        status: "PENDING",
        scheduledAt: { gte: now },
      },
      orderBy: { scheduledAt: "asc" },
      distinct: ["xAccountId"],
      select: {
        xAccountId: true,
        scheduledAt: true,
        jobType: true,
      },
    }),
    db.postLog.findMany({
      where: {
        xAccountId: { in: accountIds },
        status: "SUCCESS",
        newPostId: { not: null },
        NOT: [
          { newPostId: { startsWith: "mock_" } },
          { id: { in: KNOWN_MOCK_POST_LOG_IDS } },
        ],
      },
      orderBy: { createdAt: "desc" },
      distinct: ["xAccountId"],
      select: {
        id: true,
        xAccountId: true,
        newPostId: true,
        postType: true,
        replyContent: true,
        createdAt: true,
      },
    }),
  ]);

  const stockCountMap = new Map<string, number>();
  for (const row of stockCounts) {
    stockCountMap.set(row.xAccountId, row._count._all);
  }

  const nextJobMap = new Map<string, { scheduledAt: Date; jobType: string }>();
  for (const job of nextPendingJobs) {
    if (!nextJobMap.has(job.xAccountId)) {
      nextJobMap.set(job.xAccountId, { scheduledAt: job.scheduledAt, jobType: job.jobType });
    }
  }

  // Filter latest logs to verified numeric X Post IDs only
  const validLatestLogs = latestSuccessLogs.filter(
    (log) => typeof log.newPostId === "string" && /^\d+$/.test(log.newPostId.trim())
  );
  const latestTweetIds = validLatestLogs
    .map((l) => l.newPostId!.trim())
    .filter(Boolean);

  // 3. Single batch lookup for latest tweet texts from PostJob (no N+1)
  const matchingJobs =
    latestTweetIds.length > 0
      ? await db.postJob.findMany({
          where: {
            xAccountId: { in: accountIds },
            publishedTweetId: { in: latestTweetIds },
          },
          select: {
            xAccountId: true,
            publishedTweetId: true,
            payload: true,
            sourceStockId: true,
          },
        })
      : [];

  const jobByTweetKey = new Map<string, { content?: string; sourceStockId?: string | null }>();
  const missingContentStockIds: string[] = [];
  for (const j of matchingJobs) {
    if (!j.publishedTweetId) continue;
    const key = `${j.xAccountId}:${j.publishedTweetId}`;
    const payloadContent = (j.payload as any)?.content;
    jobByTweetKey.set(key, {
      content: typeof payloadContent === "string" ? payloadContent : undefined,
      sourceStockId: j.sourceStockId,
    });
    if (!payloadContent && j.sourceStockId) {
      missingContentStockIds.push(j.sourceStockId);
    }
  }

  // Optional single batch lookup for source stocks if payload content was absent
  const stockTextMap = new Map<string, string>();
  if (missingContentStockIds.length > 0) {
    const stocks = await db.normalPostStock.findMany({
      where: { id: { in: missingContentStockIds } },
      select: { id: true, content: true },
    });
    for (const s of stocks) {
      stockTextMap.set(s.id, s.content);
    }
  }

  const latestLogMap = new Map<string, (typeof validLatestLogs)[number]>();
  for (const log of validLatestLogs) {
    if (!latestLogMap.has(log.xAccountId)) {
      latestLogMap.set(log.xAccountId, log);
    }
  }

  let autoPostOnCount = 0;
  let autoPostOffCount = 0;
  let totalPendingStocks = 0;

  const accounts: AccountOverviewItem[] = rawAccounts.map((acc) => {
    const cleanHandle = (acc.handle || "").replace(/^@/, "");
    const pendingStockCount = stockCountMap.get(acc.id) ?? 0;
    totalPendingStocks += pendingStockCount;
    if (acc.normalPostEnabled) autoPostOnCount++;
    else autoPostOffCount++;

    const nextJob = nextJobMap.get(acc.id) || null;
    const latestLog = latestLogMap.get(acc.id) || null;

    let latestSuccessPost: AccountOverviewItem["latestSuccessPost"] = null;
    if (latestLog && latestLog.newPostId) {
      const postId = latestLog.newPostId.trim();
      const jobMatch = jobByTweetKey.get(`${acc.id}:${postId}`);
      let rawText = jobMatch?.content;
      if (!rawText && jobMatch?.sourceStockId) {
        rawText = stockTextMap.get(jobMatch.sourceStockId);
      }
      if (!rawText && latestLog.replyContent && !latestLog.replyContent.startsWith("slot:") && !latestLog.replyContent.startsWith("[Costs]")) {
        rawText = latestLog.replyContent;
      }

      latestSuccessPost = {
        postId,
        postUrl: `https://x.com/${cleanHandle}/status/${postId}`,
        postedAt: latestLog.createdAt.toISOString(),
        contentPreview: truncatePreview(rawText) || "（投稿本文の記録なし）",
        postType: latestLog.postType,
      };
    }

    return {
      id: acc.id,
      handle: cleanHandle,
      isActive: Boolean(acc.isActive),
      normalPostEnabled: Boolean(acc.normalPostEnabled),
      postingApiProvider: acc.postingApiProvider || "OFFICIAL",
      pendingStockCount,
      nextScheduledAt: nextJob ? nextJob.scheduledAt.toISOString() : null,
      nextJobType: nextJob ? nextJob.jobType : null,
      latestSuccessPost,
    };
  });

  return {
    success: true,
    isSystemDispatchEnabled: isXDispatchEnabled(),
    summary: {
      totalAccounts: rawAccounts.length,
      autoPostOnCount,
      autoPostOffCount,
      totalPendingStocks,
    },
    accounts,
  };
}

export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user || !(session.user as any).id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const userId = String((session.user as any).id);
    const overview = await buildAccountsOverviewForUser(userId, prisma);
    return NextResponse.json(overview);
  } catch (err: any) {
    console.error("[ACCOUNTS_OVERVIEW_GET_ERROR]", err?.message || err);
    return NextResponse.json({ error: "アカウント一覧の取得に失敗しました。" }, { status: 500 });
  }
}
