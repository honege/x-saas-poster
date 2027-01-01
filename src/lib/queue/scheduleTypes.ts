export const VALID_SCHEDULE_POST_TYPES = [
  "NORMAL_POST",
  "BUZZ_POST",
  "QUOTE_POST_NEWEST",
  "QUOTE_POST_OLDEST",
  "QUOTE_POST_HISTORICAL_OLDEST",
] as const;

export type ScheduleSlotPostType = (typeof VALID_SCHEDULE_POST_TYPES)[number];

export const VALID_STOCK_TYPES = ["TEXT_A", "TEXT_B", "MEDIA"] as const;
export type StockTypeValue = (typeof VALID_STOCK_TYPES)[number];

export interface ScheduleSlot {
  id: string;
  time: string; // "HH:MM" in JST, e.g. "08:00", "12:00"
  postType: ScheduleSlotPostType;
  isEnabled: boolean;
  stockType?: StockTypeValue | "ALL"; // Optional line selector: TEXT_A | TEXT_B | MEDIA | ALL
  order?: "SEQUENTIAL" | "RANDOM"; // Optional per-slot order override
  dayOfWeek?: number; // Optional JST weekday 0(Sun)..6(Sat) for weekly B-line slots
  commentTemplate?: string;
  fluctuationMinutes?: number; // Optional fluctuation jitter in minutes (+/-)
}

export const DEFAULT_SCHEDULE_SLOTS: ScheduleSlot[] = [
  { id: "slot-1", time: "08:00", postType: "NORMAL_POST", isEnabled: true },
  { id: "slot-2", time: "12:00", postType: "QUOTE_POST_NEWEST", isEnabled: true, commentTemplate: "💭" },
  { id: "slot-3", time: "18:00", postType: "BUZZ_POST", isEnabled: true },
  { id: "slot-4", time: "22:00", postType: "QUOTE_POST_OLDEST", isEnabled: true, commentTemplate: "📌" },
];

export function isScheduleSlotPostType(val: unknown): val is ScheduleSlotPostType {
  return typeof val === "string" && (VALID_SCHEDULE_POST_TYPES as readonly string[]).includes(val);
}

/**
 * Maps legacy or partial slot object into a standard ScheduleSlotPostType.
 */
export function normalizePostType(raw: any): ScheduleSlotPostType {
  if (isScheduleSlotPostType(raw?.postType)) {
    return raw.postType;
  }
  if (isScheduleSlotPostType(raw?.type)) {
    return raw.type;
  }

  const rawType = String(raw?.postType || raw?.type || raw?.category || "").toUpperCase();
  const rawOrder = String(raw?.order || raw?.quoteOrder || "").toUpperCase();

  if (rawType.includes("QUOTE")) {
    if (rawOrder.includes("HISTORICAL") || rawType.includes("HISTORICAL")) {
      return "QUOTE_POST_HISTORICAL_OLDEST";
    }
    if (rawOrder.includes("OLDEST") || rawType.includes("OLDEST")) {
      return "QUOTE_POST_OLDEST";
    }
    return "QUOTE_POST_NEWEST";
  }

  if (rawType.includes("BUZZ")) {
    return "BUZZ_POST";
  }

  return "NORMAL_POST";
}

/**
 * Normalizes HH:MM string, padding single-digit hours/minutes and validating 24h range.
 */
export function normalizeTimeString(rawTime: any, fallback = "09:00"): string {
  if (typeof rawTime !== "string") {
    return fallback;
  }
  const trimmed = rawTime.trim();
  const match = trimmed.match(/^(\d{1,2}):(\d{1,2})$/);
  if (!match) {
    return fallback;
  }
  const hour = parseInt(match[1], 10);
  const min = parseInt(match[2], 10);
  if (hour < 0 || hour > 23 || min < 0 || min > 59) {
    return fallback;
  }
  return `${String(hour).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

/**
 * Safely converts an arbitrary object or legacy slot into a guaranteed ScheduleSlot.
 */
export function normalizeScheduleSlot(raw: any, index: number = 0): ScheduleSlot {
  if (!raw || typeof raw !== "object") {
    return {
      id: `slot-${index + 1}`,
      time: "09:00",
      postType: "NORMAL_POST",
      isEnabled: true,
    };
  }

  const id =
    typeof raw.id === "string" && raw.id.trim().length > 0
      ? raw.id.trim()
      : `slot-${index + 1}`;

  const time = normalizeTimeString(raw.time, "09:00");
  const postType = normalizePostType(raw);

  const isEnabled =
    typeof raw.isEnabled === "boolean"
      ? raw.isEnabled
      : typeof raw.enabled === "boolean"
      ? raw.enabled
      : true;

  const commentTemplate =
    typeof raw.commentTemplate === "string"
      ? raw.commentTemplate
      : typeof raw.comment === "string"
      ? raw.comment
      : postType.startsWith("QUOTE_POST")
      ? raw.order === "HISTORICAL_OLDEST" || postType === "QUOTE_POST_HISTORICAL_OLDEST"
        ? "📌"
        : "💭"
      : undefined;

  const fluctuationMinutes =
    typeof raw.fluctuationMinutes === "number" && !isNaN(raw.fluctuationMinutes)
      ? Math.max(0, Math.round(raw.fluctuationMinutes))
      : typeof raw.fluctuation === "number" && !isNaN(raw.fluctuation)
      ? Math.max(0, Math.round(raw.fluctuation))
      : undefined;

  const rawStockType = typeof raw.stockType === "string" ? raw.stockType.trim().toUpperCase() : "";
  const stockType: ScheduleSlot["stockType"] =
    rawStockType === "TEXT_A" || rawStockType === "TEXT_B" || rawStockType === "MEDIA" || rawStockType === "ALL"
      ? rawStockType
      : undefined;

  const rawOrder = typeof raw.order === "string" ? raw.order.trim().toUpperCase() : "";
  const order: ScheduleSlot["order"] =
    rawOrder === "SEQUENTIAL" || rawOrder === "RANDOM" ? rawOrder : undefined;

  const rawDow = raw.dayOfWeek;
  const dayOfWeek: number | undefined =
    typeof rawDow === "number" && Number.isInteger(rawDow) && rawDow >= 0 && rawDow <= 6
      ? rawDow
      : undefined;

  const slot: ScheduleSlot = {
    id,
    time,
    postType,
    isEnabled,
  };

  if (stockType !== undefined) {
    slot.stockType = stockType;
  }
  if (order !== undefined) {
    slot.order = order;
  }
  if (dayOfWeek !== undefined) {
    slot.dayOfWeek = dayOfWeek;
  }

  if (commentTemplate !== undefined) {
    slot.commentTemplate = commentTemplate;
  }
  if (fluctuationMinutes !== undefined) {
    slot.fluctuationMinutes = fluctuationMinutes;
  }

  return slot;
}

/**
 * Normalizes an array of slots, ensuring uniqueness of IDs and falling back to default slots if empty/invalid.
 */
export function normalizeScheduleSlots(
  rawSlots: any,
  fallbackToDefaultIfEmpty: boolean = true
): ScheduleSlot[] {
  if (!Array.isArray(rawSlots)) {
    return fallbackToDefaultIfEmpty
      ? DEFAULT_SCHEDULE_SLOTS.map((s) => ({ ...s }))
      : [];
  }

  if (rawSlots.length === 0) {
    return fallbackToDefaultIfEmpty
      ? DEFAULT_SCHEDULE_SLOTS.map((s) => ({ ...s }))
      : [];
  }

  const seenIds = new Set<string>();
  return rawSlots.map((item, idx) => {
    const slot = normalizeScheduleSlot(item, idx);
    let finalId = slot.id;
    if (seenIds.has(finalId)) {
      finalId = `${slot.id}_${idx + 1}`;
    }
    seenIds.add(finalId);
    return { ...slot, id: finalId };
  });
}
