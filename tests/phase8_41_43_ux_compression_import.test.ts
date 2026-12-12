import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { buildAccountsOverviewForUser } from "../src/app/api/accounts/overview/route";
import {
  calculateResizedDimensions,
  compressImageForUpload,
  fixFilenameExtension,
  formatReadableSize,
  IMAGE_COMPRESSION_CONFIG,
  shouldSkipRecompression,
  validateImageInputSafety,
} from "../src/lib/clientImageCompression";
import {
  clearMediaUsageCacheForUser,
  getUserMediaUsageReport,
} from "../src/lib/mediaUsageService";
import {
  fetchOfficialXPostByUrl,
  ingestOfficialXMediaToStorage,
  parseOfficialXPostUrl,
  validateOfficialXMediaDownloadUrl,
} from "../src/lib/xPostImportService";

const VALID_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01,
]);
const VALID_MP4 = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
]);
const FAKE_HTML = Buffer.from("<html><body>not an image</body></html>");

// ============================================================
// Phase 8-41: Compact Timeline & Full Accounts Overview
// ============================================================

test("Phase 8-41 [Timeline]: Compact layout specs preserved without text truncation or video autoplay", () => {
  const filePath = path.join(
    process.cwd(),
    "src/app/dashboard/accounts/[id]/timeline/TimelineClientPage.tsx"
  );
  const src = fs.readFileSync(filePath, "utf8");

  assert.ok(src.includes("padding: '9px 12px'"), "Compact card padding 9px 12px");
  assert.ok(src.includes("gap: '7px'"), "Compact gap between cards 7px");
  assert.ok(src.includes("width: '26px'"), "Compact avatar 26px");
  assert.ok(src.includes("fontSize: '14px'"), "14px post content");
  assert.ok(src.includes("fontSize: '12px'"), "12px timestamp/link");
  assert.ok(src.includes("Xで見る"), "X link retained");
  assert.ok(src.includes("詳細ログ"), "Detailed logs link retained");
  assert.ok(!src.includes("autoPlay"), "Video autoplay strictly forbidden");
  assert.ok(!src.includes("WebkitLineClamp"), "Timeline content must NOT be forcibly truncated");
});

test("Phase 8-41 [Accounts Overview]: Aggregates DB cleanly with 0 X API calls, 0 secrets, accurate stats, and user isolation", async () => {
  const now = new Date();
  const nextSlot = new Date(now.getTime() + 3600_000);
  const postedAt = new Date(now.getTime() - 7200_000);

  const mockAccounts = [
    {
      id: "acc_a",
      userId: "user_1",
      handle: "@alpha",
      isActive: true,
      normalPostEnabled: true,
      postingApiProvider: "OFFICIAL",
      apiKey: "SECRET_KEY_MUST_NOT_LEAK",
      accessToken: "SECRET_TOKEN_MUST_NOT_LEAK",
    },
    {
      id: "acc_b",
      userId: "user_1",
      handle: "@beta",
      isActive: true,
      normalPostEnabled: false,
      postingApiProvider: "TWITTERAPI_IO",
      twitterApiIoApiKey: "SECRET_EXT_KEY",
    },
    {
      id: "acc_other_user",
      userId: "user_2",
      handle: "@other",
      isActive: true,
      normalPostEnabled: true,
      postingApiProvider: "OFFICIAL",
    },
  ];

  const mockDb: any = {
    xAccount: {
      findMany: async ({ where, select }: any) => {
        return mockAccounts
          .filter((a) => a.userId === where.userId)
          .map((a) => {
            const out: any = {};
            for (const k of Object.keys(select)) {
              if (select[k]) out[k] = (a as any)[k];
            }
            return out;
          });
      },
    },
    normalPostStock: {
      groupBy: async () => [
        { xAccountId: "acc_a", _count: { _all: 12 } },
        { xAccountId: "acc_b", _count: { _all: 5 } },
      ],
      findMany: async () => [],
    },
    postJob: {
      findMany: async ({ where }: any) => {
        if (where.status === "PENDING") {
          return [{ xAccountId: "acc_a", scheduledAt: nextSlot, jobType: "NORMAL_POST" }];
        }
        if (where.publishedTweetId) {
          return [
            {
              xAccountId: "acc_a",
              publishedTweetId: "199888777666555444",
              payload: { content: "最新成功ツイート本文テスト" },
              sourceStockId: null,
            },
          ];
        }
        return [];
      },
    },
    postLog: {
      findMany: async () => [
        {
          id: "log_1",
          xAccountId: "acc_a",
          newPostId: "199888777666555444",
          postType: "NORMAL_POST",
          replyContent: null,
          createdAt: postedAt,
        },
        // Mock ID should be excluded from latest success post!
        {
          id: "log_mock",
          xAccountId: "acc_b",
          newPostId: "mock_tw_12345",
          postType: "NORMAL_POST",
          replyContent: null,
          createdAt: postedAt,
        },
      ],
    },
  };

  const overview = await buildAccountsOverviewForUser("user_1", mockDb);

  assert.equal(overview.summary.totalAccounts, 2);
  assert.equal(overview.summary.autoPostOnCount, 1);
  assert.equal(overview.summary.autoPostOffCount, 1);
  assert.equal(overview.summary.totalPendingStocks, 17);

  // Ensure cross-user account excluded
  assert.equal(overview.accounts.some((a) => a.id === "acc_other_user"), false);

  // Ensure ZERO secrets leaked anywhere in JSON
  const serialized = JSON.stringify(overview);
  assert.ok(!serialized.includes("SECRET_KEY_MUST_NOT_LEAK"));
  assert.ok(!serialized.includes("SECRET_TOKEN_MUST_NOT_LEAK"));
  assert.ok(!serialized.includes("SECRET_EXT_KEY"));

  // Verify account A (has latest success post & next job)
  const accA = overview.accounts.find((a) => a.id === "acc_a")!;
  assert.equal(accA.pendingStockCount, 12);
  assert.equal(accA.nextScheduledAt, nextSlot.toISOString());
  assert.equal(accA.latestSuccessPost?.postId, "199888777666555444");
  assert.equal(accA.latestSuccessPost?.contentPreview, "最新成功ツイート本文テスト");
  assert.equal(accA.latestSuccessPost?.postUrl, "https://x.com/alpha/status/199888777666555444");

  // Verify account B (mock log excluded -> null -> UI shows "投稿履歴なし" and "予約なし")
  const accB = overview.accounts.find((a) => a.id === "acc_b")!;
  assert.equal(accB.nextScheduledAt, null);
  assert.equal(accB.latestSuccessPost, null);
});

// ============================================================
// Phase 8-42: Image Compression & Media Usage / Safe Cleanup
// ============================================================

test("Phase 8-42 [Image Compression]: Resize ratio, skip-small threshold, safety caps, video bypass, extension fix", async () => {
  // Small image <= 1MB and <= 2048px -> skip recompression
  assert.equal(
    shouldSkipRecompression({ sizeBytes: 800 * 1024, width: 1600, height: 1200 }),
    true
  );
  // Large size > 1MB -> do NOT skip
  assert.equal(
    shouldSkipRecompression({ sizeBytes: 2.5 * 1024 * 1024, width: 1600, height: 1200 }),
    false
  );
  // Large dimension > 2048px -> do NOT skip
  assert.equal(
    shouldSkipRecompression({ sizeBytes: 500 * 1024, width: 3000, height: 2000 }),
    false
  );

  // Aspect ratio preservation (landscape & portrait)
  assert.deepEqual(calculateResizedDimensions(4000, 3000, 2048), {
    width: 2048,
    height: 1536,
    resized: true,
  });
  assert.deepEqual(calculateResizedDimensions(3000, 4000, 2048), {
    width: 1536,
    height: 2048,
    resized: true,
  });
  assert.deepEqual(calculateResizedDimensions(1920, 1080, 2048), {
    width: 1920,
    height: 1080,
    resized: false,
  });

  // Safety caps (30MB / 40MP)
  assert.equal(
    validateImageInputSafety({ sizeBytes: IMAGE_COMPRESSION_CONFIG.MAX_INPUT_BYTES + 1 }).valid,
    false
  );
  assert.equal(
    validateImageInputSafety({ sizeBytes: 2 * 1024 * 1024, width: 8000, height: 6000 }).valid,
    false
  );
  assert.equal(
    validateImageInputSafety({ sizeBytes: 4 * 1024 * 1024, width: 4000, height: 3000 }).valid,
    true
  );

  // Video bypasses image compression untouched
  const mp4Blob = new Blob([VALID_MP4], { type: "video/mp4" });
  const videoRes = await compressImageForUpload(mp4Blob, {
    filename: "clip.mp4",
    mimeType: "video/mp4",
  });
  assert.equal(videoRes.isCompressed, false);
  assert.equal(videoRes.contentType, "video/mp4");
  assert.equal(videoRes.filename, "clip.mp4");

  // Extension & readable size formatting
  assert.equal(fixFilenameExtension("photo.PNG", "jpg"), "photo.jpg");
  assert.equal(formatReadableSize(3.8 * 1024 * 1024), "3.8MB");
  assert.equal(formatReadableSize(620 * 1024), "620KB");
});

test("Phase 8-42 [Media Usage & Cleanup]: Strictly scopes to x-driver/{userId}/, excludes Auto-Threads media/, protects active refs, caches 10m", async () => {
  clearMediaUsageCacheForUser("usr_u1");
  const now = new Date("2026-12-13T00:00:00Z");
  const oldDate = new Date("2026-10-01T00:00:00Z"); // > 30 days ago
  const recentDate = new Date("2026-12-05T00:00:00Z"); // < 30 days ago

  const base = "https://media.toolking.jp";
  const uPostedOld = `${base}/x-driver/usr_u1/acc_1/old_posted.jpg`;
  const uPostedOldStillInJob = `${base}/x-driver/usr_u1/acc_1/old_in_job.jpg`;
  const uUnposted = `${base}/x-driver/usr_u1/acc_1/unposted.mp4`;
  const uRecentPosted = `${base}/x-driver/usr_u1/acc_1/recent.png`;

  let listCalls = 0;
  const listPagesImpl = async (prefix: string) => {
    listCalls++;
    assert.equal(prefix, "x-driver/usr_u1/");
    return [
      { key: "x-driver/usr_u1/acc_1/old_posted.jpg", sizeBytes: 500_000, lastModified: oldDate },
      { key: "x-driver/usr_u1/acc_1/old_in_job.jpg", sizeBytes: 300_000, lastModified: oldDate },
      { key: "x-driver/usr_u1/acc_1/unposted.mp4", sizeBytes: 5_000_000, lastModified: oldDate },
      { key: "x-driver/usr_u1/acc_1/recent.png", sizeBytes: 200_000, lastModified: recentDate },
      // Auto-Threads object MUST be filtered out even if somehow returned
      { key: "media/usr_u1/2026/10/threads.jpg", sizeBytes: 9_999_999, lastModified: oldDate },
    ];
  };

  const mockPrisma: any = {
    xAccount: {
      findMany: async () => [{ id: "acc_1", replyMediaUrl: null }],
    },
    normalPostStock: {
      findMany: async () => [
        { mediaUrls: uPostedOld, replyMediaUrls: null, isPosted: true, createdAt: oldDate },
        { mediaUrls: uPostedOldStillInJob, replyMediaUrls: null, isPosted: true, createdAt: oldDate },
        { mediaUrls: uUnposted, replyMediaUrls: null, isPosted: false, createdAt: oldDate },
        { mediaUrls: uRecentPosted, replyMediaUrls: null, isPosted: true, createdAt: recentDate },
      ],
    },
    postJob: {
      findMany: async () => [
        { payload: { mediaUrls: [uPostedOldStillInJob] } },
      ],
    },
    postLog: {
      findMany: async () => [],
    },
  };

  const r1 = await getUserMediaUsageReport(
    { userId: "usr_u1", now, prisma: mockPrisma },
    { env: { R2_PUBLIC_URL: base }, listPagesImpl }
  );

  assert.equal(r1.available, true);
  assert.equal(r1.cached, false);
  assert.equal(r1.totalFileCount, 4);
  assert.equal(r1.imageCount, 3);
  assert.equal(r1.videoCount, 1);
  assert.equal(r1.totalBytes, 6_000_000); // Auto-Threads 9.99MB excluded!
  assert.equal(r1.cleanupCandidates.autoDeleteEnabled, false);
  assert.equal(r1.cleanupCandidates.candidateCount, 1); // ONLY old_posted.jpg!
  assert.equal(r1.cleanupCandidates.estimatedReclaimableBytes, 500_000);

  // Second call within 10 min hits cache (no extra R2 LIST)
  const r2 = await getUserMediaUsageReport(
    { userId: "usr_u1", now: new Date(now.getTime() + 60_000), prisma: mockPrisma },
    { env: { R2_PUBLIC_URL: base }, listPagesImpl }
  );
  assert.equal(r2.cached, true);
  assert.equal(listCalls, 1);
});

// ============================================================
// Phase 8-43: X Post Import (URL Guard, Official API v2 Mock, SSRF Media Ingest)
// ============================================================

test("Phase 8-43 [URL & Media Host Validation]: Accepts official X URLs and blocks external/SSRF URLs", () => {
  const ok1 = parseOfficialXPostUrl("https://x.com/example_user/status/1999111222333444555");
  assert.equal(ok1.valid, true);
  assert.equal(ok1.postId, "1999111222333444555");
  assert.equal(ok1.authorHandleFromUrl, "@example_user");

  const ok2 = parseOfficialXPostUrl("https://mobile.twitter.com/i/web/status/1234567890123456789?s=20");
  assert.equal(ok2.valid, true);
  assert.equal(ok2.postId, "1234567890123456789");

  // Reject non-X hosts, private IPs, non-numeric IDs
  assert.equal(parseOfficialXPostUrl("https://evil.com/user/status/1234567890").valid, false);
  assert.equal(parseOfficialXPostUrl("http://127.0.0.1/user/status/1234567890").valid, false);
  assert.equal(parseOfficialXPostUrl("https://x.com/user/status/not_a_number").valid, false);
  assert.equal(parseOfficialXPostUrl("https://x.com/user").valid, false);

  // Media CDN allowlist
  assert.equal(validateOfficialXMediaDownloadUrl("https://pbs.twimg.com/media/abc.jpg").valid, true);
  assert.equal(validateOfficialXMediaDownloadUrl("https://video.twimg.com/ext_tw_video/1/vid.mp4").valid, true);
  assert.equal(validateOfficialXMediaDownloadUrl("http://169.254.169.254/latest/meta-data/").valid, false);
  assert.equal(validateOfficialXMediaDownloadUrl("https://evil.example.com/pic.jpg").valid, false);
});

test("Phase 8-43 [Official X API v2 Fetch & SSRF-Safe Media Ingest]: Mock photo+video extraction, redirect SSRF block, and R2 isolation", async () => {
  const fetchMock: typeof fetch = async (input, init) => {
    const url = String(input);
    const auth = (init?.headers as any)?.Authorization || "";
    assert.ok(auth.startsWith("OAuth "), "Official X API v2 read signed with OAuth 1.0a");
    assert.ok(url.includes("https://api.x.com/2/tweets/1999111222333444555"));
    assert.ok(url.includes("expansions=attachments.media_keys,author_id"));
    return new Response(
      JSON.stringify({
        data: {
          id: "1999111222333444555",
          author_id: "u99",
          text: "取り込みテスト本文",
          created_at: "2026-12-12T10:00:00Z",
          attachments: { media_keys: ["3_img1", "7_vid1", "16_gif1"] },
        },
        includes: {
          users: [{ id: "u99", username: "sample_author" }],
          media: [
            { media_key: "3_img1", type: "photo", url: "https://pbs.twimg.com/media/test1.jpg" },
            {
              media_key: "7_vid1",
              type: "video",
              duration_ms: 45_000,
              preview_image_url: "https://pbs.twimg.com/ext_tw_video_thumb/1.jpg",
              variants: [
                { content_type: "application/x-mpegURL", url: "https://video.twimg.com/pl.m3u8" },
                { content_type: "video/mp4", bit_rate: 832000, url: "https://video.twimg.com/low.mp4" },
                { content_type: "video/mp4", bit_rate: 2176000, url: "https://video.twimg.com/hd.mp4" },
              ],
            },
            { media_key: "16_gif1", type: "animated_gif" },
          ],
        },
      }),
      { status: 200 }
    );
  };

  const preview = await fetchOfficialXPostByUrl(
    {
      url: "https://x.com/sample_author/status/1999111222333444555",
      credentials: { apiKey: "k", apiSecret: "s", accessToken: "t", accessSecret: "ts" },
    },
    { fetchImpl: fetchMock }
  );

  assert.equal(preview.success, true);
  assert.equal(preview.apiProvider, "OFFICIAL");
  assert.equal(preview.estimatedCostUsd, 0.005);
  assert.equal(preview.authorHandle, "@sample_author");
  assert.equal(preview.text, "取り込みテスト本文");
  assert.equal(preview.media?.length, 2);
  assert.equal(preview.media?.[0].type, "IMAGE");
  assert.equal(preview.media?.[1].type, "VIDEO");
  assert.equal(preview.media?.[1].url, "https://video.twimg.com/hd.mp4");
  assert.ok(preview.unsupportedMediaNotes?.some((n) => n.includes("GIF")));

  // SSRF redirect rejection test
  const badRedirectRes = await ingestOfficialXMediaToStorage(
    {
      mediaUrl: "https://pbs.twimg.com/media/redirect.jpg",
      expectedKind: "IMAGE",
      userId: "usr_1",
      xAccountId: "acc_1",
    },
    {
      fetchImpl: async () =>
        new Response(null, {
          status: 302,
          headers: { location: "http://169.254.169.254/latest/meta-data/" },
        }),
    }
  );
  assert.equal(badRedirectRes.success, false);
  assert.equal(badRedirectRes.errorCode, "UNTRUSTED_REDIRECT_HOST");

  // Disguised HTML rejected by magic byte verification
  const fakeHtmlRes = await ingestOfficialXMediaToStorage(
    {
      mediaUrl: "https://pbs.twimg.com/media/fake.jpg",
      expectedKind: "IMAGE",
      userId: "usr_1",
      xAccountId: "acc_1",
    },
    {
      fetchImpl: async () => new Response(FAKE_HTML, { status: 200 }),
    }
  );
  assert.equal(fakeHtmlRes.success, false);
  assert.equal(fakeHtmlRes.errorCode, "UNSUPPORTED_MEDIA_FORMAT");

  // Valid JPEG saved cleanly under x-driver/{userId}/{xAccountId}/...
  let uploadedTarget: any = null;
  const goodImgRes = await ingestOfficialXMediaToStorage(
    {
      mediaUrl: "https://pbs.twimg.com/media/valid.jpg",
      expectedKind: "IMAGE",
      userId: "usr_1",
      xAccountId: "acc_1",
    },
    {
      fetchImpl: async () => new Response(VALID_JPEG, { status: 200 }),
      uploadBufferImpl: async (p) => {
        uploadedTarget = p;
        return {
          success: true,
          storageBackend: "R2",
          key: `x-driver/${p.userId}/${p.xAccountId}/test.jpg`,
          publicUrl: `https://media.toolking.jp/x-driver/${p.userId}/${p.xAccountId}/test.jpg`,
        };
      },
    }
  );
  assert.equal(goodImgRes.success, true);
  assert.equal(uploadedTarget.userId, "usr_1");
  assert.equal(uploadedTarget.xAccountId, "acc_1");
  assert.ok(goodImgRes.url?.startsWith("https://media.toolking.jp/x-driver/usr_1/acc_1/"));
});
