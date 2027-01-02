import { PrismaClient, JobStatus, JobType } from "@prisma/client";
import { prisma as defaultPrisma } from "../prisma";
import { enqueueNormalPost } from "./enqueuerService";
import { enqueueQuotePost } from "./quotePostEnqueuer";
import { TwitterTargetFetcherAdapter } from "../twitterTargetAdapter";
import { generateSlotIdempotencyKey } from "./idempotency";

import {
  ScheduleSlot,
  ScheduleSlotPostType,
  DEFAULT_SCHEDULE_SLOTS,
  normalizeScheduleSlots,
} from "./scheduleTypes";

export type { ScheduleSlot, ScheduleSlotPostType };
export { DEFAULT_SCHEDULE_SLOTS, normalizeScheduleSlots };

/**
 * Converts a JST Date & Time string into an exact UTC Date.
 */
export function createJstDate(jstDateStringYmd: string, timeHhMm: string): Date {
  const [year, month, day] = jstDateStringYmd.split("-").map(Number);
  const [hour, minute] = timeHhMm.split(":").map(Number);
  // JST is UTC+9
  const utcMillis = Date.UTC(year, month - 1, day, hour - 9, minute, 0, 0);
  return new Date(utcMillis);
}

export interface CoordinateScheduleResult {
  xAccountId: string;
  dateJst: string;
  totalSlots: number;
  scheduledCount: number;
  skippedCount: number;
  results: Array<{
    slotId: string;
    timeJst: string;
    postType: ScheduleSlotPostType;
    status: "ENQUEUED" | "SKIPPED_ALREADY_EXISTS" | "SKIPPED_DISABLED" | "FAILED";
    jobId?: string;
    reason?: string;
  }>;
}

export interface CoordinateScheduleOptions {
  xAccountId: string;
  jstDateStringYmd: string; // "YYYY-MM-DD"
  slots?: ScheduleSlot[];
  fetcherAdapter?: TwitterTargetFetcherAdapter;
  fluctuationMinutes?: number;
  recoveryWindowMinutes?: number; // default: 60 minutes
  now?: Date;
}

/**
 * Coordinates daily schedule slots and enqueues corresponding PostJobs
 * for NORMAL, BUZZ, or QUOTE posts with strict duplicate prevention.
 */
export async function coordinateDailySchedule(
  params: CoordinateScheduleOptions,
  prisma: PrismaClient = defaultPrisma
): Promise<CoordinateScheduleResult> {
  const {
    xAccountId,
    jstDateStringYmd,
    slots,
    fetcherAdapter,
    fluctuationMinutes = 0,
    recoveryWindowMinutes = 60,
    now = new Date(),
  } = params;

  let rawSlots = slots;
  let baseFluctuation = fluctuationMinutes;
  let normalPostOrder: "SEQUENTIAL" | "RANDOM" = "SEQUENTIAL";

  const accountMeta = await prisma.xAccount.findUnique({
    where: { id: xAccountId },
    select: { isActive: true, normalPostEnabled: true, scheduleSlots: true, replyTemplate: true, normalPostOrder: true, normalPostFluctuation: true },
  });

  if (!accountMeta || !accountMeta.isActive || !accountMeta.normalPostEnabled) {
    return {
      xAccountId,
      dateJst: jstDateStringYmd,
      totalSlots: 0,
      scheduledCount: 0,
      skippedCount: 0,
      results: [],
    };
  }

  if (accountMeta) {
    if (accountMeta.normalPostOrder) {
      normalPostOrder = (accountMeta.normalPostOrder as "SEQUENTIAL" | "RANDOM") || "SEQUENTIAL";
    }
    if (baseFluctuation === 0 && accountMeta.normalPostFluctuation) {
      baseFluctuation = accountMeta.normalPostFluctuation;
    }
    if (!rawSlots) {
      if (accountMeta.scheduleSlots && accountMeta.scheduleSlots.trim().length > 0) {
        try {
          rawSlots = JSON.parse(accountMeta.scheduleSlots);
        } catch {
          rawSlots = DEFAULT_SCHEDULE_SLOTS;
        }
      } else if (accountMeta.replyTemplate && accountMeta.replyTemplate.startsWith("[SCHEDULE_JSON]")) {
        try {
          rawSlots = JSON.parse(accountMeta.replyTemplate.replace("[SCHEDULE_JSON]", "").trim());
        } catch {
          rawSlots = DEFAULT_SCHEDULE_SLOTS;
        }
      } else {
        rawSlots = DEFAULT_SCHEDULE_SLOTS;
      }
    }
  }

  const effectiveSlots = normalizeScheduleSlots(rawSlots || DEFAULT_SCHEDULE_SLOTS, true);

  // Compute JST day-of-week (0=Sun..6=Sat) directly from YYYY-MM-DD (timezone-independent)
  const [jstY, jstM, jstD] = jstDateStringYmd.split("-").map((v) => parseInt(v, 10));
  const jstDayOfWeek = new Date(Date.UTC(jstY, jstM - 1, jstD)).getUTCDay();

  const result: CoordinateScheduleResult = {
    xAccountId,
    dateJst: jstDateStringYmd,
    totalSlots: effectiveSlots.length,
    scheduledCount: 0,
    skippedCount: 0,
    results: [],
  };

  for (const slot of effectiveSlots) {
    if (!slot.isEnabled) {
      result.skippedCount++;
      result.results.push({
        slotId: slot.id,
        timeJst: slot.time,
        postType: slot.postType,
        status: "SKIPPED_DISABLED",
      });
      continue;
    }

    // Weekly B-line (or any weekday-scoped slot): skip if today's JST weekday does not match
    if (typeof slot.dayOfWeek === "number" && slot.dayOfWeek !== jstDayOfWeek) {
      result.skippedCount++;
      result.results.push({
        slotId: slot.id,
        timeJst: slot.time,
        postType: slot.postType,
        status: "SKIPPED_DISABLED",
        reason: `SKIPPED_WEEKDAY: slot dayOfWeek=${slot.dayOfWeek} != today=${jstDayOfWeek}`,
      });
      continue;
    }

    const baseScheduledUtc = createJstDate(jstDateStringYmd, slot.time);
    const effectiveFluctuation = slot.fluctuationMinutes ?? baseFluctuation ?? 0;

    // Check if slot is deeply in the past beyond recovery window
    const recoveryMs = recoveryWindowMinutes * 60 * 1000;
    if (now.getTime() - baseScheduledUtc.getTime() > recoveryMs) {
      result.skippedCount++;
      result.results.push({
        slotId: slot.id,
        timeJst: slot.time,
        postType: slot.postType,
        status: "FAILED",
        reason: "SKIPPED_PAST_WINDOW: Slot scheduled time passed beyond recovery window",
      });
      continue;
    }

    // Stable slot-anchored idempotency key: slot:{xAccountId}:{jstDateYmd}:{slotId}
    const slotIdempotencyKey = generateSlotIdempotencyKey({
      xAccountId,
      jstDateYmd: jstDateStringYmd,
      slotId: slot.id,
    });

    // Duplicate check:
    // - Dedicated stockType lines (TEXT_A / TEXT_B / MEDIA) are anchored strictly by unique slotIdempotencyKey
    //   so A-line and B-line slots at the exact same HH:MM can both run independently.
    // - Legacy slots without a dedicated stockType retain the +/- margin time window check.
    const isDedicatedLine = slot.stockType === "TEXT_A" || slot.stockType === "TEXT_B" || slot.stockType === "MEDIA";
    const windowMarginMs = Math.max(3, effectiveFluctuation + 2) * 60 * 1000;
    const windowStart = new Date(baseScheduledUtc.getTime() - windowMarginMs);
    const windowEnd = new Date(baseScheduledUtc.getTime() + windowMarginMs);

    const existingJob = await prisma.postJob.findFirst({
      where: {
        xAccountId,
        OR: isDedicatedLine
          ? [{ idempotencyKey: slotIdempotencyKey }]
          : [
              { idempotencyKey: slotIdempotencyKey },
              { scheduledAt: { gte: windowStart, lte: windowEnd } },
            ],
        status: { in: [JobStatus.PENDING, JobStatus.PROCESSING, JobStatus.COMPLETED] },
      },
      select: { id: true },
    });

    if (existingJob) {
      result.skippedCount++;
      result.results.push({
        slotId: slot.id,
        timeJst: slot.time,
        postType: slot.postType,
        status: "SKIPPED_ALREADY_EXISTS",
        jobId: existingJob.id,
        reason: "Job already exists in this schedule slot",
      });
      continue;
    }

    // Apply fluctuation jitter (if configured)
    let finalScheduledUtc = baseScheduledUtc;
    if (effectiveFluctuation > 0) {
      const jitterMs = Math.round((Math.random() * 2 - 1) * effectiveFluctuation * 60 * 1000);
      finalScheduledUtc = new Date(baseScheduledUtc.getTime() + jitterMs);
    }

    // Branch by Slot Post Type
    try {
      if (slot.postType === "NORMAL_POST" || slot.postType === "BUZZ_POST") {
        const enq = await enqueueNormalPost(
          {
            xAccountId,
            scheduledAt: finalScheduledUtc,
            category: slot.postType === "BUZZ_POST" ? "BUZZ" : "NORMAL",
            stockType: slot.stockType,
            order: slot.order || normalPostOrder,
            customIdempotencyKey: slotIdempotencyKey,
          },
          prisma
        );

        if (enq.success && enq.job) {
          result.scheduledCount++;
          result.results.push({
            slotId: slot.id,
            timeJst: slot.time,
            postType: slot.postType,
            status: "ENQUEUED",
            jobId: enq.job.id,
          });
        } else if (enq.skippedReason === "DUPLICATE_IDEMPOTENCY_SLOT") {
          result.skippedCount++;
          result.results.push({
            slotId: slot.id,
            timeJst: slot.time,
            postType: slot.postType,
            status: "SKIPPED_ALREADY_EXISTS",
            reason: "Job already exists in this schedule slot (idempotency unique constraint)",
          });
        } else {
          result.skippedCount++;
          result.results.push({
            slotId: slot.id,
            timeJst: slot.time,
            postType: slot.postType,
            status: "FAILED",
            reason: enq.skippedReason,
          });
        }
      } else if (
        slot.postType === "QUOTE_POST_NEWEST" ||
        slot.postType === "QUOTE_POST_OLDEST" ||
        slot.postType === "QUOTE_POST_HISTORICAL_OLDEST"
      ) {
        let quoteOrder: "NEWEST" | "OLDEST" | "HISTORICAL_OLDEST" = "NEWEST";
        if (slot.postType === "QUOTE_POST_OLDEST") quoteOrder = "OLDEST";
        if (slot.postType === "QUOTE_POST_HISTORICAL_OLDEST") quoteOrder = "HISTORICAL_OLDEST";

        const enq = await enqueueQuotePost(
          {
            xAccountId,
            scheduledAt: finalScheduledUtc,
            order: quoteOrder,
            commentText: slot.commentTemplate?.trim() || undefined,
            fetcherAdapter,
            customIdempotencyKey: slotIdempotencyKey,
            resolveAtRuntime: true,
          },
          prisma
        );

        if (enq.success && enq.job) {
          result.scheduledCount++;
          result.results.push({
            slotId: slot.id,
            timeJst: slot.time,
            postType: slot.postType,
            status: "ENQUEUED",
            jobId: enq.job.id,
          });
        } else if (enq.skippedReason === "DUPLICATE_IDEMPOTENCY_SLOT") {
          result.skippedCount++;
          result.results.push({
            slotId: slot.id,
            timeJst: slot.time,
            postType: slot.postType,
            status: "SKIPPED_ALREADY_EXISTS",
            reason: "Job already exists in this schedule slot (idempotency unique constraint)",
          });
        } else {
          result.skippedCount++;
          result.results.push({
            slotId: slot.id,
            timeJst: slot.time,
            postType: slot.postType,
            status: "FAILED",
            reason: enq.skippedReason,
          });
        }
      }
    } catch (slotErr: any) {
      result.skippedCount++;
      result.results.push({
        slotId: slot.id,
        timeJst: slot.time,
        postType: slot.postType,
        status: "FAILED",
        reason: slotErr?.message || "Slot execution failed",
      });
    }
  }

  return result;
}

export function getJstDateString(date: Date = new Date(), dayOffset = 0): string {
  const target = new Date(date.getTime() + dayOffset * 24 * 60 * 60 * 1000);
  return target.toLocaleDateString("en-CA", { timeZone: "Asia/Tokyo" });
}

export interface CoordinateAllActiveAccountsOptions {
  daysAhead?: number; // 1 = today only, 2 = today + tomorrow
  fetcherAdapter?: TwitterTargetFetcherAdapter;
  now?: Date;
  recoveryWindowMinutes?: number;
}

export interface CoordinateAllActiveAccountsResult {
  totalAccounts: number;
  processedAccounts: number;
  totalSlotsScheduled: number;
  totalSlotsSkipped: number;
  datesProcessed: string[];
  accountResults: CoordinateScheduleResult[];
  errors: Array<{ xAccountId: string; error: string }>;
}

/**
 * Automates schedule job generation for all active accounts without requiring
 * manual user intervention. Can be invoked periodically by a scheduled Cron.
 */
export async function coordinateAllActiveAccounts(
  options: CoordinateAllActiveAccountsOptions = {},
  prisma: PrismaClient = defaultPrisma
): Promise<CoordinateAllActiveAccountsResult> {
  const {
    daysAhead = 2, // Default to 2 days (Today + Tomorrow) to fully cover midnight 00:00-02:59 slots without gaps
    fetcherAdapter,
    now = new Date(),
    recoveryWindowMinutes = 60,
  } = options;

  const activeAccounts = await prisma.xAccount.findMany({
    where: {
      isActive: true,
      normalPostEnabled: true,
    },
    select: {
      id: true,
      scheduleSlots: true,
      replyTemplate: true,
      normalPostFluctuation: true,
    },
  });

  const datesToProcess: string[] = [];
  for (let i = 0; i < Math.max(1, daysAhead); i++) {
    datesToProcess.push(getJstDateString(now, i));
  }

  const result: CoordinateAllActiveAccountsResult = {
    totalAccounts: activeAccounts.length,
    processedAccounts: 0,
    totalSlotsScheduled: 0,
    totalSlotsSkipped: 0,
    datesProcessed: datesToProcess,
    accountResults: [],
    errors: [],
  };

  for (const account of activeAccounts) {
    try {
      // Determine schedule slots for this account
      let slots = DEFAULT_SCHEDULE_SLOTS;
      const accountScheduleSlots = (account as any).scheduleSlots;
      if (accountScheduleSlots && accountScheduleSlots.trim().length > 0) {
        try {
          slots = normalizeScheduleSlots(JSON.parse(accountScheduleSlots), true);
        } catch (e) {
          slots = DEFAULT_SCHEDULE_SLOTS;
        }
      } else if (account.replyTemplate && account.replyTemplate.startsWith("[SCHEDULE_JSON]")) {
        try {
          slots = normalizeScheduleSlots(JSON.parse(account.replyTemplate.replace("[SCHEDULE_JSON]", "").trim()), true);
        } catch (e) {
          slots = DEFAULT_SCHEDULE_SLOTS;
        }
      }

      for (const jstDate of datesToProcess) {
        const coordRes = await coordinateDailySchedule(
          {
            xAccountId: account.id,
            jstDateStringYmd: jstDate,
            slots,
            fetcherAdapter,
            fluctuationMinutes: account.normalPostFluctuation || 0,
            recoveryWindowMinutes,
            now,
          },
          prisma
        );

        result.totalSlotsScheduled += coordRes.scheduledCount;
        result.totalSlotsSkipped += coordRes.skippedCount;
        result.accountResults.push(coordRes);
      }

      result.processedAccounts++;
    } catch (err: any) {
      result.errors.push({
        xAccountId: account.id,
        error: err?.message || "Coordination failed",
      });
    }
  }

  return result;
}
