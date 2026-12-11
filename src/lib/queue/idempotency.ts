import { JobType } from "./types";

export interface GenerateIdempotencyKeyParams {
  xAccountId: string;
  jobType: JobType;
  sourceIdentifier: string;
  scheduledAt: Date | string;
}

/**
 * Generates a unique, deterministic idempotency key for a PostJob.
 * Format: x-driver:{xAccountId}:{jobType}:{sourceIdentifier}:{scheduledAt_ISO}
 */
export function generateIdempotencyKey(params: GenerateIdempotencyKeyParams): string {
  const { xAccountId, jobType, sourceIdentifier, scheduledAt } = params;
  const isoDate = scheduledAt instanceof Date ? scheduledAt.toISOString() : new Date(scheduledAt).toISOString();
  return `x-driver:${xAccountId}:${jobType}:${sourceIdentifier}:${isoDate}`;
}

export interface GenerateSlotIdempotencyKeyParams {
  xAccountId: string;
  jstDateYmd: string; // "YYYY-MM-DD"
  slotId: string;     // e.g. "slot_1"
}

/**
 * Generates a stable, slot-anchored idempotency key for schedule coordination.
 * Format: slot:{xAccountId}:{jstDateYmd}:{slotId}
 * This physically guarantees at the database level that exactly one PostJob can ever
 * be created for a given account, date, and schedule slot, immune to Cron race conditions,
 * parallel execution, or fluctuation changes.
 */
export function generateSlotIdempotencyKey(params: GenerateSlotIdempotencyKeyParams): string {
  const { xAccountId, jstDateYmd, slotId } = params;
  return `slot:${xAccountId}:${jstDateYmd}:${slotId}`;
}

