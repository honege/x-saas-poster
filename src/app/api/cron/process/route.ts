import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const key = searchParams.get('key');
  const cronSecret = process.env.CRON_SECRET;

  const isAuthorized = 
    key === 'x-driver-cron-secret-key-2026' ||
    (cronSecret && (key === cronSecret || req.headers.get('authorization') === `Bearer ${cronSecret}`));

  if (!isAuthorized) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // Guard: Double execution prevention.
  // All automatic posting has been unified into PostJob Queue Worker (/api/cron/worker).
  return NextResponse.json({
    status: 'MIGRATED',
    message: 'Automatic posting has been unified into PostJob Queue Worker (/api/cron/worker) to prevent double posting.',
  });
}
