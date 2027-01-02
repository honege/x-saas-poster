/**
 * Global Safety Dispatch Switches for X-Driver.
 *
 * Requirements:
 * 1. Fail Closed: Default is strictly FALSE. Unless the environment variable is explicitly
 *    configured to "true" (case-insensitive string trimmed), external API dispatch is blocked.
 * 2. Unset, undefined, empty, "false", "0", "null" are all treated as FALSE.
 * 3. Applies to all external outbound calls:
 *    - X (Twitter) Tweet/Reply creation & media uploads
 *    - X (Twitter) Read calls (v2.me, userTimeline, etc.)
 *    - LINE Messaging API push notifications
 */

export function isXDispatchEnabled(): boolean {
  const val = process.env.X_API_DISPATCH_ENABLED;
  if (!val) return false;
  return val.trim().toLowerCase() === "true";
}

export function isLineDispatchEnabled(): boolean {
  const val = process.env.LINE_DISPATCH_ENABLED;
  if (!val) return false;
  return val.trim().toLowerCase() === "true";
}

/**
 * Buzz Monitor / LINE Notification / Auto Chase-Reply Guard (Phase SETTINGS-06).
 * Fail-closed: strictly FALSE unless BUZZ_MONITOR_ENABLED === "true".
 * Independent of CSV-attached self-replies (Part 1 of autoReplyService.ts).
 */
export function isBuzzMonitorEnabled(): boolean {
  const val = process.env.BUZZ_MONITOR_ENABLED;
  if (!val) return false;
  return val.trim().toLowerCase() === "true";
}

/**
 * Scoped Single Test Post Dispatch Switch (Write).
 *
 * Requirements:
 * 1. Independent of general batch/cron dispatch (X_API_DISPATCH_ENABLED can remain false).
 * 2. Fail Closed: Default is strictly FALSE. Unless X_TEST_POST_ENABLED === "true",
 *    single test post dispatch is blocked.
 * 3. Cannot be unlocked by client-side flags alone.
 */
export function isTestPostDispatchEnabled(): boolean {
  const val = process.env.X_TEST_POST_ENABLED;
  if (!val) return false;
  return val.trim().toLowerCase() === "true";
}

/**
 * Scoped Single Test Read Dispatch Switch (Paid Read).
 *
 * Requirements:
 * 1. Independent of general batch/cron dispatch and Write test dispatch.
 * 2. Fail Closed: Default is strictly FALSE. Unless X_TEST_READ_ENABLED === "true",
 *    fetching candidate tweets or searching users via Paid Read API is blocked.
 * 3. Cannot be unlocked by client-side flags alone.
 */
export function isTestReadDispatchEnabled(): boolean {
  const val = process.env.X_TEST_READ_ENABLED;
  if (!val) return false;
  return val.trim().toLowerCase() === "true";
}

/**
 * Scoped Single CSV Stock Automated Post Dispatch Switch.
 *
 * Requirements:
 * 1. Independent of general batch/cron dispatch (X_API_DISPATCH_ENABLED remains false).
 * 2. Independent of manual 1-off test post (X_TEST_POST_ENABLED remains false).
 * 3. Fail Closed: Default is strictly FALSE. Unless X_SCOPED_STOCK_DISPATCH_ENABLED === "true",
 *    automated stock queue dispatch is blocked.
 * 4. Cannot be unlocked by client-side flags alone.
 */
export function isScopedStockDispatchEnabled(): boolean {
  const val = process.env.X_SCOPED_STOCK_DISPATCH_ENABLED;
  if (!val) return false;
  return val.trim().toLowerCase() === "true";
}

/**
 * Scoped Single Quote Automated Post Dispatch Switch.
 *
 * Requirements:
 * 1. Independent of general batch/cron dispatch (X_API_DISPATCH_ENABLED remains false).
 * 2. Independent of manual 1-off test post (X_TEST_POST_ENABLED remains false).
 * 3. Independent of CSV stock test (X_SCOPED_STOCK_DISPATCH_ENABLED remains false).
 * 4. Fail Closed: Default is strictly FALSE. Unless X_SCOPED_QUOTE_DISPATCH_ENABLED === "true",
 *    automated quote queue dispatch is blocked.
 * 5. Cannot be unlocked by client-side flags alone.
 */
export function isScopedQuoteDispatchEnabled(): boolean {
  const val = process.env.X_SCOPED_QUOTE_DISPATCH_ENABLED;
  if (!val) return false;
  return val.trim().toLowerCase() === "true";
}

export class DispatchBlockedError extends Error {
  public readonly code: string = "DISPATCH_BLOCKED";
  constructor(service: "X_API" | "LINE_API", detail?: string) {
    super(
      `[SAFETY_HALT] External ${service} dispatch is DISABLED by safety switch (X_API_DISPATCH_ENABLED / LINE_DISPATCH_ENABLED). ${detail || ""}`.trim()
    );
    this.name = "DispatchBlockedError";
  }
}
