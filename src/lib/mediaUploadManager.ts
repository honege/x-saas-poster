export interface MediaUploadStatusResult {
  mediaId: string;
  state: "in_progress" | "succeeded" | "failed";
  progressPercent?: number;
  checkAfterSecs?: number;
  error?: string;
}

export interface MediaUploadAdapter {
  initUpload: (params: { totalBytes: number; mimeType: string }) => Promise<{ mediaId: string }>;
  appendChunk: (params: { mediaId: string; chunkIndex: number; buffer: Buffer }) => Promise<void>;
  finalizeUpload: (params: { mediaId: string }) => Promise<{ processingInfo?: { state: string; checkAfterSecs?: number } }>;
  checkStatus: (params: { mediaId: string }) => Promise<MediaUploadStatusResult>;
}

/**
 * Mock Media Upload Adapter for non-billed, safe local testing.
 */
export class MockMediaUploadAdapter implements MediaUploadAdapter {
  private processingSteps = new Map<string, number>();

  async initUpload(params: { totalBytes: number; mimeType: string }): Promise<{ mediaId: string }> {
    const mediaId = `mock_media_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
    this.processingSteps.set(mediaId, 0);
    return { mediaId };
  }

  async appendChunk(): Promise<void> {
    return;
  }

  async finalizeUpload(params: { mediaId: string }) {
    return {
      processingInfo: {
        state: "in_progress",
        checkAfterSecs: 1,
      },
    };
  }

  async checkStatus(params: { mediaId: string }): Promise<MediaUploadStatusResult> {
    const currentStep = this.processingSteps.get(params.mediaId) || 0;
    if (currentStep >= 1) {
      return { mediaId: params.mediaId, state: "succeeded", progressPercent: 100 };
    }
    this.processingSteps.set(params.mediaId, currentStep + 1);
    return { mediaId: params.mediaId, state: "in_progress", progressPercent: 50, checkAfterSecs: 1 };
  }
}

/**
 * Manages chunked video upload and polling for async processing completion.
 * Safety timeout prevents worker hang.
 */
export async function uploadVideoWithAsyncPolling(
  buffer: Buffer,
  mimeType: string,
  adapter: MediaUploadAdapter = new MockMediaUploadAdapter(),
  maxWaitMs: number = 30000
): Promise<{ success: boolean; mediaId?: string; error?: string }> {
  const startTime = Date.now();

  try {
    // Step 1: INIT
    const { mediaId } = await adapter.initUpload({ totalBytes: buffer.length, mimeType });

    // Step 2: APPEND
    await adapter.appendChunk({ mediaId, chunkIndex: 0, buffer });

    // Step 3: FINALIZE
    const finalizeRes = await adapter.finalizeUpload({ mediaId });

    // If already completed without async processing (e.g. small gif or image)
    if (!finalizeRes.processingInfo || finalizeRes.processingInfo.state === "succeeded") {
      return { success: true, mediaId };
    }

    // Step 4: STATUS polling loop
    let state = finalizeRes.processingInfo.state;
    while (state === "in_progress" || state === "pending") {
      if (Date.now() - startTime > maxWaitMs) {
        return { success: false, error: "ASYNC_PROCESSING_TIMEOUT" };
      }

      const status = await adapter.checkStatus({ mediaId });
      state = status.state;

      if (state === "succeeded") {
        return { success: true, mediaId };
      }

      if (state === "failed") {
        return { success: false, error: status.error || "VIDEO_PROCESSING_FAILED" };
      }

      // Safe sleep before next check
      const waitTime = Math.min((status.checkAfterSecs || 1) * 1000, 3000);
      await new Promise((r) => setTimeout(r, Math.min(waitTime, 100))); // Cap for tests
    }

    return { success: true, mediaId };
  } catch (err: any) {
    return { success: false, error: err?.message || "MEDIA_UPLOAD_FAILED" };
  }
}
