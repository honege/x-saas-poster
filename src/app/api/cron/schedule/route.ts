import { NextResponse } from 'next/server';
import { coordinateAllActiveAccounts } from '@/lib/queue/scheduleCoordinator';
import { verifyCronRequest } from '@/lib/cronAuth';

export const dynamic = 'force-dynamic';
export const maxDuration = 60; // Up to 60 seconds

export async function GET(req: Request) {
  return handleScheduleCron(req);
}

export async function POST(req: Request) {
  return handleScheduleCron(req);
}

async function handleScheduleCron(req: Request) {
  const { searchParams } = new URL(req.url);
  const authError = verifyCronRequest(req, 'X-Driver Schedule Cron');
  if (authError) return authError;

  try {
    const daysAhead = parseInt(searchParams.get('days') || '1', 10);
    const recoveryMinutes = parseInt(searchParams.get('recovery') || '60', 10);

    const result = await coordinateAllActiveAccounts({
      daysAhead,
      recoveryWindowMinutes: recoveryMinutes,
    });

    return NextResponse.json({
      success: true,
      data: result,
    });
  } catch (error: any) {
    console.error('[CRON_SCHEDULE_ERROR]', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Schedule coordination failed' },
      { status: 500 }
    );
  }
}
