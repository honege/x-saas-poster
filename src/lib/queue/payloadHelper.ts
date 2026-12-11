import { JobPayloadSnapshot, JobType } from "./types";

/**
 * Creates a clean snapshot payload object to freeze execution details
 * at the moment of Job creation.
 */
export function createPayloadSnapshot(params: {
  content: string;
  xAccountId: string;
  jobType: JobType;
  mediaUrls?: string[];
  replyContent?: string;
  replyMediaUrls?: string[];
  sourceStockId?: string;
  targetHandle?: string;
  targetTweetId?: string;
  extra?: Record<string, any>;
}): JobPayloadSnapshot {
  if (!params.content || params.content.trim().length === 0) {
    throw new Error("Payload content cannot be empty.");
  }
  if (!params.xAccountId) {
    throw new Error("xAccountId is required in payload snapshot.");
  }

  return {
    content: params.content.trim(),
    xAccountId: params.xAccountId,
    jobType: params.jobType,
    mediaUrls: params.mediaUrls ? [...params.mediaUrls] : undefined,
    replyContent: params.replyContent ? params.replyContent.trim() : undefined,
    replyMediaUrls: params.replyMediaUrls ? [...params.replyMediaUrls] : undefined,
    sourceStockId: params.sourceStockId,
    targetHandle: params.targetHandle,
    targetTweetId: params.targetTweetId,
    extra: params.extra ? { ...params.extra } : undefined,
  };
}
