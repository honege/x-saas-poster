import assert from "node:assert/strict";
import { test, describe } from "node:test";
import { enqueueNormalPost } from "../src/lib/queue/enqueuerService";
import { generateSlotIdempotencyKey } from "../src/lib/queue/idempotency";
import { parseStockCsvString } from "../src/lib/stockImportService";

describe("Phase UI-09-2: 3-Line (TEXT_A / TEXT_B / MEDIA) Isolated Verification", () => {
  const createMockDb = (stocks: any[]) => {
    const createdJobs: any[] = [];
    const mockPrisma: any = {
      xAccount: { findUnique: async ({ where }: any) => ({ id: where.id }) },
      normalPostStock: {
        findMany: async ({ where }: any) =>
          stocks.filter(
            (s) =>
              s.xAccountId === where.xAccountId &&
              s.isPosted === where.isPosted &&
              (!where.stockType || s.stockType === where.stockType)
          ),
      },
      postJob: {
        findMany: async () => createdJobs,
        findUnique: async ({ where }: any) =>
          where.idempotencyKey
            ? createdJobs.find((j) => j.idempotencyKey === where.idempotencyKey) || null
            : createdJobs.find((j) => j.id === where.id) || null,
        create: async ({ data }: any) => {
          const j = { id: `job-${createdJobs.length + 1}`, ...data };
          createdJobs.push(j);
          return j;
        },
      },
    };
    return { createdJobs, mockPrisma };
  };

  test("TEXT_A / TEXT_B / MEDIA select strictly from their own line", async () => {
    const stocks = [
      {
        id: "s-a1",
        xAccountId: "acc1",
        isPosted: false,
        stockType: "TEXT_A",
        content: "A post",
        mediaUrls: null,
        replyContent: "A affiliate reply",
        replyMediaUrls: null,
      },
      {
        id: "s-b1",
        xAccountId: "acc1",
        isPosted: false,
        stockType: "TEXT_B",
        content: "B post",
        mediaUrls: null,
        replyContent: null,
        replyMediaUrls: null,
      },
      {
        id: "s-m1",
        xAccountId: "acc1",
        isPosted: false,
        stockType: "MEDIA",
        content: "M post",
        mediaUrls: "https://media.toolking.jp/m.jpg",
        replyContent: "M reply",
        replyMediaUrls: null,
      },
    ];
    const { mockPrisma, createdJobs } = createMockDb(stocks);

    const rA = await enqueueNormalPost(
      {
        xAccountId: "acc1",
        scheduledAt: new Date("2027-01-01T03:00:00Z"),
        stockType: "TEXT_A",
        order: "SEQUENTIAL",
        customIdempotencyKey: generateSlotIdempotencyKey({ xAccountId: "acc1", jstDateYmd: "2027-01-01", slotId: "slot_a" }),
      },
      mockPrisma
    );
    assert.equal(rA.success, true);
    assert.equal(rA.sourceStockId, "s-a1");
    assert.equal((rA.job as any).payload.replyContent, "A affiliate reply");

    const rB = await enqueueNormalPost(
      {
        xAccountId: "acc1",
        scheduledAt: new Date("2027-01-01T03:00:00Z"),
        stockType: "TEXT_B",
        order: "SEQUENTIAL",
        customIdempotencyKey: generateSlotIdempotencyKey({ xAccountId: "acc1", jstDateYmd: "2027-01-01", slotId: "slot_b" }),
      },
      mockPrisma
    );
    assert.equal(rB.success, true);
    assert.equal(rB.sourceStockId, "s-b1");

    const rM = await enqueueNormalPost(
      {
        xAccountId: "acc1",
        scheduledAt: new Date("2027-01-01T03:00:00Z"),
        stockType: "MEDIA",
        order: "SEQUENTIAL",
        customIdempotencyKey: generateSlotIdempotencyKey({ xAccountId: "acc1", jstDateYmd: "2027-01-01", slotId: "slot_m" }),
      },
      mockPrisma
    );
    assert.equal(rM.success, true);
    assert.equal(rM.sourceStockId, "s-m1");
    assert.deepEqual((rM.job as any).payload.mediaUrls, ["https://media.toolking.jp/m.jpg"]);
    assert.equal((rM.job as any).payload.replyContent, "M reply");

    // All 3 scheduled at the exact same HH:MM have distinct idempotency keys
    assert.equal(new Set(createdJobs.map((j) => j.idempotencyKey)).size, 3);
  });

  test("Empty TEXT_B line NEVER falls back to TEXT_A or MEDIA", async () => {
    const stocks = [
      { id: "s-a1", xAccountId: "acc1", isPosted: false, stockType: "TEXT_A", content: "A", mediaUrls: null, replyContent: null, replyMediaUrls: null },
      { id: "s-m1", xAccountId: "acc1", isPosted: false, stockType: "MEDIA", content: "M", mediaUrls: "https://media.toolking.jp/m.jpg", replyContent: null, replyMediaUrls: null },
    ];
    const { mockPrisma } = createMockDb(stocks);

    const res = await enqueueNormalPost(
      {
        xAccountId: "acc1",
        scheduledAt: new Date("2027-01-01T03:00:00Z"),
        stockType: "TEXT_B",
        order: "SEQUENTIAL",
        customIdempotencyKey: generateSlotIdempotencyKey({ xAccountId: "acc1", jstDateYmd: "2027-01-01", slotId: "slot_b" }),
      },
      mockPrisma
    );
    assert.equal(res.success, false);
    assert.equal(res.skippedReason, "NO_UNPOSTED_STOCK_AVAILABLE");
  });

  test("Duplicate reservation guard skips already reserved stock in same line", async () => {
    const stocks = [
      { id: "s-a1", xAccountId: "acc1", isPosted: false, stockType: "TEXT_A", content: "A1", mediaUrls: null, replyContent: null, replyMediaUrls: null },
    ];
    const { mockPrisma, createdJobs } = createMockDb(stocks);

    const r1 = await enqueueNormalPost(
      {
        xAccountId: "acc1",
        scheduledAt: new Date("2027-01-01T03:00:00Z"),
        stockType: "TEXT_A",
        order: "SEQUENTIAL",
        customIdempotencyKey: generateSlotIdempotencyKey({ xAccountId: "acc1", jstDateYmd: "2027-01-01", slotId: "slot_1" }),
      },
      mockPrisma
    );
    assert.equal(r1.success, true);

    const r2 = await enqueueNormalPost(
      {
        xAccountId: "acc1",
        scheduledAt: new Date("2027-01-01T04:00:00Z"),
        stockType: "TEXT_A",
        order: "SEQUENTIAL",
        customIdempotencyKey: generateSlotIdempotencyKey({ xAccountId: "acc1", jstDateYmd: "2027-01-01", slotId: "slot_2" }),
      },
      mockPrisma
    );
    assert.equal(r2.success, false);
    assert.equal(r2.skippedReason, "ALL_STOCKS_ALREADY_RESERVED");
    assert.equal(createdJobs.length, 1);
  });

  test("Legacy CSV format parses cleanly preserving parent + reply + media", () => {
    const csv = [
      "本文,画像URL,リプ本文",
      "親投稿テスト,https://media.toolking.jp/img1.jpg,アフィリエイトリプURL",
      "テキストのみ投稿,,",
    ].join("\n");
    const parsed = parseStockCsvString(csv);
    assert.equal(parsed.rows.length, 2);
    assert.equal(parsed.rows[0].content, "親投稿テスト");
    assert.equal(parsed.rows[0].mediaUrls, "https://media.toolking.jp/img1.jpg");
    assert.equal(parsed.rows[0].replyContent, "アフィリエイトリプURL");
    assert.equal(parsed.rows[1].content, "テキストのみ投稿");
  });
});
