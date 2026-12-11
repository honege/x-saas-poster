import { NextResponse } from 'next/server';
import { runJobWorkerCycle } from '@/lib/queue/workerService';
import { isXDispatchEnabled, isScopedStockDispatchEnabled } from '@/lib/safetySwitch';
import { executeScopedSingleNormalJob } from '@/lib/queue/scopedStockTestExecutor';
import { coordinateDailySchedule } from '@/lib/queue/scheduleCoordinator';
import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';
export const maxDuration = 60; // Up to 60 seconds

export async function GET(req: Request) {
  return handleWorkerCron(req);
}

export async function POST(req: Request) {
  return handleWorkerCron(req);
}

async function handleWorkerCron(req: Request) {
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
      console.warn('[SECURITY] CRON invoked with query param ?key=. Use Authorization: Bearer header instead.');
    }
  }

  if (!isAuthorized) {
    return NextResponse.json({ error: 'Unauthorized: Valid Authorization header required' }, { status: 401 });
  }

  // Safety Kill Switch Check: Fail Closed
  if (!isXDispatchEnabled()) {
    // If Scoped Stock Dispatch is enabled with active approval token, execute ONLY the approved scoped job
    if (isScopedStockDispatchEnabled()) {
      const approvalToken = process.env.X_SCOPED_STOCK_APPROVAL_TOKEN?.trim();
      const approvedJobId = process.env.X_SCOPED_STOCK_APPROVED_JOB_ID?.trim();
      const approvedAccountId = process.env.X_SCOPED_STOCK_APPROVED_ACCOUNT_ID?.trim();
      const approvedStockId = process.env.X_SCOPED_STOCK_APPROVED_STOCK_ID?.trim();
      const approvedText = process.env.X_SCOPED_STOCK_APPROVED_TEXT?.trim();

      if (approvalToken && approvedJobId && approvedAccountId && approvedStockId && approvedText) {
        try {
          const scopedResult = await executeScopedSingleNormalJob(
            {
              jobId: approvedJobId,
              xAccountId: approvedAccountId,
              sourceStockId: approvedStockId,
              expectedText: approvedText,
              allowScopedDispatch: true,
              approvalToken,
              workerId: `worker_scoped_${Date.now()}`,
              now: new Date(),
            },
            prisma
          );
          return NextResponse.json({
            success: scopedResult.executed,
            mode: "SCOPED_STOCK_ONLY",
            data: scopedResult,
          });
        } catch (scopedErr: any) {
          console.error('[WORKER_SCOPED_STOCK_ERROR]', scopedErr);
          return NextResponse.json({
            success: false,
            mode: "SCOPED_STOCK_ONLY",
            error: scopedErr?.message || 'Scoped stock execution failed',
          }, { status: 500 });
        }
      }
    }

    console.log('[SAFETY_HALT] Worker cron execution paused by safety switch (X_API_DISPATCH_ENABLED !== true)');
    let pendingJobsCount = 0;
    try {
      pendingJobsCount = await prisma.postJob.count({
        where: { status: 'PENDING' },
      });
    } catch (e) {}

    return NextResponse.json({
      success: true,
      message: 'Worker dispatch is safely PAUSED (X_API_DISPATCH_ENABLED !== true). PostJobs remain PENDING in queue without modification.',
      data: {
        paused: true,
        pendingJobsCount,
      },
    });
  }

  try {
    const maxJobs = parseInt(searchParams.get('limit') || '5', 10);
    const workerResult = await runJobWorkerCycle({
      maxJobsToProcess: maxJobs,
      timeLimitMs: 45000,
    });

    // Background catch-up: Ensure active ON accounts have upcoming schedule jobs
    try {
      const now = new Date();
      const accountsNeedingJobs = await prisma.xAccount.findMany({
        where: {
          isActive: true,
          normalPostEnabled: true,
          postJobs: {
            none: {
              status: 'PENDING',
              scheduledAt: { gte: now },
            },
          },
        },
        select: { id: true },
      });

      if (accountsNeedingJobs.length > 0) {
        const todayJst = now.toLocaleDateString("en-CA", { timeZone: "Asia/Tokyo" });
        const tomorrowJst = new Date(now.getTime() + 24 * 60 * 60 * 1000).toLocaleDateString("en-CA", { timeZone: "Asia/Tokyo" });

        for (const acc of accountsNeedingJobs) {
          await coordinateDailySchedule({
            xAccountId: acc.id,
            jstDateStringYmd: todayJst,
            now,
          }).catch(() => {});
          await coordinateDailySchedule({
            xAccountId: acc.id,
            jstDateStringYmd: tomorrowJst,
            now,
          }).catch(() => {});
        }
      }
    } catch (catchUpErr) {
      console.warn('[WORKER_CATCHUP_WARN]', catchUpErr);
    }

    return NextResponse.json({
      success: true,
      data: workerResult,
    });
  } catch (error: any) {
    console.error('[CRON_WORKER_ERROR]', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Worker execution failed' },
      { status: 500 }
    );
  }
}
