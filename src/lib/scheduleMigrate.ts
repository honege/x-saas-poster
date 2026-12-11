import { PrismaClient } from "@prisma/client";
import { prisma as defaultPrisma } from "./prisma";
import { ScheduleSlot, DEFAULT_SCHEDULE_SLOTS, normalizeScheduleSlots } from "./queue/scheduleTypes";

export interface MigrationAccountResult {
  xAccountId: string;
  handle: string;
  status:
    | "MIGRATED"
    | "ALREADY_MIGRATED"
    | "NO_LEGACY_SCHEDULE"
    | "CONFLICT_PRESERVED"
    | "CORRUPTED_JSON_SKIPPED"
    | "ERROR";
  slotsCount?: number;
  message: string;
}

export interface ScheduleMigrationSummary {
  totalInspected: number;
  migratedCount: number;
  alreadyMigratedCount: number;
  noLegacyCount: number;
  conflictCount: number;
  corruptedCount: number;
  errorCount: number;
  isDryRun: boolean;
  results: MigrationAccountResult[];
}

/**
 * Safely migrates legacy schedule JSON stored inside `replyTemplate` (prefixed with [SCHEDULE_JSON])
 * into the dedicated `scheduleSlots` column.
 *
 * Guarantees:
 * 1. Non-destructive: Never deletes or overwrites existing valid `scheduleSlots`.
 * 2. Conflict-safe: If `scheduleSlots` already has different data, aborts overwrite and logs conflict.
 * 3. Preserves `replyTemplate`: Does not delete the original field to ensure zero data loss.
 * 4. Idempotent: Can be run multiple times safely without duplicate migrations.
 * 5. Data integrity: Validates parsed JSON before writing and verifies DB match after writing.
 */
export async function migrateScheduleSlotsFromReplyTemplate(
  options: {
    dryRun?: boolean;
    accountId?: string;
  } = {},
  prisma: PrismaClient = defaultPrisma
): Promise<ScheduleMigrationSummary> {
  const isDryRun = options.dryRun ?? false;

  const whereClause: any = {};
  if (options.accountId) {
    whereClause.id = options.accountId;
  }

  const accounts = await prisma.xAccount.findMany({
    where: whereClause,
  });

  const summary: ScheduleMigrationSummary = {
    totalInspected: accounts.length,
    migratedCount: 0,
    alreadyMigratedCount: 0,
    noLegacyCount: 0,
    conflictCount: 0,
    corruptedCount: 0,
    errorCount: 0,
    isDryRun,
    results: [],
  };

  for (const account of accounts) {
    const rawTemplate = account.replyTemplate;
    const currentSlots = (account as any).scheduleSlots as string | null | undefined;

    // Check if replyTemplate contains legacy schedule JSON
    if (!rawTemplate || !rawTemplate.startsWith("[SCHEDULE_JSON]")) {
      summary.noLegacyCount++;
      summary.results.push({
        xAccountId: account.id,
        handle: account.handle,
        status: "NO_LEGACY_SCHEDULE",
        message: "No [SCHEDULE_JSON] prefix in replyTemplate.",
      });
      continue;
    }

    const jsonString = rawTemplate.replace("[SCHEDULE_JSON]", "").trim();

    // Validate JSON structure
    let parsedSlots: ScheduleSlot[];
    try {
      const raw = JSON.parse(jsonString);
      if (!Array.isArray(raw)) {
        throw new Error("Parsed schedule is not an array");
      }
      parsedSlots = normalizeScheduleSlots(raw, true);
    } catch (parseErr: any) {
      summary.corruptedCount++;
      summary.results.push({
        xAccountId: account.id,
        handle: account.handle,
        status: "CORRUPTED_JSON_SKIPPED",
        message: `Corrupted legacy JSON in replyTemplate: ${parseErr.message}`,
      });
      continue;
    }

    // Normalized canonical JSON representation
    const normalizedJson = JSON.stringify(parsedSlots);

    // Case A: scheduleSlots is ALREADY populated
    if (currentSlots && currentSlots.trim().length > 0) {
      try {
        const existingParsed = JSON.parse(currentSlots);
        const existingNormalized = JSON.stringify(existingParsed);

        if (existingNormalized === normalizedJson) {
          summary.alreadyMigratedCount++;
          summary.results.push({
            xAccountId: account.id,
            handle: account.handle,
            status: "ALREADY_MIGRATED",
            slotsCount: parsedSlots.length,
            message: "scheduleSlots already contains identical schedule data.",
          });
          continue;
        } else {
          // Conflict: scheduleSlots has data, but it differs from legacy replyTemplate!
          // Guard: Strictly DO NOT overwrite existing dedicated data.
          summary.conflictCount++;
          summary.results.push({
            xAccountId: account.id,
            handle: account.handle,
            status: "CONFLICT_PRESERVED",
            slotsCount: existingParsed.length,
            message:
              "Conflict detected: scheduleSlots already contains different customized data. Existing scheduleSlots preserved without overwrite.",
          });
          continue;
        }
      } catch (e) {
        // currentSlots contains non-parsable data, preserve as conflict
        summary.conflictCount++;
        summary.results.push({
          xAccountId: account.id,
          handle: account.handle,
          status: "CONFLICT_PRESERVED",
          message: "Existing scheduleSlots contains unparsable data; preserved to avoid overwriting.",
        });
        continue;
      }
    }

    // Case B: scheduleSlots is empty / null -> Safe to migrate
    if (isDryRun) {
      summary.migratedCount++;
      summary.results.push({
        xAccountId: account.id,
        handle: account.handle,
        status: "MIGRATED",
        slotsCount: parsedSlots.length,
        message: "[DRY-RUN] Would safely migrate scheduleSlots without altering replyTemplate.",
      });
      continue;
    }

    try {
      await prisma.xAccount.update({
        where: { id: account.id },
        data: {
          scheduleSlots: normalizedJson,
          // CRITICAL: We deliberately DO NOT delete replyTemplate to prevent any data loss!
        } as any,
      });

      // Verify DB consistency
      const verified = await prisma.xAccount.findUnique({
        where: { id: account.id },
      });

      if ((verified as any)?.scheduleSlots !== normalizedJson) {
        throw new Error("Verification failed: written scheduleSlots does not match expected JSON.");
      }

      summary.migratedCount++;
      summary.results.push({
        xAccountId: account.id,
        handle: account.handle,
        status: "MIGRATED",
        slotsCount: parsedSlots.length,
        message: "Successfully migrated schedule slots to scheduleSlots column and verified consistency.",
      });
    } catch (err: any) {
      summary.errorCount++;
      summary.results.push({
        xAccountId: account.id,
        handle: account.handle,
        status: "ERROR",
        message: `Failed to update scheduleSlots: ${err.message}`,
      });
    }
  }

  return summary;
}
