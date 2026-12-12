import {
  S3Client,
  ListObjectsV2Command,
  type ListObjectsV2CommandOutput,
} from "@aws-sdk/client-s3";
import type { PrismaClient } from "@prisma/client";
import {
  isR2Configured,
  sanitizeStoragePathSegment,
  X_DRIVER_STORAGE_PREFIX,
} from "./mediaStorage";

export const MEDIA_USAGE_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const DEFAULT_POSTED_CLEANUP_THRESHOLD_DAYS = 30;

export interface ListedStorageObject {
  key: string;
  sizeBytes: number;
  lastModified?: Date;
}

export interface MediaUsageReport {
  available: boolean;
  userId: string;
  prefix: string;
  totalBytes: number;
  imageCount: number;
  videoCount: number;
  totalFileCount: number;
  cached: boolean;
  computedAt: string;
  cleanupCandidates: {
    thresholdDays: number;
    autoDeleteEnabled: false; // Always OFF by default; READ-ONLY candidate preview
    candidateCount: number;
    estimatedReclaimableBytes: number;
    note: string;
  };
  errorMessage?: string;
}

const usageCache = new Map<string, { report: MediaUsageReport; expiresAt: number }>();

export function clearMediaUsageCacheForUser(userId?: string) {
  if (userId) usageCache.delete(userId);
  else usageCache.clear();
}

function classifyKeyKind(key: string): "IMAGE" | "VIDEO" | "OTHER" {
  const lower = key.toLowerCase();
  if (lower.endsWith(".mp4") || lower.endsWith(".mov") || lower.endsWith(".webm")) return "VIDEO";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg") || lower.endsWith(".png") || lower.endsWith(".webp")) {
    return "IMAGE";
  }
  return "OTHER";
}

/**
 * Lists all objects strictly under `x-driver/{userId}/` with S3 ListObjectsV2 pagination.
 * NEVER lists or touches Auto-Threads `media/` prefix!
 */
export async function listUserXDriverObjectsInR2(
  userId: string,
  deps?: {
    env?: Record<string, string | undefined>;
    listPagesImpl?: (prefix: string) => Promise<ListedStorageObject[]>;
  }
): Promise<{ available: boolean; objects: ListedStorageObject[]; prefix: string; errorMessage?: string }> {
  const env = deps?.env ?? process.env;
  const safeUserId = sanitizeStoragePathSegment(userId);
  const prefix = `${X_DRIVER_STORAGE_PREFIX}/${safeUserId}/`;

  if (deps?.listPagesImpl) {
    const objects = await deps.listPagesImpl(prefix);
    return {
      available: true,
      objects: objects.filter((o) => o.key.startsWith(prefix)),
      prefix,
    };
  }

  if (!isR2Configured(env)) {
    return {
      available: false,
      objects: [],
      prefix,
      errorMessage: "R2環境変数が未設定のため容量集計は利用できません。",
    };
  }

  try {
    const client = new S3Client({
      region: "auto",
      endpoint: env.R2_ENDPOINT!.trim(),
      credentials: {
        accessKeyId: env.R2_ACCESS_KEY_ID!.trim(),
        secretAccessKey: env.R2_SECRET_ACCESS_KEY!.trim(),
      },
    });
    const bucket = env.R2_BUCKET_NAME!.trim();
    const objects: ListedStorageObject[] = [];
    let continuationToken: string | undefined = undefined;
    let pageGuard = 0;

    do {
      pageGuard++;
      const res: ListObjectsV2CommandOutput = await client.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: prefix,
          ContinuationToken: continuationToken,
          MaxKeys: 1000,
        })
      );
      for (const item of res.Contents || []) {
        if (item.Key && item.Key.startsWith(prefix)) {
          objects.push({
            key: item.Key,
            sizeBytes: Number(item.Size || 0),
            lastModified: item.LastModified,
          });
        }
      }
      continuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
    } while (continuationToken && pageGuard < 20);

    return { available: true, objects, prefix };
  } catch (err: any) {
    return {
      available: false,
      objects: [],
      prefix,
      errorMessage: "現在のR2トークン権限またはネットワーク状況により容量集計を取得できませんでした。",
    };
  }
}

/**
 * Computes user-scoped X-Driver media usage + READ-ONLY 30-day posted cleanup candidates.
 * Strictly protects:
 * - Unposted stocks (isPosted = false)
 * - PENDING / PROCESSING / FAILED PostJobs
 * - PostLog media references
 * - XAccount replyMediaUrl settings
 * - Any Auto-Threads `media/` objects (never included!)
 */
export async function getUserMediaUsageReport(
  params: {
    userId: string;
    forceRefresh?: boolean;
    now?: Date;
    prisma: Pick<PrismaClient, "xAccount" | "normalPostStock" | "postJob" | "postLog">;
  },
  deps?: {
    env?: Record<string, string | undefined>;
    listPagesImpl?: (prefix: string) => Promise<ListedStorageObject[]>;
  }
): Promise<MediaUsageReport> {
  const now = params.now ?? new Date();
  const nowMs = now.getTime();
  const env = deps?.env ?? process.env;

  if (!params.forceRefresh) {
    const cached = usageCache.get(params.userId);
    if (cached && cached.expiresAt > nowMs) {
      return { ...cached.report, cached: true };
    }
  }

  const listRes = await listUserXDriverObjectsInR2(params.userId, deps);
  if (!listRes.available) {
    return {
      available: false,
      userId: params.userId,
      prefix: listRes.prefix,
      totalBytes: 0,
      imageCount: 0,
      videoCount: 0,
      totalFileCount: 0,
      cached: false,
      computedAt: now.toISOString(),
      cleanupCandidates: {
        thresholdDays: DEFAULT_POSTED_CLEANUP_THRESHOLD_DAYS,
        autoDeleteEnabled: false,
        candidateCount: 0,
        estimatedReclaimableBytes: 0,
        note: "投稿済みメディアの自動削除は初期状態OFFです。",
      },
      errorMessage: listRes.errorMessage,
    };
  }

  let totalBytes = 0;
  let imageCount = 0;
  let videoCount = 0;

  for (const obj of listRes.objects) {
    totalBytes += obj.sizeBytes;
    const kind = classifyKeyKind(obj.key);
    if (kind === "IMAGE") imageCount++;
    else if (kind === "VIDEO") videoCount++;
  }

  // Compute READ-ONLY cleanup candidates (strictly posted > 30 days ago & NOT referenced anywhere active)
  const cutoffDate = new Date(
    nowMs - DEFAULT_POSTED_CLEANUP_THRESHOLD_DAYS * 24 * 60 * 60 * 1000
  );
  const publicBase = (env.R2_PUBLIC_URL || "https://media.toolking.jp").trim().replace(/\/+$/, "");

  const userAccounts = await params.prisma.xAccount.findMany({
    where: { userId: params.userId },
    select: { id: true, replyMediaUrl: true },
  });
  const accountIds = userAccounts.map((a) => a.id);

  const protectedUrls = new Set<string>();
  const oldPostedUrls = new Set<string>();

  for (const acc of userAccounts) {
    if (acc.replyMediaUrl) protectedUrls.add(acc.replyMediaUrl.trim());
  }

  if (accountIds.length > 0) {
    const [stocks, activeOrFailedJobs, postLogs] = await Promise.all([
      params.prisma.normalPostStock.findMany({
        where: {
          xAccountId: { in: accountIds },
          OR: [{ mediaUrls: { not: null } }, { replyMediaUrls: { not: null } }],
        },
        select: { mediaUrls: true, replyMediaUrls: true, isPosted: true, createdAt: true },
      }),
      params.prisma.postJob.findMany({
        where: {
          xAccountId: { in: accountIds },
          status: { in: ["PENDING", "PROCESSING", "FAILED"] },
        },
        select: { payload: true },
      }),
      params.prisma.postLog.findMany({
        where: {
          xAccountId: { in: accountIds },
          replyMediaUrls: { not: null },
        },
        select: { replyMediaUrls: true },
      }),
    ]);

    for (const s of stocks) {
      const mainUrls = (s.mediaUrls || "").split(",").map((u) => u.trim()).filter(Boolean);
      const replyUrls = (s.replyMediaUrls || "").split(",").map((u) => u.trim()).filter(Boolean);
      for (const u of replyUrls) protectedUrls.add(u);
      if (!s.isPosted || s.createdAt > cutoffDate) {
        for (const u of mainUrls) protectedUrls.add(u);
      } else {
        for (const u of mainUrls) oldPostedUrls.add(u);
      }
    }

    for (const job of activeOrFailedJobs) {
      const p = (job.payload as any) || {};
      const mUrls = Array.isArray(p.mediaUrls) ? p.mediaUrls : [];
      const rmUrls = Array.isArray(p.replyMediaUrls) ? p.replyMediaUrls : [];
      for (const u of [...mUrls, ...rmUrls]) {
        if (typeof u === "string" && u.trim()) protectedUrls.add(u.trim());
      }
    }

    for (const log of postLogs) {
      const urls = (log.replyMediaUrls || "").split(",").map((u) => u.trim()).filter(Boolean);
      for (const u of urls) protectedUrls.add(u);
    }
  }

  let candidateCount = 0;
  let estimatedReclaimableBytes = 0;

  for (const obj of listRes.objects) {
    const fullUrl = `${publicBase}/${obj.key}`;
    const isOlderThanThreshold = !obj.lastModified || obj.lastModified < cutoffDate;
    if (oldPostedUrls.has(fullUrl) && !protectedUrls.has(fullUrl) && isOlderThanThreshold) {
      candidateCount++;
      estimatedReclaimableBytes += obj.sizeBytes;
    }
  }

  const report: MediaUsageReport = {
    available: true,
    userId: params.userId,
    prefix: listRes.prefix,
    totalBytes,
    imageCount,
    videoCount,
    totalFileCount: listRes.objects.length,
    cached: false,
    computedAt: now.toISOString(),
    cleanupCandidates: {
      thresholdDays: DEFAULT_POSTED_CLEANUP_THRESHOLD_DAYS,
      autoDeleteEnabled: false,
      candidateCount,
      estimatedReclaimableBytes,
      note: "投稿済み30日経過メディアの整理候補です（自動削除は初期OFF・削除すると過去履歴の画像/動画は表示されなくなります）。",
    },
  };

  usageCache.set(params.userId, {
    report,
    expiresAt: nowMs + MEDIA_USAGE_CACHE_TTL_MS,
  });

  return report;
}
