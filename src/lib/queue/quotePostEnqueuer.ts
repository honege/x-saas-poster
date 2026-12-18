import { PrismaClient, JobStatus, JobType, PostJob } from "@prisma/client";
import { prisma as defaultPrisma } from "../prisma";
import { createPostJob } from "./jobQueueService";
import { generateIdempotencyKey } from "./idempotency";
import { JobPayloadSnapshot } from "./types";
import { TwitterTargetFetcherAdapter, MockTwitterTargetFetcher } from "../twitterTargetAdapter";
import { decryptSecret } from "../crypto";
import { normalizeTwitterHandle, formatTwitterHandleWithAt, areTwitterHandlesEqual } from "../twitterHandle";
import { ScopedQuoteReadContext } from "../scopedQuoteApproval";

export interface EnqueueQuotePostOptions {
  xAccountId: string;
  scheduledAt: Date;
  order?: "NEWEST" | "OLDEST" | "HISTORICAL_OLDEST" | "RANDOM";
  commentText?: string;
  targetAccountHandleOverride?: string;
  fetcherAdapter?: TwitterTargetFetcherAdapter;
  customIdempotencyKey?: string;
  resolveAtRuntime?: boolean; // If true, target tweet selection is deferred to execution time (ideal for NEWEST)
}

export interface QuoteEnqueueResult {
  success: boolean;
  job?: PostJob;
  skippedReason?: string;
  targetHandle?: string;
  targetTweetId?: string;
  orderApplied?: "NEWEST" | "OLDEST" | "HISTORICAL_OLDEST" | "RANDOM";
  persistedUserId?: string;
}

/**
 * Evaluates candidate tweet text and media against strict safety criteria:
 * - Excludes adult/sexually explicit promotional content
 * - Excludes suspicious phishing, cash giveaways, crypto airdrops, side-business scams
 * - Excludes external affiliate/promotional URLs
 * - Excludes unverified video/image media content (Fail-Closed: cannot verify media content safety without visual AI audit)
 */
export function isSafeCandidateTweet(
  text: string,
  mediaOptions?: { hasMedia?: boolean; mediaTypes?: string[] }
): { safe: boolean; reason?: string } {
  // 1. Media safety check: fail closed for unverified videos/images
  if (mediaOptions?.hasMedia) {
    const types = mediaOptions.mediaTypes?.join(",") || "media";
    return {
      safe: false,
      reason: `UNVERIFIED_MEDIA_CONTENT: Candidate contains ${types}. Media visual content cannot be audited, skipped for brand safety.`,
    };
  }

  const lower = text.toLowerCase();

  // 2. Adult / sexually suggestive content
  const adultKeywords = [
    "裏アカ", "裏垢", "無修正", "オナニー", "パイズリ", "エロ動画", "ハメ撮り",
    "fc2", "パパ活", "生挿入", "援交", "出会い系", "完全無料動画", "エッチ",
    "セックス", "ヌード", "オナ", "潮吹き", "中出し", "痴漢", "盗撮"
  ];
  for (const kw of adultKeywords) {
    if (text.includes(kw)) {
      return { safe: false, reason: `ADULT_PROMOTIONAL_CONTENT: ${kw}` };
    }
  }

  // 3. Suspicious scams / phishing / giveaways
  const scamKeywords = [
    "現金配布", "全員プレゼント", "給付金", "副業", "当選", "仮想通貨",
    "暗号資産", "エアドロ", "ビットコイン", "投資", "line追加", "line登録",
    "固定ツイートから", "固ツイから", "プロフ欄から", "プロフのリンク", "リプ欄のリンク"
  ];
  for (const kw of scamKeywords) {
    if (text.includes(kw)) {
      return { safe: false, reason: `SUSPICIOUS_SCAM_OR_GIVEAWAY: ${kw}` };
    }
  }

  // 4. External affiliate/promotional URLs
  const affiliateDomains = [
    "bit.ly", "lin.ee", "line.me", "amzn.to", "a8.net", "linktr.ee",
    "lit.link", "fanza", "dmm.co", "dmm.com", "fc2.com", "tokyomotion"
  ];
  for (const domain of affiliateDomains) {
    if (lower.includes(domain)) {
      return { safe: false, reason: `EXTERNAL_AFFILIATE_OR_PROMOTIONAL_LINK: ${domain}` };
    }
  }

  return { safe: true };
}

/**
 * Twilia-style automated quote tweet enqueuer:
 * 1. Randomly selects a registered TargetAccount
 * 2. Fetches target tweets via Adapter (Official X API v2 or Mock)
 * 3. Filters out previously quoted tweets via PostLog history check
 * 4. Selects optimal tweet according to NEWEST / OLDEST priority
 * 5. Permanently freezes quote_tweet_id and comment into PostJob payload
 */
export async function enqueueQuotePost(
  options: EnqueueQuotePostOptions,
  prisma: PrismaClient = defaultPrisma
): Promise<QuoteEnqueueResult> {
  const { xAccountId, scheduledAt, order = "NEWEST" } = options;
  const fetcher = options.fetcherAdapter || new MockTwitterTargetFetcher();

  // 1. Resolve quote comment text: User-specified comment takes precedence.
  // If not specified, randomly pick from CommentStock for this account.
  // If no comment is available, safely skip without injecting fallback emojis.
  let effectiveComment = options.commentText?.trim();
  if (!effectiveComment) {
    if (prisma.commentStock?.findMany) {
      const activeComments = await prisma.commentStock.findMany({
        where: {
          xAccountId,
          isActive: true,
        },
        select: { content: true },
      });

      if (activeComments && activeComments.length > 0) {
        const picked = activeComments[Math.floor(Math.random() * activeComments.length)];
        effectiveComment = picked.content.trim();
      } else {
        return {
          success: false,
          skippedReason: "NO_ACTIVE_COMMENT_STOCK_AVAILABLE",
        };
      }
    } else {
      return {
        success: false,
        skippedReason: "NO_ACTIVE_COMMENT_STOCK_AVAILABLE",
      };
    }
  }

  // 2. Verify account
  const account = await prisma.xAccount.findUnique({
    where: { id: xAccountId },
    include: {
      targetAccounts: {
        where: { isActive: true },
      },
    },
  });

  if (!account || !account.apiKey || !account.apiSecret || !account.accessToken || !account.accessSecret) {
    return { success: false, skippedReason: "ACCOUNT_OR_CREDENTIALS_NOT_FOUND" };
  }

  // 3. Select target account
  let targetAccounts = account.targetAccounts || [];
  if (options.targetAccountHandleOverride) {
    targetAccounts = targetAccounts.filter((t) =>
      areTwitterHandlesEqual(t.handle, options.targetAccountHandleOverride)
    );
  }

  if (targetAccounts.length === 0) {
    return { success: false, skippedReason: "NO_ACTIVE_TARGET_ACCOUNTS_CONFIGURED" };
  }

  // Random lottery from configured target accounts
  const chosenTarget = targetAccounts[Math.floor(Math.random() * targetAccounts.length)];

  // If resolveAtRuntime is requested, create the Job without fetching tweets now (deferred to execution)
  if (options.resolveAtRuntime) {
    const canonicalHandle = formatTwitterHandleWithAt(chosenTarget.handle) || chosenTarget.handle;
    const payloadSnapshot: JobPayloadSnapshot = {
      content: effectiveComment,
      targetHandle: canonicalHandle,
      targetTweetId: undefined, // Deferred to execution time
      xAccountId,
      jobType: JobType.QUOTE_POST,
      resolveAtRuntime: true,
      order,
      extra: {
        order,
        resolveAtRuntime: true,
        enqueuedAt: new Date().toISOString(),
      },
    };

    const idempotencyKey =
      options.customIdempotencyKey ||
      generateIdempotencyKey({
        xAccountId,
        jobType: JobType.QUOTE_POST,
        scheduledAt,
        sourceIdentifier: `quote_slot_${order}`,
      });

    try {
      const job = await createPostJob(
        {
          xAccountId,
          jobType: JobType.QUOTE_POST,
          scheduledAt,
          idempotencyKey,
          payload: payloadSnapshot,
          maxAttempts: 3,
        },
        prisma
      );

      return {
        success: true,
        job,
        targetHandle: chosenTarget.handle,
        orderApplied: order,
      };
    } catch (err: any) {
      if (err?.code === "P2002" || String(err?.message).includes("Unique constraint")) {
        return { success: false, skippedReason: "DUPLICATE_IDEMPOTENCY_SLOT" };
      }
      throw err;
    }
  }

  // 3. Fetch candidate tweets with persistent target user ID reuse
  let candidateTweets = [];
  const existingUserId = (chosenTarget as any).xUserId as string | undefined;

  try {
    candidateTweets = await fetcher.fetchTargetTweets({
      handle: chosenTarget.handle,
      apiKey: decryptSecret(account.apiKey),
      apiSecret: decryptSecret(account.apiSecret),
      accessToken: decryptSecret(account.accessToken),
      accessSecret: decryptSecret(account.accessSecret),
      minLikes: chosenTarget.minLikesFilter,
      maxResults: 5, // Strict budget guard: capped at 5 posts ($0.025 max)
      targetUserIdOverride: existingUserId,
    });

    // If xUserId was not yet saved in DB, persist it now for future runs
    if (!existingUserId && candidateTweets.length > 0 && candidateTweets[0].authorId) {
      await prisma.targetAccount.update({
        where: { id: chosenTarget.id },
        data: { xUserId: candidateTweets[0].authorId } as any,
      }).catch((e) => console.warn("[QuoteEnqueuer] Failed to update targetAccount xUserId:", e));
    }
  } catch (err: any) {
    return {
      success: false,
      skippedReason: `TARGET_TWEET_FETCH_FAILED: ${err?.message || "Unknown error"}`,
      targetHandle: chosenTarget.handle,
    };
  }

  if (candidateTweets.length === 0) {
    return {
      success: false,
      skippedReason: "NO_TWEETS_MATCHING_FILTER",
      targetHandle: chosenTarget.handle,
    };
  }

  // 4. Duplicate Quote Protection: Query PostLog to find all quoted tweet IDs
  const pastLogs = await prisma.postLog.findMany({
    where: {
      xAccountId,
      postType: JobType.QUOTE_POST,
      originalPostId: { not: null },
      status: "SUCCESS",
    },
    select: { originalPostId: true },
  });

  const quotedTweetIds = new Set(
    pastLogs.map((l) => l.originalPostId).filter((id): id is string => Boolean(id))
  );

  // Also filter against pending jobs currently in queue (select payload only)
  const pendingJobs = await prisma.postJob.findMany({
    where: {
      xAccountId,
      jobType: JobType.QUOTE_POST,
      status: { in: [JobStatus.PENDING, JobStatus.PROCESSING] },
    },
    select: { payload: true },
  });

  pendingJobs.forEach((j) => {
    const p = j.payload as unknown as JobPayloadSnapshot;
    if (p?.targetTweetId) {
      quotedTweetIds.add(p.targetTweetId);
    }
  });

  const availableTweets = candidateTweets.filter((t) => {
    if (quotedTweetIds.has(t.id)) return false;
    const safety = isSafeCandidateTweet(t.text, { hasMedia: t.hasMedia, mediaTypes: t.mediaTypes });
    return safety.safe;
  });

  // 5. Select tweet according to order priority:
  // - NEWEST: Latest tweet from timeline
  // - OLDEST: Oldest within current 5-item batch (直近取得分の中での最古)
  // - HISTORICAL_OLDEST: Oldest from accumulated historical stock (過去の古い投稿)
  // - RANDOM: Random lottery from batch
  let selectedTweet: { id: string; text: string; createdAt: string } | null = null;

  if (order === "HISTORICAL_OLDEST") {
    // Check if historical unquoted stock exists for this account
    const historicalStocks = await prisma.targetTweetStock.findMany({
      where: {
        xAccountId,
        targetHandle: chosenTarget.handle,
        isQuoted: false,
      },
      orderBy: { createdAt: "asc" },
      take: 5,
    });

    const unquotedHistorical = historicalStocks.filter((s) => !quotedTweetIds.has(s.tweetId));
    if (unquotedHistorical.length > 0) {
      selectedTweet = {
        id: unquotedHistorical[0].tweetId,
        text: unquotedHistorical[0].text,
        createdAt: unquotedHistorical[0].createdAt.toISOString(),
      };
    }
  }

  if (!selectedTweet) {
    if (availableTweets.length === 0) {
      return {
        success: false,
        skippedReason: "ALL_CANDIDATE_TWEETS_ALREADY_QUOTED",
        targetHandle: chosenTarget.handle,
      };
    }

    if (order === "NEWEST") {
      availableTweets.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      selectedTweet = availableTweets[0];
    } else if (order === "OLDEST" || order === "HISTORICAL_OLDEST") {
      // Oldest within the fetched batch (直近取得分の中での最古)
      availableTweets.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
      selectedTweet = availableTweets[0];
    } else {
      selectedTweet = availableTweets[Math.floor(Math.random() * availableTweets.length)];
    }
  }

  // 6. Freeze snapshot into payload (with quote_tweet_id)
  const canonicalHandle = formatTwitterHandleWithAt(chosenTarget.handle) || chosenTarget.handle;
  const payloadSnapshot: JobPayloadSnapshot = {
    content: effectiveComment,
    targetHandle: canonicalHandle,
    targetTweetId: selectedTweet.id,
    xAccountId,
    jobType: JobType.QUOTE_POST,
    extra: {
      order,
      targetTweetText: selectedTweet.text,
      targetTweetCreatedAt: selectedTweet.createdAt,
      enqueuedAt: new Date().toISOString(),
    },
  };

    const idempotencyKey =
      options.customIdempotencyKey ||
      generateIdempotencyKey({
        xAccountId,
        jobType: JobType.QUOTE_POST,
        scheduledAt,
        sourceIdentifier: `quote_${selectedTweet.id}`,
      });

  // 7. Create PostJob record
  try {
    const job = await createPostJob(
      {
        xAccountId,
        jobType: JobType.QUOTE_POST,
        scheduledAt,
        idempotencyKey,
        payload: payloadSnapshot,
        maxAttempts: 3,
      },
      prisma
    );

    return {
      success: true,
      job,
      targetHandle: chosenTarget.handle,
      targetTweetId: selectedTweet.id,
      orderApplied: order,
    };
  } catch (err: any) {
    if (err?.code === "P2002" || String(err?.message).includes("Unique constraint")) {
      return { success: false, skippedReason: "DUPLICATE_IDEMPOTENCY_SLOT" };
    }
    throw err;
  }
}

export interface ResolveQuoteTargetOptions {
  jobId: string;
  xAccountId: string;
  order?: "NEWEST" | "OLDEST" | "HISTORICAL_OLDEST" | "RANDOM";
  targetAccountHandleOverride?: string;
  fetcherAdapter?: TwitterTargetFetcherAdapter;
  scopedQuoteContext?: ScopedQuoteReadContext;
}

export interface ResolveQuoteTargetResult {
  success: boolean;
  selectedTweet?: { id: string; text: string; createdAt: string };
  chosenTargetHandle?: string;
  readCostUsd: number;
  skippedReason?: string;
  errorCode?: string;
}

/**
 * Resolves quote tweet target right before execution:
 * 1. Randomly selects a registered active TargetAccount (or uses override)
 * 2. Fetches candidate tweets (max 5 items = $0.025 max read cost)
 * 3. Filters out already quoted tweets from PostLog & other pending PostJobs
 * 4. Filters out unsafe tweets and unverified media content
 * 5. Selects optimal tweet according to order priority (NEWEST / OLDEST / etc.)
 * 6. Returns selected tweet and separate readCostUsd
 */
export async function resolveQuoteTargetAtRuntime(
  options: ResolveQuoteTargetOptions,
  prisma: PrismaClient = defaultPrisma
): Promise<ResolveQuoteTargetResult> {
  const { xAccountId, order = "NEWEST" } = options;
  const fetcher = options.fetcherAdapter || new MockTwitterTargetFetcher();

  // 1. Verify account & target accounts
  const account = await prisma.xAccount.findUnique({
    where: { id: xAccountId },
    include: {
      targetAccounts: {
        where: { isActive: true },
      },
    },
  });

  if (!account || !account.apiKey || !account.apiSecret || !account.accessToken || !account.accessSecret) {
    return {
      success: false,
      readCostUsd: 0,
      skippedReason: "ACCOUNT_OR_CREDENTIALS_NOT_FOUND",
      errorCode: "ACCOUNT_OR_CREDENTIALS_NOT_FOUND",
    };
  }

  let targetAccounts = account.targetAccounts || [];
  if (options.targetAccountHandleOverride) {
    targetAccounts = targetAccounts.filter((t) =>
      areTwitterHandlesEqual(t.handle, options.targetAccountHandleOverride)
    );
  }

  if (targetAccounts.length === 0) {
    return {
      success: false,
      readCostUsd: 0,
      skippedReason: "NO_ACTIVE_TARGET_ACCOUNTS_CONFIGURED",
      errorCode: "NO_ACTIVE_TARGET_ACCOUNTS_CONFIGURED",
    };
  }

  // Random selection from configured target accounts
  const chosenTarget = targetAccounts[Math.floor(Math.random() * targetAccounts.length)];

  // 1.5. Atomic Read Quota Allocation in DB (strictly 1 read operation attempt maximum for scoped quote jobs)
  if (options.jobId && options.scopedQuoteContext) {
    try {
      const currentJob = await prisma.postJob.findUnique({ where: { id: options.jobId } });
      if (currentJob) {
        const payload = (currentJob.payload as unknown as JobPayloadSnapshot) || {};
        const readAttempts = (payload.extra?.readAttempts as number) || 0;
        if (readAttempts >= 1) {
          console.warn(`[QuoteEnqueuer] Read quota already consumed for Job ${options.jobId} (readAttempts=${readAttempts})`);
          return {
            success: false,
            readCostUsd: 0,
            skippedReason: "READ_QUOTA_EXCEEDED",
            errorCode: "READ_QUOTA_EXCEEDED",
            chosenTargetHandle: chosenTarget.handle,
          };
        }

        // Atomically record read attempt allocation before actual network call
        payload.extra = {
          ...(payload.extra || {}),
          readAttempts: readAttempts + 1,
          readAttemptedAt: new Date().toISOString(),
        };
        await prisma.postJob.update({
          where: { id: options.jobId },
          data: { payload: payload as any },
        });
      }
    } catch (allocError) {
      console.warn("[QuoteEnqueuer] Failed to update read attempt allocation in Job payload:", allocError);
    }
  }

  // 2. Fetch candidate tweets with persistent target user ID reuse (capped at 5 items: $0.025 max)
  let candidateTweets = [];
  const existingUserId = (chosenTarget as any).xUserId as string | undefined;

  try {
    candidateTweets = await fetcher.fetchTargetTweets({
      handle: chosenTarget.handle,
      apiKey: decryptSecret(account.apiKey),
      apiSecret: decryptSecret(account.apiSecret),
      accessToken: decryptSecret(account.accessToken),
      accessSecret: decryptSecret(account.accessSecret),
      minLikes: chosenTarget.minLikesFilter,
      maxResults: 5, // Strict API budget guard ($0.025 max)
      targetUserIdOverride: existingUserId,
      scopedQuoteContext: options.scopedQuoteContext,
    });

    if (!existingUserId && candidateTweets.length > 0 && candidateTweets[0].authorId) {
      await prisma.targetAccount.update({
        where: { id: chosenTarget.id },
        data: { xUserId: candidateTweets[0].authorId } as any,
      }).catch((e) => console.warn("[QuoteEnqueuer] Failed to update targetAccount xUserId:", e));
    }
  } catch (err: any) {
    const isBlocked =
      err?.code === "DISPATCH_BLOCKED" ||
      err?.message?.includes("DISPATCH_BLOCKED") ||
      err?.name === "ScopedQuoteApprovalError";
    const errorCode = isBlocked
      ? err?.code || "DISPATCH_BLOCKED"
      : "TARGET_TWEET_FETCH_FAILED";

    return {
      success: false,
      readCostUsd: 0,
      errorCode,
      skippedReason: isBlocked ? "DISPATCH_BLOCKED" : `TARGET_TWEET_FETCH_FAILED: ${err?.message || "Unknown error"}`,
      chosenTargetHandle: chosenTarget.handle,
    };
  }

  if (candidateTweets.length === 0) {
    return {
      success: false,
      readCostUsd: 0,
      skippedReason: "NO_TWEETS_MATCHING_FILTER",
      errorCode: "NO_TWEETS_MATCHING_FILTER",
      chosenTargetHandle: chosenTarget.handle,
    };
  }

  // 3. Duplicate Quote Protection: Query PostLog and other pending jobs
  const pastLogs = await prisma.postLog.findMany({
    where: {
      xAccountId,
      postType: JobType.QUOTE_POST,
      originalPostId: { not: null },
      status: "SUCCESS",
    },
    select: { originalPostId: true },
  });

  const quotedTweetIds = new Set(
    pastLogs.map((l) => l.originalPostId).filter((id): id is string => Boolean(id))
  );

  const pendingJobs = await prisma.postJob.findMany({
    where: {
      xAccountId,
      jobType: JobType.QUOTE_POST,
      status: { in: [JobStatus.PENDING, JobStatus.PROCESSING] },
      id: { not: options.jobId },
    },
    select: { payload: true },
  });

  pendingJobs.forEach((j) => {
    const p = j.payload as unknown as JobPayloadSnapshot;
    if (p?.targetTweetId) {
      quotedTweetIds.add(p.targetTweetId);
    }
  });

  // Filter out already quoted / pending and unsafe promotional/adult/scam/unverified media tweets
  const availableTweets = candidateTweets.filter((t) => {
    if (quotedTweetIds.has(t.id)) return false;
    const safety = isSafeCandidateTweet(t.text, { hasMedia: t.hasMedia, mediaTypes: t.mediaTypes });
    if (!safety.safe) {
      console.warn(`[QuoteSafetyFilter] Excluded candidate ${t.id}: ${safety.reason}`);
      return false;
    }
    return true;
  });

  let selectedTweet: { id: string; text: string; createdAt: string } | null = null;

  if (order === "HISTORICAL_OLDEST") {
    const historicalStocks = await prisma.targetTweetStock.findMany({
      where: {
        xAccountId,
        targetHandle: chosenTarget.handle,
        isQuoted: false,
      },
      orderBy: { createdAt: "asc" },
      take: 5,
    });

    const unquotedHistorical = historicalStocks.filter((s) => !quotedTweetIds.has(s.tweetId));
    if (unquotedHistorical.length > 0) {
      selectedTweet = {
        id: unquotedHistorical[0].tweetId,
        text: unquotedHistorical[0].text,
        createdAt: unquotedHistorical[0].createdAt.toISOString(),
      };
    }
  }

  if (!selectedTweet) {
    if (availableTweets.length === 0) {
      return {
        success: false,
        readCostUsd: Number((candidateTweets.length * 0.005).toFixed(4)),
        skippedReason: "NO_SAFE_UNQUOTED_CANDIDATE_TWEETS",
        errorCode: "NO_SAFE_UNQUOTED_CANDIDATE_TWEETS",
        chosenTargetHandle: formatTwitterHandleWithAt(chosenTarget.handle) || chosenTarget.handle,
      };
    }

    if (order === "NEWEST") {
      availableTweets.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      selectedTweet = availableTweets[0];
    } else if (order === "OLDEST" || order === "HISTORICAL_OLDEST") {
      availableTweets.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
      selectedTweet = availableTweets[0];
    } else {
      selectedTweet = availableTweets[Math.floor(Math.random() * availableTweets.length)];
    }
  }

  const readCostUsd = Number((candidateTweets.length * 0.005).toFixed(4));

  return {
    success: true,
    selectedTweet,
    chosenTargetHandle: formatTwitterHandleWithAt(chosenTarget.handle) || chosenTarget.handle,
    readCostUsd,
  };
}
