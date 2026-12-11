import { NextResponse } from 'next/server';
import { isScopedQuoteDispatchEnabled } from '@/lib/safetySwitch';
import { executeScopedSingleQuoteJob } from '@/lib/queue/scopedQuoteTestExecutor';
import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export const PHASE7_DEFAULT_ACCOUNT_ID = '5d53402c-8636-4515-987d-e93d19a38824';

export async function GET(req: Request) {
  return handleScopedQuoteCron(req);
}

export async function POST(req: Request) {
  return handleScopedQuoteCron(req);
}

export async function handleScopedQuoteCron(req: Request) {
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

  // 2. Kill switch check: fail-closed if X_SCOPED_QUOTE_DISPATCH_ENABLED !== "true"
  if (!isScopedQuoteDispatchEnabled()) {
    return NextResponse.json({
      success: true,
      paused: true,
      message: 'Scoped quote dispatch is safely PAUSED (X_SCOPED_QUOTE_DISPATCH_ENABLED !== true). No DB modifications or API dispatches occurred.',
    });
  }

  // 3. Environment verification: approval token must be present in server environment
  const approvalToken = process.env.X_SCOPED_QUOTE_APPROVAL_TOKEN?.trim();
  if (!approvalToken) {
    return NextResponse.json({
      success: false,
      outcome: 'BLOCKED_BY_GATE',
      errorCode: 'NO_ACTIVE_APPROVAL',
      message: 'X_SCOPED_QUOTE_APPROVAL_TOKEN is not configured on server.',
    });
  }

  // 4. Target Account / Job ID verification
  const xAccountId = process.env.X_SCOPED_QUOTE_APPROVED_ACCOUNT_ID?.trim() || PHASE7_DEFAULT_ACCOUNT_ID;
  const jobId = process.env.X_SCOPED_QUOTE_APPROVED_JOB_ID?.trim();
  const targetHandle = process.env.X_SCOPED_QUOTE_APPROVED_TARGET_HANDLE?.trim();

  if (!jobId) {
    return NextResponse.json({
      success: false,
      outcome: 'BLOCKED_BY_GATE',
      errorCode: 'JOB_ID_NOT_CONFIGURED',
      message: 'X_SCOPED_QUOTE_APPROVED_JOB_ID is not configured on server.',
    });
  }

  // 5. Execute via executeScopedSingleQuoteJob
  try {
    const result = await executeScopedSingleQuoteJob(
      {
        jobId,
        xAccountId,
        targetHandle,
        allowScopedDispatch: true,
        approvalToken,
        workerId: `cron_scoped_quote_${Date.now()}`,
        now: new Date(),
      },
      prisma
    );

    return NextResponse.json({
      success: result.executed,
      data: result,
    });
  } catch (error: any) {
    console.error('[SCOPED_QUOTE_CRON_ERROR]', error);
    return NextResponse.json(
      {
        success: false,
        error: error?.message || 'Scoped quote worker execution failed',
      },
      { status: 500 }
    );
  }
}
