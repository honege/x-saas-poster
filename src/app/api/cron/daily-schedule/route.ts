import { NextResponse } from 'next/server';
import { coordinateAllActiveAccounts } from '@/lib/queue/scheduleCoordinator';
import { prisma } from '@/lib/prisma';
import { verifyCronRequest } from '@/lib/cronAuth';
import { isXDispatchEnabled } from '@/lib/safetySwitch';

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
  const authError = verifyCronRequest(req, 'X-Driver Daily-Schedule Cron');
  if (authError) return authError;

  // Safety Kill Switch Check: Fail Closed (prevent new PostJob generation while paused)
  if (!isXDispatchEnabled()) {
    return NextResponse.json({
      success: true,
      paused: true,
      message: 'Daily schedule generation is safely PAUSED (X_API_DISPATCH_ENABLED !== true). No PostJobs were created.',
    });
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
