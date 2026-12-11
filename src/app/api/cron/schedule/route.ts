import { NextResponse } from 'next/server';
import { coordinateAllActiveAccounts } from '@/lib/queue/scheduleCoordinator';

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
      console.warn('[SECURITY] Schedule CRON invoked with query param ?key=. Use Authorization: Bearer header instead.');
    }
  }

  if (!isAuthorized) {
    return NextResponse.json({ error: 'Unauthorized: Valid Authorization header required' }, { status: 401 });
  }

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
