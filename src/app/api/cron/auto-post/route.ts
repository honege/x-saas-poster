import { NextResponse } from 'next/server';
import { verifyCronRequest } from '@/lib/cronAuth';

export const maxDuration = 60;

export async function GET(req: Request) {
  const authError = verifyCronRequest(req, 'X-Driver Auto-Post Cron');
  if (authError) return authError;

  // Guard: Double execution prevention.
  // Legacy auto-post is unified under PostJob Queue Worker (/api/cron/worker).
  return NextResponse.json({
    status: 'MIGRATED',
    message: 'Auto-post endpoint has been unified into PostJob Queue Worker (/api/cron/worker) to prevent double posting.',
  });
}
