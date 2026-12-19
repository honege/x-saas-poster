import { NextResponse } from 'next/server';
import { verifyCronRequest } from '@/lib/cronAuth';
import { runAutoCleanupCycle } from '@/lib/cron/autoCleanupService';

export const maxDuration = 300;

export async function GET(req: Request) {
  const authError = verifyCronRequest(req, 'X-Driver Auto-Cleanup Cron');
  if (authError) return authError;

  const result = await runAutoCleanupCycle();
  return NextResponse.json(result);
}
