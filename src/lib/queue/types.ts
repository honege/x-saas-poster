import { JobType, JobStatus, PostJob } from "@prisma/client";

export { JobType, JobStatus };
export type { PostJob };

export type JobSubtype =
  | "NORMAL_POST"
  | "NORMAL_REPLY"
  | "QUOTE_POST"
  | "BUZZ_MEASUREMENT"
  | "BUZZ_AUTO_REPLY"
  | "VIDEO_POST";

export interface MediaUploadProgressState {
  xAccountId: string;
  sourceStockId?: string;
  mediaType: "IMAGE" | "VIDEO";
  mediaUrls: string[];
  mediaIds?: string[];
  mediaId?: string;
  stage:
    | "INITIALIZING"
    | "UPLOADED_PENDING_PROCESSING"
    | "READY_TO_POST"
    | "POST_SUBMITTED_UNKNOWN"
    | "POST_SUCCEEDED_DB_SYNC_PENDING";
  nextCheckAt?: string;
  mediaExpiresAt?: string;
  statusCheckCount?: number;
  uploadAttemptCount?: number;
  publishedTweetId?: string;
  updatedAt: string;
}

export interface JobPayloadSnapshot {
  content: string;
  mediaUrls?: string[];
  replyContent?: string;
  replyMediaUrls?: string[];
  sourceStockId?: string;
  xAccountId: string;
  jobType: JobType;
  jobSubtype?: JobSubtype;
  targetHandle?: string;
  targetTweetId?: string;
  resolveAtRuntime?: boolean;
  order?: "NEWEST" | "OLDEST" | "HISTORICAL_OLDEST" | "RANDOM";
  targetAccountHandleOverride?: string;
  mediaUploadState?: MediaUploadProgressState;
  extra?: Record<string, any>;
}

/**
 * Helper to reliably identify buzz measurement jobs (metrics inspection & LINE notification)
 * vs buzz chase reply jobs (posting actual reply tweet on X).
 */
export function isBuzzMeasurementJob(job: { jobType?: JobType | string; payload?: any }): boolean {
  const payload = (job.payload as JobPayloadSnapshot) || {};
  return Boolean(
    payload.jobSubtype === "BUZZ_MEASUREMENT" ||
    payload.extra?.isBuzzMeasurement ||
    (typeof payload.content === "string" && payload.content.startsWith("[BuzzMeasure]"))
  );
}


export interface CreatePostJobInput {
  xAccountId: string;
  jobType: JobType;
  scheduledAt: Date;
  idempotencyKey: string;
  payload: JobPayloadSnapshot;
  sourceStockId?: string;
  parentJobId?: string;
  maxAttempts?: number;
}

export interface MarkJobCompletedInput {
  publishedTweetId?: string;
}

export interface MarkJobFailedInput {
  errorCode?: string;
  errorMessage: string;
}

export interface ReleaseJobForRetryInput {
  nextRetryAt: Date;
  errorMessage?: string;
  errorCode?: string;
}
