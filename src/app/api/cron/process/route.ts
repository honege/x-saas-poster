import { NextResponse } from 'next/server';
import { verifyCronRequest } from '@/lib/cronAuth';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: Request) {
  const authError = verifyCronRequest(req, 'X-Driver Process Cron');
  if (authError) return authError;

  // Guard: Double execution prevention.
  // All automatic posting has been unified into PostJob Queue Worker (/api/cron/worker).
  return NextResponse.json({
    status: 'MIGRATED',
    message: 'Automatic posting has been unified into PostJob Queue Worker (/api/cron/worker) to prevent double posting.',
  });
}
