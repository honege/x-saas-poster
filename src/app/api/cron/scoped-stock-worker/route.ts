import { NextResponse } from 'next/server';
import { isScopedStockDispatchEnabled } from '@/lib/safetySwitch';
import { executeScopedSingleNormalJob } from '@/lib/queue/scopedStockTestExecutor';
import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Hardcoded fixed safety parameters for Phase 6 single-stock auto-dispatch
export const PHASE6_APPROVED_ACCOUNT_ID = '5d53402c-8636-4515-987d-e93d19a38824';
export const PHASE6_APPROVED_STOCK_ID = '343b9b88-48ee-4413-ac56-d8ec9fa15d7a';
export const PHASE6_APPROVED_JOB_ID = '7145da04-1b86-40c0-ad37-2c4ffc8640ab';
export const PHASE6_EXPECTED_TEXT = 'X-Driver 自動投稿テスト #001';

export async function GET(req: Request) {
  return handleScopedStockCron(req);
}

export async function POST(req: Request) {
  return handleScopedStockCron(req);
}

export async function handleScopedStockCron(req: Request) {
  const cronSecret = process.env.CRON_SECRET || 'x-driver-cron-secret-key-2026';
  const authHeader = req.headers.get('authorization');
  const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.substring(7).trim() : null;

  // 1. Authorization header validation
  let isAuthorized = bearerToken === cronSecret;
  if (!isAuthorized && process.env.NODE_ENV !== 'production') {
    const { searchParams } = new URL(req.url);
    const queryKey = searchParams.get('key');
    if (queryKey === cronSecret) {
      isAuthorized = true;
    }
  }

  if (!isAuthorized) {
    return NextResponse.json(
      { error: 'Unauthorized: Valid Authorization header required' },
      { status: 401 }
    );
  }

  // 2. Kill switch check: fail-closed if X_SCOPED_STOCK_DISPATCH_ENABLED !== "true"
  if (!isScopedStockDispatchEnabled()) {
    return NextResponse.json({
      success: true,
      paused: true,
      message: 'Scoped stock dispatch is safely PAUSED (X_SCOPED_STOCK_DISPATCH_ENABLED !== true). No DB modifications or API dispatches occurred.',
    });
  }

  // 3. Environment verification: approval token must be present in server environment
  const approvalToken = process.env.X_SCOPED_STOCK_APPROVAL_TOKEN?.trim();
  if (!approvalToken) {
    return NextResponse.json({
      success: false,
      outcome: 'BLOCKED_BY_GATE',
      errorCode: 'NO_ACTIVE_APPROVAL',
      message: 'X_SCOPED_STOCK_APPROVAL_TOKEN is not configured on server.',
    });
  }

  // 4. Target Account / Stock / Job ID verification (server-fixed)
  const xAccountId = process.env.X_SCOPED_STOCK_APPROVED_ACCOUNT_ID?.trim() || PHASE6_APPROVED_ACCOUNT_ID;
  const sourceStockId = process.env.X_SCOPED_STOCK_APPROVED_STOCK_ID?.trim() || PHASE6_APPROVED_STOCK_ID;
  const jobId = process.env.X_SCOPED_STOCK_APPROVED_JOB_ID?.trim() || PHASE6_APPROVED_JOB_ID;
  const expectedText = process.env.X_SCOPED_STOCK_APPROVED_TEXT?.trim() || PHASE6_EXPECTED_TEXT;

  // 5. Execute via executeScopedSingleNormalJob
  try {
    const result = await executeScopedSingleNormalJob(
      {
        jobId,
        xAccountId,
        sourceStockId,
        expectedText,
        allowScopedDispatch: true,
        approvalToken,
        workerId: `cron_scoped_${Date.now()}`,
        now: new Date(),
      },
      prisma
    );

    return NextResponse.json({
      success: result.executed,
      data: result,
    });
  } catch (error: any) {
    console.error('[SCOPED_STOCK_CRON_ERROR]', error);
    return NextResponse.json(
      {
        success: false,
        error: error?.message || 'Scoped stock worker execution failed',
      },
      { status: 500 }
    );
  }
}
