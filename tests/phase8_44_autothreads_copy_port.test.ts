import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { fetchXPost, normalizeXUrl, XEngineError } from "../src/lib/xEngine";
import {
  decodeHtmlEntities,
  fetchThreadsPost,
  normalizeThreadsUrl,
} from "../src/lib/threadsEngine";
import {
  detectImportPlatform,
  fetchImportedPostFree,
  ingestExternalMediaToStorage,
  validateExternalMediaDownloadUrl,
} from "../src/lib/xPostImportService";
import { extractStoredPostMetrics } from "../src/lib/timelineMetrics";

async function runTests() {
  let passed = 0;
  const check = async (name: string, fn: () => void | Promise<void>) => {
    try {
      await fn();
      passed++;
      console.log(`PASS: ${name}`);
    } catch (err: any) {
      console.error(`FAIL: ${name}`);
      console.error(err?.stack || err);
      process.exitCode = 1;
    }
  };

  // 1. xEngine URL normalization
  await check("xEngine normalizes x.com / twitter.com / fxtwitter URLs and blocks other hosts", () => {
    const u1 = normalizeXUrl("https://x.com/test_user/status/1900123456789012345?s=20");
    assert.equal(u1.postId, "1900123456789012345");
    assert.equal(u1.username, "test_user");
    assert.equal(u1.canonicalUrl, "https://x.com/test_user/status/1900123456789012345");

    const u2 = normalizeXUrl("mobile.twitter.com/i/status/1900999888777666555");
    assert.equal(u2.postId, "1900999888777666555");

    assert.throws(() => normalizeXUrl("https://evil.example.com/status/12345"), (e: any) => {
      return e instanceof XEngineError && e.code === "INVALID_DOMAIN";
    });
  });

  // 2. xEngine FixTweet primary fetch (images + video, $0, zero api.x.com calls)
  await check("xEngine fetches X post via FixTweet primary provider with zero paid X API calls", async () => {
    const calledUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      calledUrls.push(url);
      if (url === "https://api.fxtwitter.com/status/1900123456789012345") {
        return new Response(
          JSON.stringify({
            code: 200,
            tweet: {
              id: "1900123456789012345",
              text: "Auto-Threads方式のX取得テスト",
              author: { screen_name: "demo_x", name: "Demo X" },
              media: {
                all: [
                  {
                    type: "photo",
                    url: "https://pbs.twimg.com/media/demo1.jpg",
                    width: 1200,
                    height: 800,
                  },
                ],
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const res = await fetchXPost("https://x.com/demo_x/status/1900123456789012345", {
      fetchImpl: mockFetch,
    });
    assert.equal(res.success, true);
    assert.equal(res.providerUsed, "fxtwitter");
    assert.equal(res.data.text, "Auto-Threads方式のX取得テスト");
    assert.equal(res.data.media.length, 1);
    assert.equal(res.data.media[0].type, "image");
    assert.equal(calledUrls.some((u) => u.includes("api.x.com")), false);
  });

  // 3. xEngine automatic fallback from FixTweet (500) -> VxTwitter (200)
  await check("xEngine falls back from FixTweet to VxTwitter on transient error without paid API", async () => {
    const calledUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.includes("api.fxtwitter.com")) {
        return new Response("upstream error", { status: 503 });
      }
      if (url.includes("api.vxtwitter.com")) {
        return new Response(
          JSON.stringify({
            tweetID: "1900222222222222222",
            text: "VxTwitterフォールバック成功",
            user_screen_name: "fallback_user",
            media_extended: [
              {
                type: "video",
                url: "https://video.twimg.com/ext_tw_video/demo.mp4",
                thumbnail_url: "https://pbs.twimg.com/ext_tw_video_thumb/thumb.jpg",
                duration_millis: 15000,
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const res = await fetchXPost("https://x.com/fallback_user/status/1900222222222222222", {
      fetchImpl: mockFetch,
    });
    assert.equal(res.providerUsed, "vxtwitter");
    assert.equal(res.data.media[0].type, "video");
    assert.equal(calledUrls.length, 2);
    assert.equal(calledUrls.some((u) => u.includes("api.x.com")), false);
  });

  // 4. xEngine terminates immediately on 404 POST_NOT_FOUND
  await check("xEngine stops immediately on POST_NOT_FOUND (no unnecessary retry/fallback)", async () => {
    let calls = 0;
    const mockFetch: typeof fetch = async () => {
      calls++;
      return new Response("Not Found", { status: 404 });
    };

    await assert.rejects(
      () =>
        fetchXPost("https://x.com/missing/status/1900333333333333333", {
          fetchImpl: mockFetch,
        }),
      (err: any) => err instanceof XEngineError && err.code === "POST_NOT_FOUND"
    );
    assert.equal(calls, 1);
  });

  // 5. threadsEngine normalization & HTML/JSON extraction (carousel images + video)
  await check("threadsEngine normalizes threads.net/threads.com and extracts text + images + video", async () => {
    const norm = await normalizeThreadsUrl("https://www.threads.com/@sample_creator/post/C8abcXYZ123");
    assert.equal(norm.canonicalUrl, "https://www.threads.net/@sample_creator/post/C8abcXYZ123");
    assert.equal(norm.shortcode, "C8abcXYZ123");
    assert.equal(norm.username, "@sample_creator");
    assert.equal(decodeHtmlEntities("A &amp; B &#39;C&#39;"), "A & B 'C'");

    const embeddedJson = JSON.stringify({
      require: [
        [
          {
            post: {
              code: "C8abcXYZ123",
              user: { username: "sample_creator" },
              caption: { text: "Threads投稿の本文コピー検証です！" },
              carousel_media: [
                {
                  image_versions2: {
                    candidates: [
                      {
                        url: "https://scontent-nrt1-1.cdninstagram.com/v/t51.2885-15/img1_hd.jpg",
                        width: 1080,
                      },
                      {
                        url: "https://scontent-nrt1-1.cdninstagram.com/v/t51.2885-15/s150x150/avatar.jpg",
                        width: 150,
                      },
                    ],
                  },
                },
                {
                  video_versions: [
                    {
                      url: "https://video-nrt1-1.xx.fbcdn.net/o1/v/t16/f2/m69/xpv_progressive_demo.mp4",
                      width: 720,
                    },
                  ],
                },
              ],
            },
          },
        ],
      ],
    });

    const mockHtml = `<html><head><meta property="og:description" content="short"></head><body><script type="application/json">${embeddedJson}</script></body></html>`;

    const res = await fetchThreadsPost("https://www.threads.net/@sample_creator/post/C8abcXYZ123", {
      fetchImpl: async () => new Response(mockHtml, { status: 200 }),
    });

    assert.equal(res.success, true);
    assert.equal(res.data.text, "Threads投稿の本文コピー検証です！");
    assert.equal(res.data.mediaCount, 2);
    assert.equal(res.data.mediaItems[0].type, "image");
    assert.ok(res.data.mediaItems[0].url.includes("img1_hd.jpg"));
    assert.equal(res.data.mediaItems[1].type, "video");
    assert.ok(res.data.mediaItems[1].url.includes("xpv_progressive_demo.mp4"));
  });

  // 6. fetchImportedPostFree never calls paid X Official API even on failure
  await check("fetchImportedPostFree returns $0 cost and NEVER falls back to paid X Official API", async () => {
    assert.equal(detectImportPlatform("https://www.threads.net/@a/post/ABC"), "threads");
    assert.equal(detectImportPlatform("https://x.com/a/status/123456"), "x");

    const calledUrls: string[] = [];
    const res = await fetchImportedPostFree(
      { url: "https://x.com/a/status/1900444444444444444" },
      {
        fetchImpl: async (input) => {
          calledUrls.push(String(input));
          return new Response("Service Unavailable", { status: 503 });
        },
      }
    );

    assert.equal(res.success, false);
    assert.equal(res.estimatedCostUsd, 0);
    assert.equal(res.apiProvider, "AUTOTHREADS_X_ENGINE");
    assert.equal(calledUrls.some((u) => u.includes("api.x.com")), false);
  });

  // 7. SSRF-safe media mirroring supports X & Threads CDNs and blocks untrusted hosts/redirects
  await check("External media mirroring allows X & Threads CDNs, blocks SSRF, saves to x-driver path", async () => {
    assert.equal(
      validateExternalMediaDownloadUrl("https://pbs.twimg.com/media/abc.jpg").valid,
      true
    );
    assert.equal(
      validateExternalMediaDownloadUrl("https://scontent-nrt1-1.cdninstagram.com/v/photo.jpg").valid,
      true
    );
    assert.equal(
      validateExternalMediaDownloadUrl("https://video-nrt1-1.xx.fbcdn.net/v/clip.mp4").valid,
      true
    );
    assert.equal(
      validateExternalMediaDownloadUrl("http://pbs.twimg.com/media/abc.jpg").valid,
      false
    );
    assert.equal(
      validateExternalMediaDownloadUrl("https://127.0.0.1/secret.jpg").valid,
      false
    );
    assert.equal(
      validateExternalMediaDownloadUrl("https://169.254.169.254/latest/meta-data").valid,
      false
    );
    assert.equal(
      validateExternalMediaDownloadUrl("https://static.cdninstagram.com/rsrc.php/icon.png").valid,
      false
    );

    // Minimal valid PNG magic bytes
    const pngBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ]);

    let capturedUploadParams: any = null;
    const saved = await ingestExternalMediaToStorage(
      {
        mediaUrl: "https://scontent-nrt1-1.cdninstagram.com/v/t51.2885-15/pic.png",
        expectedKind: "IMAGE",
        userId: "user-1",
        xAccountId: "acc-1",
      },
      {
        fetchImpl: async () =>
          new Response(pngBytes, { status: 200, headers: { "content-type": "image/png" } }),
        uploadBufferImpl: async (p) => {
          capturedUploadParams = p;
          return {
            success: true,
            objectKey: `x-driver/${p.userId}/${p.xAccountId}/test-uuid.png`,
            publicUrl: `https://media.toolking.jp/x-driver/${p.userId}/${p.xAccountId}/test-uuid.png`,
          };
        },
      }
    );

    assert.equal(saved.success, true);
    assert.ok(saved.url?.startsWith("https://media.toolking.jp/x-driver/user-1/acc-1/"));
    assert.equal(capturedUploadParams.mimeType, "image/png");

    // Redirect to untrusted host must be blocked!
    const blockedRedirect = await ingestExternalMediaToStorage(
      {
        mediaUrl: "https://scontent-nrt1-1.cdninstagram.com/v/redirect",
        expectedKind: "IMAGE",
        userId: "user-1",
        xAccountId: "acc-1",
      },
      {
        fetchImpl: async () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://169.254.169.254/latest/meta-data" },
          }),
      }
    );
    assert.equal(blockedRedirect.success, false);
    assert.equal(blockedRedirect.errorCode, "UNTRUSTED_REDIRECT_HOST");
  });

  // 8. Timeline DB-only metrics helper (Section 7)
  await check("extractStoredPostMetrics handles absent metrics as null (未取得) and parses stored metrics", () => {
    const prodPayload = {
      extra: { order: "SEQUENTIAL", category: "NORMAL" },
      content: "通常投稿テキスト",
    };
    const absent = extractStoredPostMetrics(prodPayload);
    assert.equal(absent.hasAnyMetric, false);
    assert.equal(absent.impressions, null);
    assert.equal(absent.likes, null);
    assert.equal(absent.retweets, null);
    assert.equal(absent.replies, null);

    const withMetrics = extractStoredPostMetrics({
      metrics: { impressions: 1234, likes: 56, retweets: 12, replies: 4 },
    });
    assert.equal(withMetrics.hasAnyMetric, true);
    assert.equal(withMetrics.impressions, 1234);
    assert.equal(withMetrics.likes, 56);
    assert.equal(withMetrics.retweets, 12);
    assert.equal(withMetrics.replies, 4);
  });

  // 9. Static verification of ported routes, UI features, and NO paid X API fallback
  await check("Ported routes & UI enforce auth, free Auto-Threads fetch, copy/share, and DB-only timeline metrics", () => {
    const xFetchRoute = fs.readFileSync(
      path.join(process.cwd(), "src/app/api/x/fetch-url/route.ts"),
      "utf8"
    );
    assert.ok(xFetchRoute.includes("getServerSession"));
    assert.ok(xFetchRoute.includes("fetchXPost"));
    assert.ok(!xFetchRoute.includes("fetchOfficialXPostByUrl"));

    const threadsFetchRoute = fs.readFileSync(
      path.join(process.cwd(), "src/app/api/threads/fetch-url/route.ts"),
      "utf8"
    );
    assert.ok(threadsFetchRoute.includes("getServerSession"));
    assert.ok(threadsFetchRoute.includes("fetchThreadsPost"));

    const importPostRoute = fs.readFileSync(
      path.join(process.cwd(), "src/app/api/accounts/[accountId]/import-post/route.ts"),
      "utf8"
    );
    assert.ok(importPostRoute.includes("fetchImportedPostFree"));
    assert.ok(!importPostRoute.includes("fetchOfficialXPostByUrl"));

    const panelSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/stock/PostCopyImporterPanel.tsx"),
      "utf8"
    );
    assert.ok(panelSrc.includes("/api/x/fetch-url"));
    assert.ok(panelSrc.includes("/api/threads/fetch-url"));
    assert.ok(panelSrc.includes("本文コピー"));
    assert.ok(panelSrc.includes("画像コピー"));
    assert.ok(panelSrc.includes("動画保存・共有"));
    assert.ok(panelSrc.includes("一括保存トレイ"));
    assert.ok(!panelSrc.includes("autoPlay"));

    const timelineApi = fs.readFileSync(
      path.join(process.cwd(), "src/app/api/accounts/[accountId]/timeline/route.ts"),
      "utf8"
    );
    assert.ok(timelineApi.includes("extractStoredPostMetrics"));
    assert.ok(!timelineApi.includes("api.x.com"));

    const timelineUi = fs.readFileSync(
      path.join(process.cwd(), "src/app/dashboard/accounts/[id]/timeline/TimelineClientPage.tsx"),
      "utf8"
    );
    assert.ok(timelineUi.includes("インプレッション:"));
    assert.ok(timelineUi.includes("いいね:"));
    assert.ok(timelineUi.includes("リポスト:"));
    assert.ok(timelineUi.includes("返信:"));
    assert.ok(timelineUi.includes("未取得"));
  });

  console.log(`\nPhase 8-44 isolated tests finished: ${passed} passed.`);
}

runTests();
