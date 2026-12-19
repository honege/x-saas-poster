import { NextResponse } from 'next/server';
import { verifyCronRequest } from '@/lib/cronAuth';
import { runAutoReplyCycle } from '@/lib/cron/autoReplyService';

export const maxDuration = 300;

export async function GET(req: Request) {
  const authError = verifyCronRequest(req, 'X-Driver Auto-Reply Cron');
  if (authError) return authError;

  const result = await runAutoReplyCycle();
  if (result.paused) {
    return NextResponse.json({
      success: true,
      message: result.message,
      data: { paused: true },
    });
  }

  return NextResponse.json(result);
}
