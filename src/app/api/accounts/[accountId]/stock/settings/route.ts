import { NextResponse, after } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { sanitizeAccountForClient } from '@/lib/accountSanitizer';
import { isXDispatchEnabled } from '@/lib/safetySwitch';
import { coordinateDailySchedule } from '@/lib/queue/scheduleCoordinator';

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ accountId: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user || !(session.user as any).id) {
      return new NextResponse('Unauthorized', { status: 401 });
    }

    const userId = (session.user as any).id;
    const accountId = (await params).accountId;

    const body = await req.json();
    const { enabled, order, interval, fluctuation, autoCleanupHours } = body;

    const updatedAccount = await prisma.xAccount.update({
      where: { 
        id: accountId,
        userId: userId 
      },
      data: {
        normalPostEnabled: enabled,
        normalPostOrder: order,
        normalPostInterval: interval,
        normalPostFluctuation: fluctuation,
        autoCleanupHours: autoCleanupHours
      }
    });

    // If normalPostEnabled is newly set to true, coordinate today's schedule jobs asynchronously in background
    let nextJob = null;
    let pendingJobsCount = 0;
    if (updatedAccount.normalPostEnabled) {
      after(async () => {
        try {
          const todayJst = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Tokyo" });
          await coordinateDailySchedule({
            xAccountId: accountId,
            jstDateStringYmd: todayJst,
          });
        } catch (coordErr) {
          console.error('[STOCK_SETTINGS_PUT_ASYNC_COORD_ERROR]', coordErr);
        }
      });
    }

    // Fetch next pending job and count
    const [foundJob, jobCount] = await Promise.all([
      prisma.postJob.findFirst({
        where: { xAccountId: accountId, status: 'PENDING' },
        orderBy: { scheduledAt: 'asc' },
        select: { id: true, scheduledAt: true, status: true }
      }),
      prisma.postJob.count({
        where: { xAccountId: accountId, status: 'PENDING' }
      })
    ]);
    if (foundJob) {
      nextJob = {
        id: foundJob.id,
        scheduledAt: foundJob.scheduledAt.toISOString(),
        status: foundJob.status,
      };
    }
    pendingJobsCount = jobCount;

    return NextResponse.json({
      ...sanitizeAccountForClient(updatedAccount),
      isSystemDispatchEnabled: isXDispatchEnabled(),
      nextJob,
      pendingJobsCount,
    });
  } catch (error) {
    console.error('[STOCK_SETTINGS_PUT]', error);
    return new NextResponse('Internal Error', { status: 500 });
  }
}
