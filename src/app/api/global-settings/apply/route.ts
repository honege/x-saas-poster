import { NextResponse, after } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { applyBulkSettingsToAccounts } from '@/lib/globalSettingsService';
import { coordinateDailySchedule } from '@/lib/queue/scheduleCoordinator';

// Per-user in-flight concurrency guard to prevent race conditions from rapid double-clicks
const inFlightBulkUsers = new Set<string>();

/**
 * POST /api/global-settings/apply
 * Applies ONLY explicitly selected settings (normalPostEnabled, postingApiProvider,
 * normalPostOrder, normalPostFluctuation) to ONLY explicitly selected XAccounts
 * owned by the logged-in user, inside a single DB transaction.
 */
export async function POST(req: Request) {
  let lockedUserId: string | null = null;
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user || !(session.user as any).id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const userId = (session.user as any).id as string;

    if (inFlightBulkUsers.has(userId)) {
      return NextResponse.json(
        {
          success: false,
          statusCode: 409,
          totalCount: 0,
          successCount: 0,
          failedCount: 0,
          appliedFields: [],
          results: [],
          error: '現在、一括適用処理を実行中です。完了までお待ちください。',
        },
        { status: 409 }
      );
    }

    inFlightBulkUsers.add(userId);
    lockedUserId = userId;

    const body = await req.json().catch(() => null);
    const result = await applyBulkSettingsToAccounts(prisma, userId, body);

    // Match existing individual ON behavior: for accounts newly transitioning OFF -> ON,
    // idempotently ensure upcoming today/tomorrow schedule jobs exist without deleting or
    // regenerating any existing jobs and without executing any immediate post.
    const newlyEnabledIds = result.success ? result.newlyEnabledAccountIds || [] : [];
    if (newlyEnabledIds.length > 0) {
      after(async () => {
        const now = new Date();
        const todayJst = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Tokyo' });
        const tomorrowJst = new Date(now.getTime() + 24 * 60 * 60 * 1000).toLocaleDateString('en-CA', {
          timeZone: 'Asia/Tokyo',
        });

        for (const accId of newlyEnabledIds) {
          try {
            await coordinateDailySchedule({
              xAccountId: accId,
              jstDateStringYmd: todayJst,
            });
            await coordinateDailySchedule({
              xAccountId: accId,
              jstDateStringYmd: tomorrowJst,
            });
          } catch (coordErr) {
            console.error('[GLOBAL_SETTINGS_APPLY_COORD_ERROR]', accId, coordErr);
          }
        }
      });
    }

    return NextResponse.json(result, { status: result.statusCode });
  } catch (error) {
    console.error('[GLOBAL_SETTINGS_APPLY_ERROR]', error);
    return NextResponse.json(
      {
        success: false,
        statusCode: 500,
        totalCount: 0,
        successCount: 0,
        failedCount: 0,
        appliedFields: [],
        results: [],
        error: '一括適用処理中に予期しないエラーが発生しました。',
      },
      { status: 500 }
    );
  } finally {
    if (lockedUserId) {
      inFlightBulkUsers.delete(lockedUserId);
    }
  }
}
