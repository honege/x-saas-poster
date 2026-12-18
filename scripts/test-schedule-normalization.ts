import assert from "assert";
import { PrismaClient } from "@prisma/client";
import {
  normalizeScheduleSlot,
  normalizeScheduleSlots,
  normalizePostType,
  normalizeTimeString,
  VALID_SCHEDULE_POST_TYPES,
  DEFAULT_SCHEDULE_SLOTS,
  ScheduleSlot,
} from "../src/lib/queue/scheduleTypes";
import { coordinateDailySchedule } from "../src/lib/queue/scheduleCoordinator";

const prisma = new PrismaClient();

async function runTests() {
  console.log("=== [TEST 1] scheduleTypes Normalization Logic Tests ===");

  // 1. Time Normalization
  assert.strictEqual(normalizeTimeString("9:00"), "09:00");
  assert.strictEqual(normalizeTimeString("09:00"), "09:00");
  assert.strictEqual(normalizeTimeString("23:59"), "23:59");
  assert.strictEqual(normalizeTimeString("invalid"), "09:00");
  assert.strictEqual(normalizeTimeString(null), "09:00");
  assert.strictEqual(normalizeTimeString("25:00"), "09:00");
  console.log("✓ Time normalization passed");

  // 2. Post Type Normalization
  assert.strictEqual(normalizePostType({ postType: "NORMAL_POST" }), "NORMAL_POST");
  assert.strictEqual(normalizePostType({ type: "NORMAL_POST" }), "NORMAL_POST");
  assert.strictEqual(normalizePostType({ type: "BUZZ_POST" }), "BUZZ_POST");
  assert.strictEqual(normalizePostType({ type: "BUZZ_REPLY" }), "BUZZ_POST");
  assert.strictEqual(normalizePostType({ type: "QUOTE_POST", order: "NEWEST" }), "QUOTE_POST_NEWEST");
  assert.strictEqual(normalizePostType({ type: "QUOTE_POST", order: "OLDEST" }), "QUOTE_POST_OLDEST");
  assert.strictEqual(normalizePostType({ type: "QUOTE_POST", order: "HISTORICAL_OLDEST" }), "QUOTE_POST_HISTORICAL_OLDEST");
  assert.strictEqual(normalizePostType({ type: "QUOTE_POST" }), "QUOTE_POST_NEWEST");
  assert.strictEqual(normalizePostType({}), "NORMAL_POST");
  assert.strictEqual(normalizePostType(null), "NORMAL_POST");
  console.log("✓ Post type normalization passed for all variants");

  // 3. All 5 post types validity
  for (const pt of VALID_SCHEDULE_POST_TYPES) {
    const slot = normalizeScheduleSlot({ time: "10:00", postType: pt });
    assert.strictEqual(slot.postType, pt);
    assert.strictEqual(slot.isEnabled, true);
    assert.strictEqual(slot.time, "10:00");
    assert.ok(typeof slot.id === "string" && slot.id.length > 0);
  }
  console.log("✓ All 5 official schedule post types verified");

  // 4. Old Demo Format Array Normalization
  const oldSeedData = [
    { time: "09:00", type: "NORMAL_POST", enabled: true },
    { time: "12:30", type: "QUOTE_POST", order: "NEWEST", enabled: true },
    { time: "18:00", type: "NORMAL_POST", enabled: true },
    { time: "21:00", type: "QUOTE_POST", order: "HISTORICAL_OLDEST", enabled: false },
  ];

  const normalized = normalizeScheduleSlots(oldSeedData, false);
  assert.strictEqual(normalized.length, 4);

  assert.strictEqual(normalized[0].postType, "NORMAL_POST");
  assert.strictEqual(normalized[0].isEnabled, true);
  assert.strictEqual(normalized[0].id, "slot-1");
  assert.strictEqual(normalized[0].time, "09:00");

  assert.strictEqual(normalized[1].postType, "QUOTE_POST_NEWEST");
  assert.strictEqual(normalized[1].isEnabled, true);
  assert.strictEqual(normalized[1].id, "slot-2");
  assert.strictEqual(normalized[1].time, "12:30");
  assert.strictEqual(normalized[1].commentTemplate, "💭");

  assert.strictEqual(normalized[2].postType, "NORMAL_POST");
  assert.strictEqual(normalized[2].isEnabled, true);
  assert.strictEqual(normalized[2].id, "slot-3");
  assert.strictEqual(normalized[2].time, "18:00");

  assert.strictEqual(normalized[3].postType, "QUOTE_POST_HISTORICAL_OLDEST");
  assert.strictEqual(normalized[3].isEnabled, false);
  assert.strictEqual(normalized[3].id, "slot-4");
  assert.strictEqual(normalized[3].time, "21:00");
  assert.strictEqual(normalized[3].commentTemplate, "📌");

  // Ensure startsWith("QUOTE_POST") does NOT crash
  for (const s of normalized) {
    assert.ok(typeof s.postType === "string");
    const isQuote = s.postType.startsWith("QUOTE_POST");
    if (s.id === "slot-2" || s.id === "slot-4") {
      assert.strictEqual(isQuote, true);
    } else {
      assert.strictEqual(isQuote, false);
    }
  }
  console.log("✓ Old seed data converted without crashes; startsWith('QUOTE_POST') verified safe");

  // 5. Corrupted & Edge-Case Array Handling
  const corruptedData = [
    null,
    undefined,
    {},
    { id: "duplicate", time: "bad-time", postType: "UNKNOWN" },
    { id: "duplicate", time: "14:15", isEnabled: false },
  ];
  const handled = normalizeScheduleSlots(corruptedData, false);
  assert.strictEqual(handled.length, 5);
  assert.strictEqual(handled[0].id, "slot-1");
  assert.strictEqual(handled[0].time, "09:00");
  assert.strictEqual(handled[0].postType, "NORMAL_POST");
  assert.strictEqual(handled[3].id, "duplicate");
  assert.strictEqual(handled[3].time, "09:00");
  assert.strictEqual(handled[3].postType, "NORMAL_POST");
  assert.strictEqual(handled[4].id, "duplicate_5"); // Deduplicated ID!
  assert.strictEqual(handled[4].time, "14:15");
  assert.strictEqual(handled[4].isEnabled, false);
  console.log("✓ Corrupted data handled gracefully and IDs deduplicated");

  // 6. Empty / Invalid Array fallback
  assert.strictEqual(normalizeScheduleSlots(null, true).length, DEFAULT_SCHEDULE_SLOTS.length);
  assert.strictEqual(normalizeScheduleSlots([], true).length, DEFAULT_SCHEDULE_SLOTS.length);
  assert.strictEqual(normalizeScheduleSlots([], false).length, 0);
  console.log("✓ Empty / null fallback behavior verified");

  console.log("\n=== [TEST 2] Local Database acc-master-demo Compatibility ===");
  const account = await prisma.xAccount.findUnique({
    where: { id: "acc-master-demo" },
  });
  assert.ok(account, "acc-master-demo must exist in DB");
  console.log("Found account:", account.handle);
  console.log("Raw DB scheduleSlots:", account.scheduleSlots);

  // Parse raw DB scheduleSlots (which currently contains the old format)
  const dbParsedRaw = JSON.parse(account.scheduleSlots || "[]");
  const dbNormalized = normalizeScheduleSlots(dbParsedRaw, true);

  console.log("Normalized DB slots count:", dbNormalized.length);
  for (const s of dbNormalized) {
    console.log(` - [${s.id}] ${s.time} | ${s.postType} | isEnabled: ${s.isEnabled}`);
    assert.ok(s.postType.startsWith("QUOTE_POST") || s.postType === "NORMAL_POST" || s.postType === "BUZZ_POST");
  }

  // Verify non-destructive transition: Update DB with normalized data
  console.log("\n=== [TEST 3] Updating DB to Clean Normalized Format ===");
  await prisma.xAccount.update({
    where: { id: "acc-master-demo" },
    data: {
      scheduleSlots: JSON.stringify(dbNormalized),
    },
  });

  const updatedAccount = await prisma.xAccount.findUnique({
    where: { id: "acc-master-demo" },
  });
  assert.ok(updatedAccount?.scheduleSlots, "scheduleSlots must not be null");
  const readBackSlots: ScheduleSlot[] = JSON.parse(updatedAccount.scheduleSlots);

  assert.strictEqual(readBackSlots.length, 4);
  assert.strictEqual(readBackSlots[0].postType, "NORMAL_POST");
  assert.strictEqual(readBackSlots[1].postType, "QUOTE_POST_NEWEST");
  assert.strictEqual(readBackSlots[2].postType, "NORMAL_POST");
  assert.strictEqual(readBackSlots[3].postType, "QUOTE_POST_HISTORICAL_OLDEST");
  console.log("✓ DB successfully updated and verified with canonical modern format without losing any slot data!");

  // Verify Job Coordinator execution with normalized slots
  console.log("\n=== [TEST 4] Testing coordinateDailySchedule with Normalized Slots ===");
  const coordResult = await coordinateDailySchedule(
    {
      xAccountId: "acc-master-demo",
      jstDateStringYmd: "2099-01-01", // Far future date so we test logic without interfering with actual queues
      slots: readBackSlots,
    },
    prisma
  );
  console.log(`Coordination result: total=${coordResult.totalSlots}, scheduled=${coordResult.scheduledCount}, skipped=${coordResult.skippedCount}`);
  assert.strictEqual(coordResult.totalSlots, 4);
  console.log("✓ coordinateDailySchedule completed cleanly without runtime type error");

  console.log("\nALL TESTS PASSED SUCCESSFULLY! 🎉");
}

runTests()
  .catch((err) => {
    console.error("Test failed with error:", err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
