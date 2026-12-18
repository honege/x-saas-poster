import crypto from "crypto";
import { NextResponse } from "next/server";

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Verifies Cron endpoint authorization strictly using CRON_SECRET (fail-closed).
 * - Never falls back to hardcoded secrets.
 * - Returns HTTP 500 if CRON_SECRET is not configured on the server.
 * - Accepts `Authorization: Bearer <CRON_SECRET>` header.
 * - Rejects URL query `?key=` in production by default (only allowed when
 *   `ALLOW_LEGACY_CRON_QUERY_SECRET=true` is explicitly set during migration,
 *   or in non-production environments for local development).
 * - Never logs secret values.
 */
export function verifyCronRequest(
  req: Request,
  label: string = "X-Driver Cron Auth"
): NextResponse | null {
  const cronSecret = process.env.CRON_SECRET?.trim();
  if (!cronSecret) {
    console.error(`[${label}] CRON_SECRET environment variable is not configured. Aborting execution.`);
    return NextResponse.json(
      { error: "Server configuration error: CRON_SECRET is not configured." },
      { status: 500 }
    );
  }

  const authHeader = req.headers.get("authorization");
  const bearerToken =
    authHeader && authHeader.startsWith("Bearer ")
      ? authHeader.substring(7).trim()
      : null;

  if (bearerToken && timingSafeStringEqual(bearerToken, cronSecret)) {
    return null;
  }

  const allowQueryFallback =
    process.env.ALLOW_LEGACY_CRON_QUERY_SECRET === "true" ||
    (process.env.NODE_ENV !== "production" && process.env.NODE_ENV !== "test");

  if (allowQueryFallback) {
    const { searchParams } = new URL(req.url);
    const queryKey = searchParams.get("key")?.trim();
    if (queryKey && timingSafeStringEqual(queryKey, cronSecret)) {
      console.warn(
        `[${label}] Deprecated query parameter authentication used. Migrate caller to Authorization: Bearer header.`
      );
      return null;
    }
  }

  console.warn(`[${label}] Unauthorized access attempt`);
  return NextResponse.json(
    { error: "Unauthorized: Valid Authorization Bearer header required" },
    { status: 401 }
  );
}
