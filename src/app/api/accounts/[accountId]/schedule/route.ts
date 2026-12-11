import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import {
  DEFAULT_SCHEDULE_SLOTS,
  ScheduleSlot,
  coordinateDailySchedule,
} from '@/lib/queue/scheduleCoordinator';
import { normalizeScheduleSlots } from '@/lib/queue/scheduleTypes';

export async function GET(
  req: Request,
  { params }: { params: Promise<{ accountId: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user || !(session.user as any).id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const userId = (session.user as any).id;
    const { accountId } = await params;

    const account = await prisma.xAccount.findFirst({
      where: { id: accountId, userId },
    });

    if (!account) {
      return NextResponse.json({ error: 'Account not found' }, { status: 404 });
    }

    // Load slots from dedicated scheduleSlots column (or fallback to replyTemplate or defaults)
    let slots: ScheduleSlot[] = DEFAULT_SCHEDULE_SLOTS;
    if ((account as any).scheduleSlots) {
      try {
        const parsed = JSON.parse((account as any).scheduleSlots);
        slots = normalizeScheduleSlots(parsed, true);
      } catch (e) {
        slots = DEFAULT_SCHEDULE_SLOTS;
      }
    } else if (account.replyTemplate && account.replyTemplate.startsWith('[SCHEDULE_JSON]')) {
      try {
        const parsed = JSON.parse(account.replyTemplate.replace('[SCHEDULE_JSON]', ''));
        slots = normalizeScheduleSlots(parsed, true);
      } catch (e) {
        slots = DEFAULT_SCHEDULE_SLOTS;
      }
    }

    return NextResponse.json({ success: true, slots });
  } catch (error: any) {
    console.error('[SCHEDULE_GET_ERROR]', error);
    return NextResponse.json({ error: 'Internal Error' }, { status: 500 });
  }
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ accountId: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user || !(session.user as any).id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const userId = (session.user as any).id;
    const { accountId } = await params;

    const account = await prisma.xAccount.findFirst({
      where: { id: accountId, userId },
    });

    if (!account) {
      return NextResponse.json({ error: 'Account not found' }, { status: 404 });
    }

    const body = await req.json();
    const { slots, action, dateJst } = body;

    // Action 1: Save schedule slots
    let savedSlots: ScheduleSlot[] | null = null;
    if (slots && Array.isArray(slots)) {
      const normalizedSlots = normalizeScheduleSlots(slots, false);

      // Validate time format (HH:MM)
      for (const slot of normalizedSlots) {
        if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(slot.time)) {
          return NextResponse.json({ error: `無効な時刻形式です: ${slot.time} (HH:MM形式で指定してください)` }, { status: 400 });
        }
      }

      await prisma.xAccount.update({
        where: { id: accountId },
        data: {
          scheduleSlots: JSON.stringify(normalizedSlots),
        } as any,
      });

      savedSlots = normalizedSlots;

      // If auto-post is enabled on this account, auto-sync today & tomorrow schedule jobs
      if (account.normalPostEnabled) {
        try {
          const now = new Date();
          const todayJst = now.toLocaleDateString("en-CA", { timeZone: "Asia/Tokyo" });
          const tomorrowJst = new Date(now.getTime() + 24 * 60 * 60 * 1000).toLocaleDateString("en-CA", { timeZone: "Asia/Tokyo" });

          await coordinateDailySchedule({
            xAccountId: accountId,
            jstDateStringYmd: todayJst,
            slots: savedSlots,
          });
          await coordinateDailySchedule({
            xAccountId: accountId,
            jstDateStringYmd: tomorrowJst,
            slots: savedSlots,
          });
        } catch (syncErr) {
          console.error('[SCHEDULE_SAVE_AUTO_COORD_ERROR]', syncErr);
        }
      }
    }

    // Action 2: Trigger daily coordination / job generation
    if (action === 'generate_jobs') {
      const now = new Date();
      const targetDate = dateJst || now.toLocaleDateString("en-CA", { timeZone: "Asia/Tokyo" });
      const tomorrowJst = new Date(now.getTime() + 24 * 60 * 60 * 1000).toLocaleDateString("en-CA", { timeZone: "Asia/Tokyo" });
      const effectiveSlots = savedSlots || (slots && Array.isArray(slots) ? normalizeScheduleSlots(slots, true) : undefined);

      const coordResult = await coordinateDailySchedule({
        xAccountId: accountId,
        jstDateStringYmd: targetDate,
        slots: effectiveSlots,
      });

      // Also coordinate tomorrow so upcoming slots are not left empty
      await coordinateDailySchedule({
        xAccountId: accountId,
        jstDateStringYmd: tomorrowJst,
        slots: effectiveSlots,
      }).catch((e) => console.error('[SCHEDULE_TOMORROW_COORD_ERROR]', e));

      return NextResponse.json({
        success: true,
        message: 'スロットに基づく予約Jobを生成しました。',
        data: coordResult,
      });
    }

    return NextResponse.json({ success: true, message: 'スケジュール設定を保存しました。', slots: savedSlots });
  } catch (error: any) {
    console.error('[SCHEDULE_POST_ERROR]', error);
    return NextResponse.json({ error: 'Internal Error' }, { status: 500 });
  }
}
