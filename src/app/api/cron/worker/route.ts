import { NextResponse } from 'next/server';
import { runJobWorkerCycle } from '@/lib/queue/workerService';
import { isXDispatchEnabled, isScopedStockDispatchEnabled } from '@/lib/safetySwitch';
import { executeScopedSingleNormalJob } from '@/lib/queue/scopedStockTestExecutor';
import { coordinateDailySchedule } from '@/lib/queue/scheduleCoordinator';
import { prisma } from '@/lib/prisma';
import { verifyCronRequest } from '@/lib/cronAuth';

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
  const authError = verifyCronRequest(req, 'X-Driver Worker Cron');
  if (authError) return authError;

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

    // Background catch-up: Ensure active ON accounts with available stock/targets have upcoming schedule jobs.
    // Throttled to 15-minute boundaries (unless forceCatchup=1) to prevent redundant per-minute DB full scans
    // when an account is temporarily out of stock, while preserving daily schedule & slot timing specs.
    try {
      const now = new Date();
      const forceCatchup = searchParams.get('forceCatchup') === '1';
      if (forceCatchup || now.getUTCMinutes() % 15 === 0) {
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
            OR: [
              { normalPostStocks: { some: { isPosted: false } } },
              { targetAccounts: { some: { isActive: true } } },
            ],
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
