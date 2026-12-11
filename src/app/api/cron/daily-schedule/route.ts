import { NextResponse } from 'next/server';
import { coordinateAllActiveAccounts } from '@/lib/queue/scheduleCoordinator';
import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';
export const maxDuration = 60; // Up to 60 seconds

export async function GET(req: Request) {
  return handleDailyScheduleCron(req);
}

export async function POST(req: Request) {
  return handleDailyScheduleCron(req);
}

async function handleDailyScheduleCron(req: Request) {
  const { searchParams } = new URL(req.url);
  const cronSecret = process.env.CRON_SECRET || 'x-driver-cron-secret-key-2026';
  const authHeader = req.headers.get('authorization');
  const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.substring(7).trim() : null;

  // Header-based authentication (secure, no URL logging)
  let isAuthorized = bearerToken === cronSecret;

  // Development/Test fallback with warning for query key
  if (!isAuthorized && process.env.NODE_ENV !== 'production') {
    const queryKey = searchParams.get('key');
    if (queryKey === cronSecret || queryKey === 'x-driver-cron-secret-key-2026') {
      isAuthorized = true;
      console.warn('[SECURITY] Daily Schedule CRON invoked with query param ?key=. Use Authorization: Bearer header instead.');
    }
  }

  if (!isAuthorized) {
    return NextResponse.json({ error: 'Unauthorized: Valid Authorization header required' }, { status: 401 });
  }

  try {
    const daysAhead = parseInt(searchParams.get('days') || '2', 10); // Default to 2 days to cover midnight slots (00:00-02:59)
    const recoveryMinutes = parseInt(searchParams.get('recovery') || '60', 10);

    // Reset daily post counts for accounts on JST date transition
    const todayJst = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Tokyo" });
    await prisma.xAccount.updateMany({
      where: {
        OR: [
          { lastPostDate: { not: todayJst } },
          { lastPostDate: null },
        ],
        dailyPostCount: { gt: 0 },
      },
      data: {
        dailyPostCount: 0,
        lastPostDate: todayJst,
      },
    }).catch((e) => console.warn('[CRON_DAILY_SCHEDULE] Failed to batch reset dailyPostCount:', e));

    // Coordinate daily schedule slots and enqueue PostJobs (NO external X API calls)
    const result = await coordinateAllActiveAccounts({
      daysAhead,
      recoveryWindowMinutes: recoveryMinutes,
    });

    return NextResponse.json({
      success: true,
      message: 'Daily schedule coordinated successfully. PostJobs generated for active accounts.',
      data: result,
    });
  } catch (error: any) {
    console.error('[CRON_DAILY_SCHEDULE_ERROR]', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Daily schedule coordination failed' },
      { status: 500 }
    );
  }
}
