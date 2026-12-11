import assert from "node:assert";
import { test, describe } from "node:test";
import {
  uploadVideoWithAsyncPolling,
  MockMediaUploadAdapter,
  MediaUploadAdapter,
} from "../src/lib/mediaUploadManager";

describe("X-Driver Phase 6: Async Media & Video Upload Tests", () => {
  test("Test 1: 非同期動画アップロードがポーリングを経て正常完了（succeeded）し、mediaIdを取得できる", async () => {
    const mockAdapter = new MockMediaUploadAdapter();
    const fakeVideoBuffer = Buffer.from("fake_mp4_video_content_data");

    const result = await uploadVideoWithAsyncPolling(fakeVideoBuffer, "video/mp4", mockAdapter);

    assert.strictEqual(result.success, true);
    assert.ok(result.mediaId?.startsWith("mock_media_"));
  });

  test("Test 2: 非同期エンコード失敗時に即座にエラーを検知して安全に失敗結果を返す", async () => {
    const failingAdapter: MediaUploadAdapter = {
      initUpload: async () => ({ mediaId: "fail_media_1" }),
      appendChunk: async () => {},
      finalizeUpload: async () => ({ processingInfo: { state: "in_progress", checkAfterSecs: 1 } }),
      checkStatus: async () => ({
        mediaId: "fail_media_1",
        state: "failed",
        error: "Corrupted video frame at timestamp 00:03",
      }),
    };

    const result = await uploadVideoWithAsyncPolling(Buffer.from("corrupt"), "video/mp4", failingAdapter);

    assert.strictEqual(result.success, false);
    assert.strictEqual(result.error, "Corrupted video frame at timestamp 00:03");
  });

  test("Test 3: 最大待機時間超過時にワーカーがハングせず ASYNC_PROCESSING_TIMEOUT で中断する", async () => {
    const hangingAdapter: MediaUploadAdapter = {
      initUpload: async () => ({ mediaId: "hang_media_1" }),
      appendChunk: async () => {},
      finalizeUpload: async () => ({ processingInfo: { state: "in_progress", checkAfterSecs: 1 } }),
      checkStatus: async () => ({
        mediaId: "hang_media_1",
        state: "in_progress",
        checkAfterSecs: 1,
      }),
    };

    // Timeout limit set to 50ms
    const result = await uploadVideoWithAsyncPolling(Buffer.from("hang"), "video/mp4", hangingAdapter, 50);

    assert.strictEqual(result.success, false);
    assert.strictEqual(result.error, "ASYNC_PROCESSING_TIMEOUT");
  });
});
