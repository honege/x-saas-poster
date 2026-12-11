import test from "node:test";
import assert from "node:assert/strict";
import { JobStatus, JobType } from "@prisma/client";
import {
  buildXDriverStorageKey,
  createDirectUploadTarget,
  deleteStorageObjectIfUnreferenced,
  detectMediaFromMagicBytes,
  MEDIA_LIMITS,
  parseCanonicalMediaUrl,
  validateOwnedMediaUrls,
  validateStorageUrlForWorkerFetch,
  validateUploadRequestMetadata,
  verifyUploadedMediaObject,
} from "../src/lib/mediaStorage";
import {
  buildOAuth1Header,
  isValidNumericXId,
} from "../src/lib/xMediaUploadV2";
import { enqueueNormalPost } from "../src/lib/queue/enqueuerService";
import { runJobWorkerCycle } from "../src/lib/queue/workerService";
import {
  importNormalPostStocks,
  parseStockCsvString,
} from "../src/lib/stockImportService";

// ============================================================
// Test Fixtures (100% Isolated In-Memory — Zero Prod DB / Zero Real X Calls)
// ============================================================

const TEST_ENV: Record<string, string> = {
  R2_ACCESS_KEY_ID: "test-r2-key",
  R2_SECRET_ACCESS_KEY: "test-r2-secret",
  R2_BUCKET_NAME: "test-bucket",
  R2_ENDPOINT: "https://test.r2.cloudflarestorage.com",
  R2_PUBLIC_URL: "https://media.toolking.jp",
  NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
};

const VALID_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01,
]);
const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48,
]);
const VALID_WEBP = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50,
]);
const VALID_GIF = Buffer.from("GIF89a\x01\x00\x01\x00\x80\x00\x00\xff\xff\xff", "binary");
const VALID_MP4 = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
]);
const FAKE_HTML_DISGUISED = Buffer.from("<html><body><script>alert(1)</script></body></html>");

function makeUrl(userId: string, accountId: string, uuid: string, ext: string) {
  return `https://media.toolking.jp/x-driver/${userId}/${accountId}/${uuid}.${ext}`;
}

interface MockDbState {
  accounts: any[];
  stocks: any[];
  jobs: any[];
  postLogs: any[];
  throwOnCommitTx?: boolean;
}

function createMockPrisma(state: MockDbState) {
  let idSeq = 1;
  let txCount = 0;
  const makeApi = (s: MockDbState) => {
    const api: any = {
      xAccount: {
        findUnique: async ({ where }: any) => {
          const acc = s.accounts.find((a) => a.id === where.id) || null;
          return acc ? { ...acc } : null;
        },
        findFirst: async ({ where }: any) => {
          return (
            s.accounts.find((a) => {
              if (where?.replyMediaUrl?.contains) {
                return Boolean(a.replyMediaUrl && a.replyMediaUrl.includes(where.replyMediaUrl.contains));
              }
              return a.id === where?.id;
            }) || null
          );
        },
        update: async ({ where, data }: any) => {
          const acc = s.accounts.find((a) => a.id === where.id);
          if (!acc) throw new Error("Account not found");
          if (data.dailyPostCount?.increment) {
            acc.dailyPostCount = (acc.dailyPostCount || 0) + data.dailyPostCount.increment;
          } else if (typeof data.dailyPostCount === "number") {
            acc.dailyPostCount = data.dailyPostCount;
          }
          if (data.lastPostDate !== undefined) acc.lastPostDate = data.lastPostDate;
          return { ...acc };
        },
      },
      normalPostStock: {
        findMany: async ({ where, orderBy }: any) => {
          let rows = s.stocks.filter((st) => {
            if (where?.xAccountId && st.xAccountId !== where.xAccountId) return false;
            if (typeof where?.isPosted === "boolean" && st.isPosted !== where.isPosted) return false;
            return true;
          });
          if (orderBy) {
            rows = [...rows].sort(
              (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() || a.id.localeCompare(b.id)
            );
          }
          return rows.map((r) => ({ ...r }));
        },
        findUnique: async ({ where }: any) => {
          const st = s.stocks.find((x) => x.id === where.id) || null;
          return st ? { ...st } : null;
        },
        findFirst: async ({ where }: any) => {
          return (
            s.stocks.find((st) => {
              if (where?.NOT?.id && st.id === where.NOT.id) return false;
              if (where?.OR) {
                return where.OR.some((cond: any) => {
                  if (cond.mediaUrls?.contains) {
                    return Boolean(st.mediaUrls && st.mediaUrls.includes(cond.mediaUrls.contains));
                  }
                  if (cond.replyMediaUrls?.contains) {
                    return Boolean(st.replyMediaUrls && st.replyMediaUrls.includes(cond.replyMediaUrls.contains));
                  }
                  return false;
                });
              }
              return true;
            }) || null
          );
        },
        create: async ({ data }: any) => {
          const row = {
            id: `stk_${idSeq++}`,
            createdAt: new Date(Date.now() + idSeq * 1000),
            ...data,
          };
          s.stocks.push(row);
          return { ...row };
        },
        update: async ({ where, data }: any) => {
          const st = s.stocks.find((x) => x.id === where.id);
          if (!st) throw new Error("Stock not found");
          Object.assign(st, data);
          return { ...st };
        },
      },
      postJob: {
        findMany: async ({ where }: any) => {
          const nowRef = new Date();
          return s.jobs
            .filter((j) => {
              if (where?.xAccountId && j.xAccountId !== where.xAccountId) return false;
              if (where?.status) {
                if (typeof where.status === "string" && j.status !== where.status) return false;
                if (where.status.in && !where.status.in.includes(j.status)) return false;
              }
              if (where?.scheduledAt?.lte && j.scheduledAt > where.scheduledAt.lte) return false;
              if (where?.OR) {
                const ok = where.OR.some((cond: any) => {
                  if (cond.nextRetryAt === null) return j.nextRetryAt == null;
                  if (cond.nextRetryAt?.lte) return j.nextRetryAt != null && j.nextRetryAt <= cond.nextRetryAt.lte;
                  return false;
                });
                if (!ok) return false;
              }
              return true;
            })
            .map((j) => ({ ...j }));
        },
        findUnique: async ({ where }: any) => {
          const j = s.jobs.find((x) => x.id === where.id) || null;
          return j ? { ...j } : null;
        },
        create: async ({ data }: any) => {
          if (s.jobs.some((j) => j.idempotencyKey === data.idempotencyKey)) {
            const err: any = new Error("Unique constraint failed");
            err.code = "P2002";
            throw err;
          }
          const job = {
            id: `job_${idSeq++}`,
            status: JobStatus.PENDING,
            attemptCount: 0,
            maxAttempts: 3,
            nextRetryAt: null,
            lockedAt: null,
            workerId: null,
            errorCode: null,
            errorMessage: null,
            publishedTweetId: null,
            completedAt: null,
            createdAt: new Date(),
            ...data,
          };
          s.jobs.push(job);
          return { ...job };
        },
        updateMany: async ({ where, data }: any) => {
          let count = 0;
          for (const j of s.jobs) {
            if (where.id && j.id !== where.id) continue;
            if (where.status && j.status !== where.status) continue;
            if (where.lockedAt === null && j.lockedAt !== null) continue;
            if (where.lockedAt?.lt && (!j.lockedAt || j.lockedAt >= where.lockedAt.lt)) continue;
            if (data.attemptCount?.increment) {
              j.attemptCount = (j.attemptCount || 0) + data.attemptCount.increment;
            }
            const rest = { ...data };
            delete rest.attemptCount;
            Object.assign(j, rest);
            count++;
          }
          return { count };
        },
        update: async ({ where, data }: any) => {
          const j = s.jobs.find((x) => x.id === where.id);
          if (!j) throw new Error("Job not found");
          Object.assign(j, data);
          return { ...j };
        },
      },
      postLog: {
        create: async ({ data }: any) => {
          const log = { id: `log_${idSeq++}`, createdAt: new Date(), ...data };
          s.postLogs.push(log);
          return { ...log };
        },
      },
      $transaction: async (fn: any) => {
        txCount++;
        if (s.throwOnCommitTx && txCount >= 2) {
          throw new Error("Simulated DB transaction commit error");
        }
        return fn(api);
      },
    };
    return api;
  };
  return makeApi(state);
}

function makeOfficialAccount(overrides: Partial<any> = {}) {
  return {
    id: "acc_1",
    userId: "usr_1",
    handle: "test_official",
    isActive: true,
    normalPostEnabled: true,
    autoReplyEnabled: false,
    postingApiProvider: "OFFICIAL",
    apiKey: "ak_1",
    apiSecret: "as_1",
    accessToken: "at_1",
    accessSecret: "ats_1",
    dailyPostCount: 0,
    dailyApiLimit: 45,
    lastPostDate: new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Tokyo" }),
    user: { globalTwitterApisApiKey: null, globalTwitterApiIoApiKey: null },
    ...overrides,
  };
}

// ============================================================
// 1. Magic-byte, Size, Format, Count, Mix, Duration & Ownership Guards (Items 6 & 7)
// ============================================================

test("Phase 8-39 [6][7]: Magic-byte detection accepts JPEG/PNG/WebP/MP4 and rejects GIF/HTML/corrupt", () => {
  assert.equal(detectMediaFromMagicBytes(VALID_JPEG).mimeType, "image/jpeg");
  assert.equal(detectMediaFromMagicBytes(VALID_PNG).mimeType, "image/png");
  assert.equal(detectMediaFromMagicBytes(VALID_WEBP).mimeType, "image/webp");
  assert.equal(detectMediaFromMagicBytes(VALID_MP4).mimeType, "video/mp4");

  const gifRes = detectMediaFromMagicBytes(VALID_GIF);
  assert.equal(gifRes.valid, false);
  assert.equal(gifRes.errorCode, "GIF_NOT_SUPPORTED");

  const htmlRes = detectMediaFromMagicBytes(FAKE_HTML_DISGUISED);
  assert.equal(htmlRes.valid, false);
  assert.equal(htmlRes.errorCode, "UNSUPPORTED_MEDIA_FORMAT");
});

test("Phase 8-39 [6]: Metadata limits enforce 5MB/4 images, 100MB/140s/1 video, no mixing, no GIF", () => {
  // Image > 5MB rejected
  assert.equal(
    validateUploadRequestMetadata({ mimeType: "image/jpeg", fileSize: MEDIA_LIMITS.IMAGE_MAX_BYTES + 1 }).errorCode,
    "IMAGE_SIZE_EXCEEDED"
  );
  // 5th image rejected
  const fourImgs = [1, 2, 3, 4].map((n) => makeUrl("usr_1", "acc_1", `u${n}`, "jpg"));
  assert.equal(
    validateUploadRequestMetadata({
      mimeType: "image/png",
      fileSize: 1024,
      existingMediaUrls: fourImgs,
    }).errorCode,
    "IMAGE_COUNT_EXCEEDED"
  );
  // Image + video mix rejected
  assert.equal(
    validateUploadRequestMetadata({
      mimeType: "video/mp4",
      fileSize: 1024,
      durationSeconds: 10,
      existingMediaUrls: [fourImgs[0]],
    }).errorCode,
    "MEDIA_MIX_NOT_ALLOWED"
  );
  // Video > 100MB rejected
  assert.equal(
    validateUploadRequestMetadata({
      mimeType: "video/mp4",
      fileSize: MEDIA_LIMITS.VIDEO_MAX_BYTES + 1,
      durationSeconds: 30,
    }).errorCode,
    "VIDEO_SIZE_EXCEEDED"
  );
  // Video > 140s rejected
  assert.equal(
    validateUploadRequestMetadata({
      mimeType: "video/mp4",
      fileSize: 1024 * 1024,
      durationSeconds: 141,
    }).errorCode,
    "VIDEO_DURATION_EXCEEDED"
  );
  // GIF rejected
  assert.equal(
    validateUploadRequestMetadata({ mimeType: "image/gif", fileSize: 1024 }).errorCode,
    "UNSUPPORTED_MEDIA_FORMAT"
  );
});

test("Phase 8-39 [7]: Path isolation x-driver/{userId}/{xAccountId}/{UUID}.{ext} & strict ownership/SSRF checks", async () => {
  const key = buildXDriverStorageKey({
    userId: "usr_1",
    xAccountId: "acc_1",
    mimeType: "image/webp",
    uuid: "11111111-2222-3333-4444-555555555555",
  });
  assert.equal(key, "x-driver/usr_1/acc_1/11111111-2222-3333-4444-555555555555.webp");

  const ownUrl = makeUrl("usr_1", "acc_1", "uuid1", "jpg");
  const otherAccUrl = makeUrl("usr_1", "acc_2", "uuid2", "jpg");
  const otherUserUrl = makeUrl("usr_2", "acc_1", "uuid3", "jpg");
  const signedUrl = `${ownUrl}?X-Amz-Signature=deadbeef`;
  const externalUrl = "https://evil.example.com/x-driver/usr_1/acc_1/uuid1.jpg";

  assert.equal(validateOwnedMediaUrls(ownUrl, "usr_1", "acc_1", TEST_ENV).valid, true);
  assert.equal(validateOwnedMediaUrls(otherAccUrl, "usr_1", "acc_1", TEST_ENV).errorCode, "MEDIA_OWNERSHIP_MISMATCH");
  assert.equal(validateOwnedMediaUrls(otherUserUrl, "usr_1", "acc_1", TEST_ENV).errorCode, "MEDIA_OWNERSHIP_MISMATCH");
  assert.equal(validateOwnedMediaUrls(signedUrl, "usr_1", "acc_1", TEST_ENV).errorCode, "SIGNED_OR_QUERY_URL_FORBIDDEN");
  assert.equal(validateOwnedMediaUrls(externalUrl, "usr_1", "acc_1", TEST_ENV).errorCode, "UNTRUSTED_MEDIA_ORIGIN");
  assert.equal(validateOwnedMediaUrls("blob:https://x-driver.toolking.jp/123", "usr_1", "acc_1", TEST_ENV).errorCode, "EPHEMERAL_URL_FORBIDDEN");
  assert.equal(validateOwnedMediaUrls("data:image/png;base64,AAAA", "usr_1", "acc_1", TEST_ENV).errorCode, "EPHEMERAL_URL_FORBIDDEN");

  // Worker SSRF check blocks external and cross-account URLs
  assert.equal(validateStorageUrlForWorkerFetch(externalUrl, "acc_1", "usr_1", TEST_ENV).valid, false);
  assert.equal(validateStorageUrlForWorkerFetch(otherAccUrl, "acc_1", "usr_1", TEST_ENV).valid, false);
  assert.equal(validateStorageUrlForWorkerFetch(ownUrl, "acc_1", "usr_1", TEST_ENV).valid, true);

  // Direct presigned target + post-upload verification deletes disguised fake HTML file
  const presigned = await createDirectUploadTarget(
    { userId: "usr_1", xAccountId: "acc_1", mimeType: "image/jpeg", fileSize: 2048 },
    {
      env: TEST_ENV,
      r2Presigner: async (_b, k) => `https://presigned.r2.local/${k}?X-Amz-Signature=sig`,
    }
  );
  assert.equal(presigned.success, true);
  assert.ok(presigned.key?.startsWith("x-driver/usr_1/acc_1/"));
  assert.ok(!presigned.publicUrl?.includes("?"));

  let deletedKey: string | null = null;
  const verifyFail = await verifyUploadedMediaObject(
    {
      userId: "usr_1",
      xAccountId: "acc_1",
      publicUrl: presigned.publicUrl!,
      expectedMimeType: "image/jpeg",
    },
    {
      env: TEST_ENV,
      r2Inspector: async () => ({ sizeBytes: FAKE_HTML_DISGUISED.length, headBytes: FAKE_HTML_DISGUISED }),
      r2Deleter: async (_b, k) => {
        deletedKey = k;
      },
    }
  );
  assert.equal(verifyFail.valid, false);
  assert.equal(deletedKey, presigned.key);
});

// ============================================================
// 2. Reference-Safe Attachment Removal (Item 5)
// ============================================================

test("Phase 8-39 [5]: Removing attachment preserves file if referenced by another stock, deletes only when unreferenced", async () => {
  const sharedUrl = makeUrl("usr_1", "acc_1", "shared1", "png");
  const lonelyUrl = makeUrl("usr_1", "acc_1", "lonely1", "png");
  const prisma = createMockPrisma({
    accounts: [makeOfficialAccount()],
    stocks: [
      { id: "stk_a", xAccountId: "acc_1", content: "A", mediaUrls: sharedUrl, isPosted: false, createdAt: new Date() },
      { id: "stk_b", xAccountId: "acc_1", content: "B", mediaUrls: sharedUrl, isPosted: false, createdAt: new Date() },
      { id: "stk_c", xAccountId: "acc_1", content: "C", mediaUrls: lonelyUrl, isPosted: false, createdAt: new Date() },
    ],
    jobs: [],
    postLogs: [],
  });

  const deletedKeys: string[] = [];
  const r2Deleter = async (_b: string, k: string) => {
    deletedKeys.push(k);
  };

  // Shared URL still referenced by stk_b -> MUST NOT delete
  const resShared = await deleteStorageObjectIfUnreferenced(
    { url: sharedUrl, excludeStockId: "stk_a", prisma },
    { env: TEST_ENV, r2Deleter }
  );
  assert.equal(resShared.deleted, false);
  assert.equal(resShared.reason, "REFERENCED_BY_OTHER_STOCK");
  assert.equal(deletedKeys.length, 0);

  // Lonely URL referenced only by stk_c -> deleted cleanly
  const resLonely = await deleteStorageObjectIfUnreferenced(
    { url: lonelyUrl, excludeStockId: "stk_c", prisma },
    { env: TEST_ENV, r2Deleter }
  );
  assert.equal(resLonely.deleted, true);
  assert.equal(deletedKeys.length, 1);
  assert.ok(deletedKeys[0].startsWith("x-driver/usr_1/acc_1/"));
});

// ============================================================
// 3. Text-Only, 1 Image, 4 Images Posting & Partial Failure (Items 1, 2, 3, 8, 11, 13)
// ============================================================

test("Phase 8-39 [1]: Text-only stock registration & posting works unchanged", async () => {
  const now = new Date();
  const state: MockDbState = {
    accounts: [makeOfficialAccount()],
    stocks: [
      { id: "stk_text", xAccountId: "acc_1", content: "テキストのみ投稿テスト", mediaUrls: null, isPosted: false, createdAt: now },
    ],
    jobs: [],
    postLogs: [],
  };
  const prisma = createMockPrisma(state);
  const enq = await enqueueNormalPost({ xAccountId: "acc_1", scheduledAt: new Date(now.getTime() - 1000), order: "SEQUENTIAL" }, prisma);
  assert.equal(enq.success, true);

  const workerRes = await runJobWorkerCycle(
    {
      now,
      posterAdapter: {
        postTweet: async ({ text, mediaUrls }) => {
          assert.equal(text, "テキストのみ投稿テスト");
          assert.equal(mediaUrls, undefined);
          return { success: true, tweetId: "1990000000000000001" };
        },
      },
    },
    prisma
  );

  assert.equal(workerRes.successCount, 1);
  assert.equal(state.stocks[0].isPosted, true);
  assert.equal(state.postLogs[0].newPostId, "1990000000000000001");
});

test("Phase 8-39 [2][3][13]: 1-image and 4-image posts use X API v2 /2/media/upload (tweet_image) & /2/tweets and consume stock only on numeric Post ID", async () => {
  const now = new Date();
  const imgs4 = [1, 2, 3, 4].map((n) => makeUrl("usr_1", "acc_1", `img${n}`, "jpg"));
  const state: MockDbState = {
    accounts: [makeOfficialAccount()],
    stocks: [
      { id: "stk_1img", xAccountId: "acc_1", content: "画像1枚投稿", mediaUrls: imgs4[0], isPosted: false, createdAt: new Date(now.getTime() - 20000) },
      { id: "stk_4img", xAccountId: "acc_1", content: "画像4枚投稿", mediaUrls: imgs4.join(","), isPosted: false, createdAt: new Date(now.getTime() - 10000) },
    ],
    jobs: [],
    postLogs: [],
  };
  const prisma = createMockPrisma(state);

  const enq1 = await enqueueNormalPost({ xAccountId: "acc_1", scheduledAt: new Date(now.getTime() - 5000), order: "SEQUENTIAL" }, prisma);
  const enq2 = await enqueueNormalPost({ xAccountId: "acc_1", scheduledAt: new Date(now.getTime() - 3000), order: "SEQUENTIAL" }, prisma);
  assert.equal(enq1.success, true);
  assert.equal(enq2.success, true);

  let uploadCalls = 0;
  const tweetPayloads: any[] = [];

  const mockXV2Fetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const auth = (init?.headers as any)?.Authorization || "";
    assert.ok(auth.startsWith("OAuth "), "Must sign with OAuth 1.0a");

    if (url === "https://api.x.com/2/media/upload" && init?.method === "POST") {
      uploadCalls++;
      const form = init.body as FormData;
      assert.equal(form.get("media_category"), "tweet_image");
      return new Response(
        JSON.stringify({ data: { id: String(8000000000 + uploadCalls), expires_after_secs: 86400 } }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }

    if (url === "https://api.x.com/2/tweets" && init?.method === "POST") {
      const parsed = JSON.parse(String(init.body));
      tweetPayloads.push(parsed);
      return new Response(
        JSON.stringify({ data: { id: `199100000000000000${tweetPayloads.length}` } }),
        { status: 201, headers: { "content-type": "application/json" } }
      );
    }

    throw new Error(`Unexpected X API call: ${init?.method} ${url}`);
  };

  const mockMediaFetch: typeof fetch = async () =>
    new Response(VALID_JPEG, { status: 200, headers: { "content-type": "image/jpeg" } });

  const workerRes = await runJobWorkerCycle(
    {
      now,
      useRealV2MediaFlowForTest: true,
      mediaEnv: TEST_ENV,
      mediaFetchImpl: mockMediaFetch,
      xV2FetchImpl: mockXV2Fetch,
      xV2SleepImpl: async () => {},
    },
    prisma
  );

  assert.equal(workerRes.successCount, 2);
  assert.equal(uploadCalls, 5); // 1 + 4 images
  assert.deepEqual(tweetPayloads[0].media.media_ids, ["8000000001"]);
  assert.deepEqual(tweetPayloads[1].media.media_ids, [
    "8000000002",
    "8000000003",
    "8000000004",
    "8000000005",
  ]);
  assert.equal(state.stocks[0].isPosted, true);
  assert.equal(state.stocks[1].isPosted, true);
  assert.ok(isValidNumericXId(state.postLogs[0].newPostId));
  assert.ok(isValidNumericXId(state.postLogs[1].newPostId));
});

test("Phase 8-39 [8][11]: Partial image upload failure aborts tweet completely and preserves stock", async () => {
  const now = new Date();
  const imgs3 = [1, 2, 3].map((n) => makeUrl("usr_1", "acc_1", `p${n}`, "png"));
  const state: MockDbState = {
    accounts: [makeOfficialAccount()],
    stocks: [
      { id: "stk_partial", xAccountId: "acc_1", content: "3枚のうち2枚目失敗", mediaUrls: imgs3.join(","), isPosted: false, createdAt: now },
    ],
    jobs: [],
    postLogs: [],
  };
  const prisma = createMockPrisma(state);
  await enqueueNormalPost({ xAccountId: "acc_1", scheduledAt: new Date(now.getTime() - 1000) }, prisma);

  let uploadAttempt = 0;
  let tweetCalled = false;

  const workerRes = await runJobWorkerCycle(
    {
      now,
      useRealV2MediaFlowForTest: true,
      mediaEnv: TEST_ENV,
      mediaFetchImpl: async () =>
        new Response(VALID_PNG, { status: 200, headers: { "content-type": "image/png" } }),
      xV2FetchImpl: async (input) => {
        const url = String(input);
        if (url === "https://api.x.com/2/media/upload") {
          uploadAttempt++;
          if (uploadAttempt === 1) {
            return new Response(JSON.stringify({ data: { id: "9100000001" } }), { status: 200 });
          }
          // 2nd image fails with 400 (non-retryable)
          return new Response(JSON.stringify({ detail: "Invalid image data" }), { status: 400 });
        }
        if (url === "https://api.x.com/2/tweets") {
          tweetCalled = true;
        }
        return new Response("unexpected", { status: 500 });
      },
      xV2SleepImpl: async () => {},
    },
    prisma
  );

  assert.equal(workerRes.failedCount, 1);
  assert.equal(tweetCalled, false, "MUST NOT call POST /2/tweets when any image upload fails");
  assert.equal(state.stocks[0].isPosted, false, "Stock MUST remain unposted on media failure");
});

// ============================================================
// 4. Video Chunked Upload, Async Resume & Failure Stock Preservation (Items 4, 9, 10)
// ============================================================

test("Phase 8-39 [4][9]: Video chunked upload uses v2 /initialize /append /finalize /STATUS and resumes cleanly across Worker ticks without re-uploading", async () => {
  const now = new Date();
  const videoUrl = makeUrl("usr_1", "acc_1", "vid1", "mp4");
  const state: MockDbState = {
    accounts: [makeOfficialAccount()],
    stocks: [
      { id: "stk_vid", xAccountId: "acc_1", content: "動画自動投稿テスト", mediaUrls: videoUrl, isPosted: false, createdAt: now },
    ],
    jobs: [],
    postLogs: [],
  };
  const prisma = createMockPrisma(state);
  await enqueueNormalPost({ xAccountId: "acc_1", scheduledAt: new Date(now.getTime() - 1000) }, prisma);

  const calls: string[] = [];
  let statusCheckCalls = 0;

  const mockXV2Fetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method || "GET";
    calls.push(`${method} ${url}`);

    if (method === "POST" && url === "https://api.x.com/2/media/upload/initialize") {
      const body = JSON.parse(String(init?.body));
      assert.equal(body.command, undefined, "NEVER send legacy command=INIT on v2 endpoint");
      assert.equal(body.media_category, "tweet_video");
      assert.equal(body.media_type, "video/mp4");
      assert.equal(body.total_bytes, VALID_MP4.length);
      return new Response(
        JSON.stringify({ data: { id: "7770000001", expires_after_secs: 86400 } }),
        { status: 200 }
      );
    }

    if (method === "POST" && url === "https://api.x.com/2/media/upload/7770000001/append") {
      const form = init?.body as FormData;
      assert.equal(form.get("segment_index"), "0");
      return new Response(null, { status: 204 });
    }

    if (method === "POST" && url === "https://api.x.com/2/media/upload/7770000001/finalize") {
      // Return long check_after_secs (20s > MAX_INLINE_STATUS_WAIT_SECS) so Worker yields PENDING_VIDEO_PROCESSING!
      return new Response(
        JSON.stringify({
          data: {
            id: "7770000001",
            expires_after_secs: 86400,
            processing_info: { state: "in_progress", check_after_secs: 20, progress_percent: 35 },
          },
        }),
        { status: 200 }
      );
    }

    if (method === "GET" && url === "https://api.x.com/2/media/upload?command=STATUS&media_id=7770000001") {
      statusCheckCalls++;
      return new Response(
        JSON.stringify({
          data: {
            id: "7770000001",
            processing_info: { state: "succeeded", progress_percent: 100 },
          },
        }),
        { status: 200 }
      );
    }

    if (method === "POST" && url === "https://api.x.com/2/tweets") {
      const body = JSON.parse(String(init?.body));
      assert.deepEqual(body.media.media_ids, ["7770000001"]);
      return new Response(JSON.stringify({ data: { id: "1992000000000000009" } }), { status: 201 });
    }

    throw new Error(`Unexpected call: ${method} ${url}`);
  };

  // Tick 1: Upload chunks + finalize -> yields PENDING_VIDEO_PROCESSING cleanly
  const tick1 = await runJobWorkerCycle(
    {
      now,
      useRealV2MediaFlowForTest: true,
      mediaEnv: TEST_ENV,
      mediaFetchImpl: async () =>
        new Response(VALID_MP4, { status: 200, headers: { "content-type": "video/mp4" } }),
      xV2FetchImpl: mockXV2Fetch,
      xV2SleepImpl: async () => {},
    },
    prisma
  );

  assert.equal(tick1.retriedCount, 1);
  assert.equal(tick1.successCount, 0);
  assert.equal(state.stocks[0].isPosted, false, "Stock stays unposted while transcoding");
  assert.equal(state.jobs[0].status, JobStatus.PENDING);
  assert.equal(state.jobs[0].payload.mediaUploadState.mediaId, "7770000001");
  assert.equal(state.jobs[0].payload.mediaUploadState.stage, "UPLOADED_PENDING_PROCESSING");

  // Tick 2 (30 seconds later): Resumes STATUS check directly WITHOUT re-uploading!
  const later = new Date(now.getTime() + 30_000);
  const tick2 = await runJobWorkerCycle(
    {
      now: later,
      useRealV2MediaFlowForTest: true,
      mediaEnv: TEST_ENV,
      mediaFetchImpl: async () => {
        throw new Error("MUST NOT re-download video on resume tick!");
      },
      xV2FetchImpl: mockXV2Fetch,
      xV2SleepImpl: async () => {},
    },
    prisma
  );

  assert.equal(tick2.successCount, 1);
  assert.equal(statusCheckCalls, 1);
  assert.equal(state.stocks[0].isPosted, true);
  assert.equal(state.jobs[0].status, JobStatus.COMPLETED);
  assert.equal(state.jobs[0].publishedTweetId, "1992000000000000009");
  // Verify initialize was called only ONCE across both ticks
  assert.equal(calls.filter((c) => c.includes("/initialize")).length, 1);
});

test("Phase 8-39 [10]: Video processing failure preserves stock and does not post tweet", async () => {
  const now = new Date();
  const videoUrl = makeUrl("usr_1", "acc_1", "vidfail", "mp4");
  const state: MockDbState = {
    accounts: [makeOfficialAccount()],
    stocks: [
      { id: "stk_vid_fail", xAccountId: "acc_1", content: "動画失敗テスト", mediaUrls: videoUrl, isPosted: false, createdAt: now },
    ],
    jobs: [],
    postLogs: [],
  };
  const prisma = createMockPrisma(state);
  await enqueueNormalPost({ xAccountId: "acc_1", scheduledAt: new Date(now.getTime() - 1000) }, prisma);

  let tweetCalled = false;
  const workerRes = await runJobWorkerCycle(
    {
      now,
      useRealV2MediaFlowForTest: true,
      mediaEnv: TEST_ENV,
      mediaFetchImpl: async () => new Response(VALID_MP4, { status: 200 }),
      xV2FetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith("/initialize")) return new Response(JSON.stringify({ data: { id: "7770000002" } }), { status: 200 });
        if (url.endsWith("/append")) return new Response(null, { status: 204 });
        if (url.endsWith("/finalize")) {
          return new Response(
            JSON.stringify({
              data: {
                id: "7770000002",
                processing_info: { state: "failed", error: { message: "Unsupported codec" } },
              },
            }),
            { status: 200 }
          );
        }
        if (url.endsWith("/tweets")) tweetCalled = true;
        return new Response("", { status: 500 });
      },
      xV2SleepImpl: async () => {},
    },
    prisma
  );

  assert.equal(workerRes.failedCount, 1);
  assert.equal(tweetCalled, false);
  assert.equal(state.stocks[0].isPosted, false);
  assert.equal(state.jobs[0].errorCode, "VIDEO_PROCESSING_FAILED");
});

// ============================================================
// 5. Indeterminate Timeout & DB Failure After Tweet Success -> Zero Double-Send (Item 12)
// ============================================================

test("Phase 8-39 [12]: Indeterminate timeout after POST /2/tweets NEVER auto-resends, and DB error after valid Post ID NEVER resends", async () => {
  const now = new Date();
  const imgUrl = makeUrl("usr_1", "acc_1", "timeout1", "jpg");

  // Case A: Network timeout on POST /2/tweets
  const stateA: MockDbState = {
    accounts: [makeOfficialAccount()],
    stocks: [{ id: "stk_to", xAccountId: "acc_1", content: "タイムアウト検証", mediaUrls: imgUrl, isPosted: false, createdAt: now }],
    jobs: [],
    postLogs: [],
  };
  const prismaA = createMockPrisma(stateA);
  await enqueueNormalPost({ xAccountId: "acc_1", scheduledAt: new Date(now.getTime() - 1000) }, prismaA);

  let tweetPostCount = 0;
  const resA1 = await runJobWorkerCycle(
    {
      now,
      useRealV2MediaFlowForTest: true,
      mediaEnv: TEST_ENV,
      mediaFetchImpl: async () => new Response(VALID_JPEG, { status: 200 }),
      xV2FetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith("/media/upload")) return new Response(JSON.stringify({ data: { id: "9200000001" } }), { status: 200 });
        if (url.endsWith("/tweets")) {
          tweetPostCount++;
          throw new Error("ETIMEDOUT socket hang up");
        }
        return new Response("", { status: 500 });
      },
      xV2SleepImpl: async () => {},
    },
    prismaA
  );

  assert.equal(resA1.retriedCount, 1);
  assert.equal(tweetPostCount, 1);
  assert.equal(stateA.jobs[0].errorCode, "RECONCILIATION_REQUIRED");
  assert.equal(stateA.jobs[0].payload.mediaUploadState.stage, "POST_SUBMITTED_UNKNOWN");
  assert.equal(stateA.stocks[0].isPosted, false);

  // Even if retried later without reconciler finding it, POST /2/tweets MUST NOT be called a second time!
  const resA2 = await runJobWorkerCycle(
    {
      now: new Date(now.getTime() + 5 * 60_000),
      useRealV2MediaFlowForTest: true,
      mediaEnv: TEST_ENV,
      posterAdapter: {
        postTweet: async () => {
          tweetPostCount++;
          return { success: true, tweetId: "999" };
        },
        checkRecentPost: async () => ({ found: false, indeterminate: true }),
      },
      mediaFetchImpl: async () => new Response(VALID_JPEG, { status: 200 }),
      xV2FetchImpl: async () => {
        tweetPostCount++;
        return new Response("", { status: 500 });
      },
    },
    prismaA
  );
  assert.equal(tweetPostCount, 1, "MUST NEVER blind-resend tweet after indeterminate timeout!");
  assert.equal(resA2.successCount, 0);

  // Case B: Tweet succeeded with valid numeric ID, then DB $transaction throws -> NEVER resend tweet!
  const stateB: MockDbState = {
    accounts: [makeOfficialAccount()],
    stocks: [{ id: "stk_dbfail", xAccountId: "acc_1", content: "DB失敗検証", mediaUrls: imgUrl, isPosted: false, createdAt: now }],
    jobs: [],
    postLogs: [],
    throwOnCommitTx: true,
  };
  const prismaB = createMockPrisma(stateB);
  await enqueueNormalPost({ xAccountId: "acc_1", scheduledAt: new Date(now.getTime() - 1000) }, prismaB);

  let tweetPostCountB = 0;
  const resB = await runJobWorkerCycle(
    {
      now,
      useRealV2MediaFlowForTest: true,
      mediaEnv: TEST_ENV,
      mediaFetchImpl: async () => new Response(VALID_JPEG, { status: 200 }),
      xV2FetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith("/media/upload")) return new Response(JSON.stringify({ data: { id: "9300000001" } }), { status: 200 });
        if (url.endsWith("/tweets")) {
          tweetPostCountB++;
          return new Response(JSON.stringify({ data: { id: "1993000000000000001" } }), { status: 201 });
        }
        return new Response("", { status: 500 });
      },
    },
    prismaB
  );

  assert.equal(tweetPostCountB, 1);
  assert.equal(resB.failedCount, 1);
  assert.equal(stateB.jobs[0].errorCode, "POST_SUCCEEDED_DB_UPDATE_FAILED");
  assert.equal(stateB.jobs[0].publishedTweetId, "1993000000000000001");
  assert.equal(stateB.jobs[0].payload.mediaUploadState.stage, "POST_SUCCEEDED_DB_SYNC_PENDING");
});

// ============================================================
// 6. Concurrent Multi-Worker Lock Prevention (Item 14)
// ============================================================

test("Phase 8-39 [14]: Concurrent multi-worker execution locks atomically and prevents duplicate media posts", async () => {
  const now = new Date();
  const imgUrl = makeUrl("usr_1", "acc_1", "lock1", "jpg");
  const state: MockDbState = {
    accounts: [makeOfficialAccount()],
    stocks: [{ id: "stk_lock", xAccountId: "acc_1", content: "同時実行ロックテスト", mediaUrls: imgUrl, isPosted: false, createdAt: now }],
    jobs: [],
    postLogs: [],
  };
  const prisma = createMockPrisma(state);
  await enqueueNormalPost({ xAccountId: "acc_1", scheduledAt: new Date(now.getTime() - 1000) }, prisma);

  let tweetPosts = 0;
  const sharedOpts = {
    now,
    useRealV2MediaFlowForTest: true,
    mediaEnv: TEST_ENV,
    mediaFetchImpl: async () => new Response(VALID_JPEG, { status: 200 }),
    xV2FetchImpl: async (input: any) => {
      const url = String(input);
      if (url.endsWith("/media/upload")) return new Response(JSON.stringify({ data: { id: "9400000001" } }), { status: 200 });
      if (url.endsWith("/tweets")) {
        tweetPosts++;
        return new Response(JSON.stringify({ data: { id: `199400000000000000${tweetPosts}` } }), { status: 201 });
      }
      return new Response("", { status: 500 });
    },
  };

  const [w1, w2] = await Promise.all([
    runJobWorkerCycle({ ...sharedOpts, workerId: "worker_A" }, prisma),
    runJobWorkerCycle({ ...sharedOpts, workerId: "worker_B" }, prisma),
  ]);

  assert.equal(w1.successCount + w2.successCount, 1, "Only ONE worker may post the job");
  assert.equal(tweetPosts, 1, "Zero duplicate tweets");
});

// ============================================================
// 7. External API Account Guard — Zero Fallback & Zero Media Stripping (Item 15)
// ============================================================

test("Phase 8-39 [15]: External API accounts reject media-attached stocks cleanly with no OFFICIAL fallback and no text-only stripping", async () => {
  const now = new Date();
  const imgUrl = makeUrl("usr_1", "acc_ext", "extimg", "jpg");
  const state: MockDbState = {
    accounts: [
      makeOfficialAccount({
        id: "acc_ext",
        handle: "ext_user",
        postingApiProvider: "TWITTERAPI_IO",
        twitterApiIoApiKey: "dummy_ext_key",
      }),
    ],
    stocks: [
      { id: "stk_ext", xAccountId: "acc_ext", content: "外部API画像テスト", mediaUrls: imgUrl, isPosted: false, createdAt: now },
    ],
    jobs: [],
    postLogs: [],
  };
  const prisma = createMockPrisma(state);
  await enqueueNormalPost({ xAccountId: "acc_ext", scheduledAt: new Date(now.getTime() - 1000) }, prisma);

  let officialCalled = false;
  let externalCalled = false;

  const res = await runJobWorkerCycle(
    {
      now,
      useRealV2MediaFlowForTest: true,
      mediaEnv: TEST_ENV,
      xV2FetchImpl: async () => {
        officialCalled = true;
        return new Response("", { status: 500 });
      },
      externalFetchMock: async () => {
        externalCalled = true;
        return { ok: true, status: 200, text: async () => "{}" };
      },
      allowExternalMockDispatchForTest: true,
    },
    prisma
  );

  assert.equal(res.failedCount, 1);
  assert.equal(res.jobs[0].errorCode, "EXTERNAL_API_MEDIA_UNSUPPORTED");
  assert.equal(officialCalled, false, "MUST NOT fall back to X Official API");
  assert.equal(externalCalled, false, "MUST NOT strip media and post text-only");
  assert.equal(state.stocks[0].isPosted, false, "Stock MUST be preserved");
  assert.equal(state.postLogs[0].apiProvider, "TWITTERAPI_IO");
  assert.equal(state.postLogs[0].status, "FAILED");
});

// ============================================================
// 8. Existing CSV Import & Order/Snapshot Preservation (Items 16, 17, 18)
// ============================================================

test("Phase 8-39 [16][17]: Existing CSV import works intact & SEQUENTIAL ordering freezes mediaUrls snapshot cleanly", async () => {
  const csv = [
    "content,mediaUrls,replyContent,replyMediaUrls",
    `"テキストのみの既存CSV行","","",""`,
    `"画像付きCSV行","${makeUrl("usr_1", "acc_1", "csvimg1", "webp")}","ツリー返信",""`,
  ].join("\n");

  const parsed = parseStockCsvString(csv);
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.skippedEmptyOrHeaderCount, 1);

  // Ownership check on CSV mediaUrls
  assert.equal(validateOwnedMediaUrls(parsed.rows[1].mediaUrls, "usr_1", "acc_1", TEST_ENV).valid, true);
  assert.equal(validateOwnedMediaUrls(parsed.rows[1].mediaUrls, "usr_1", "acc_other", TEST_ENV).valid, false);

  const state: MockDbState = {
    accounts: [makeOfficialAccount()],
    stocks: [],
    jobs: [],
    postLogs: [],
  };
  const prisma = createMockPrisma(state);
  const imported = await importNormalPostStocks({ xAccountId: "acc_1", stocks: parsed.rows }, prisma);
  assert.equal(imported.insertedCount, 2);

  // SEQUENTIAL order picks oldest stock first, then 2nd stock with frozen mediaUrls
  const slot1 = new Date(Date.now() + 60_000);
  const slot2 = new Date(Date.now() + 120_000);
  const e1 = await enqueueNormalPost({ xAccountId: "acc_1", scheduledAt: slot1, order: "SEQUENTIAL" }, prisma);
  const e2 = await enqueueNormalPost({ xAccountId: "acc_1", scheduledAt: slot2, order: "SEQUENTIAL" }, prisma);

  assert.equal(e1.success, true);
  assert.equal(e1.snapshotContent, "テキストのみの既存CSV行");
  assert.equal(e2.success, true);
  assert.equal(e2.snapshotContent, "画像付きCSV行");
  assert.deepEqual((e2.job?.payload as any).mediaUrls, [makeUrl("usr_1", "acc_1", "csvimg1", "webp")]);

  // Verify OAuth 1.0a header formatting includes query params cleanly and never leaks raw secrets
  const oauthHeader = buildOAuth1Header({
    method: "GET",
    url: "https://api.x.com/2/media/upload?command=STATUS&media_id=12345",
    credentials: {
      apiKey: "ck_1",
      apiSecret: "SUPER_SECRET_CONSUMER",
      accessToken: "at_1",
      accessSecret: "SUPER_SECRET_TOKEN",
    },
    timestamp: 1700000000,
    nonce: "fixednonce123",
  });
  assert.ok(oauthHeader.startsWith("OAuth "));
  assert.ok(!oauthHeader.includes("SUPER_SECRET_CONSUMER"));
  assert.ok(!oauthHeader.includes("SUPER_SECRET_TOKEN"));
});
