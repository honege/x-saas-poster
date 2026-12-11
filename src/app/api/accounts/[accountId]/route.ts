import { NextResponse, after } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { sanitizeAccountForClient } from '@/lib/accountSanitizer';
import { isXDispatchEnabled } from '@/lib/safetySwitch';
import { coordinateDailySchedule, DEFAULT_SCHEDULE_SLOTS } from '@/lib/queue/scheduleCoordinator';
import { normalizeScheduleSlots, ScheduleSlot } from '@/lib/queue/scheduleTypes';
import { encryptSecret } from '@/lib/crypto';
import { PostingApiProvider } from '@/lib/apiProviders/pricing';
import {
  resolveExternalApiKey,
  resolveDecryptedExternalApiKey,
  verifyExternalApiKeyConnection,
  evaluateAccountPostingReadiness,
} from '@/lib/apiProviders/keyResolver';

export async function GET(req: Request, { params }: { params: Promise<{ accountId: string }> }) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user || !(session.user as any).id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const userId = (session.user as any).id;
    const { accountId } = await params;

    const account = await prisma.xAccount.findUnique({
      where: { id: accountId }
    });

    if (!account || account.userId !== userId) {
      return NextResponse.json({ error: 'Not found or unauthorized' }, { status: 404 });
    }

    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    const [monthlySuccessCount, monthlyFailedCount, userGlobalKeys] = await Promise.all([
      prisma.postLog.count({
        where: {
          xAccountId: accountId,
          status: 'SUCCESS',
          createdAt: { gte: startOfMonth },
        },
      }),
      prisma.postLog.count({
        where: {
          xAccountId: accountId,
          status: 'FAILED',
          createdAt: { gte: startOfMonth },
        },
      }),
      prisma.user.findUnique({
        where: { id: userId },
        select: {
          globalTwitterApisApiKey: true,
          globalTwitterApiIoApiKey: true,
        },
      }),
    ]);

    const provider = (account.postingApiProvider || 'OFFICIAL') as PostingApiProvider;

    // Fetch monthly logs to compute actual recorded costs per provider
    const monthlyLogs = await prisma.postLog.findMany({
      where: {
        xAccountId: accountId,
        status: 'SUCCESS',
        createdAt: { gte: startOfMonth },
      },
      select: {
        apiProvider: true,
        apiCostUsd: true,
      },
    });

    let recordedCostTotal = 0;
    let hasOfficialLogs = false;
    let hasExternalLogs = false;

    for (const log of monthlyLogs) {
      const p = (log.apiProvider || 'OFFICIAL') as PostingApiProvider;
      if (p === 'OFFICIAL') {
        hasOfficialLogs = true;
      } else {
        hasExternalLogs = true;
        recordedCostTotal += (log.apiCostUsd !== null && log.apiCostUsd !== undefined)
          ? log.apiCostUsd
          : (p === 'TWITTERAPI_IO' ? 0.0020 : 0.0016);
      }
    }

    let estimatedCost = '';
    if (hasExternalLogs && recordedCostTotal > 0) {
      estimatedCost = `$${recordedCostTotal.toFixed(4)} USD${hasOfficialLogs ? ' + 公式BYOK' : ''}`;
    } else if (provider === 'TWITTER_APIS') {
      estimatedCost = `$${(monthlySuccessCount * 0.0016).toFixed(4)} USD`;
    } else if (provider === 'TWITTERAPI_IO') {
      estimatedCost = `$${(monthlySuccessCount * 0.0020).toFixed(4)} USD`;
    } else {
      estimatedCost = '公式BYOK（X社直接請求）';
    }

    // Extract normalized slots for fast client initialization
    let slots: ScheduleSlot[] = DEFAULT_SCHEDULE_SLOTS;
    if ((account as any).scheduleSlots) {
      try {
        const parsed = JSON.parse((account as any).scheduleSlots);
        slots = normalizeScheduleSlots(parsed, false);
      } catch (e) {
        slots = DEFAULT_SCHEDULE_SLOTS;
      }
    } else if (account.replyTemplate && account.replyTemplate.startsWith('[SCHEDULE_JSON]')) {
      try {
        const parsed = JSON.parse(account.replyTemplate.replace('[SCHEDULE_JSON]', ''));
        slots = normalizeScheduleSlots(parsed, false);
      } catch (e) {
        slots = DEFAULT_SCHEDULE_SLOTS;
      }
    }

    const twitterApisResolved = resolveExternalApiKey('TWITTER_APIS', account, userGlobalKeys);
    const twitterApiIoResolved = resolveExternalApiKey('TWITTERAPI_IO', account, userGlobalKeys);
    const postingReadiness = evaluateAccountPostingReadiness(provider, account, userGlobalKeys);

    return NextResponse.json({
      ...sanitizeAccountForClient(account),
      postingApiProvider: provider,
      hasGlobalTwitterApisKey: Boolean(userGlobalKeys?.globalTwitterApisApiKey),
      hasGlobalTwitterApiIoKey: Boolean(userGlobalKeys?.globalTwitterApiIoApiKey),
      twitterApisKeySource: twitterApisResolved.source,
      twitterApiIoKeySource: twitterApiIoResolved.source,
      postingReadiness,
      isSystemDispatchEnabled: isXDispatchEnabled(),
      slots,
      monthlyStats: {
        successCount: monthlySuccessCount,
        failedCount: monthlyFailedCount,
        estimatedCost,
        provider,
      },
    });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: 'Failed to fetch account settings' }, { status: 500 });
  }
}

export async function PUT(req: Request, { params }: { params: Promise<{ accountId: string }> }) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user || !(session.user as any).id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const userId = (session.user as any).id;
    const { accountId } = await params;

    // Verify ownership
    const account = await prisma.xAccount.findUnique({
      where: { id: accountId }
    });
    if (!account || account.userId !== userId) {
      return NextResponse.json({ error: 'Not found or unauthorized' }, { status: 404 });
    }

    const data = await req.json();

    // 1. Handle optional atomic slots update
    let savedSlots: ScheduleSlot[] | null = null;
    let scheduleSlotsJson: string | undefined = undefined;
    if (data.slots !== undefined) {
      if (!Array.isArray(data.slots)) {
        return NextResponse.json({ error: 'slots must be an array' }, { status: 400 });
      }
      const normalizedSlots = normalizeScheduleSlots(data.slots, false);
      for (const slot of normalizedSlots) {
        if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(slot.time)) {
          return NextResponse.json({ error: `無効な時刻形式です: ${slot.time} (HH:MM形式で指定してください)` }, { status: 400 });
        }
      }
      savedSlots = normalizedSlots;
      scheduleSlotsJson = JSON.stringify(normalizedSlots);
    }

    let encryptedTwitterApisKey: string | null | undefined = undefined;
    if (data.twitterApisApiKey !== undefined) {
      if (data.twitterApisApiKey === "configured") {
        encryptedTwitterApisKey = undefined; // Retain existing
      } else if (!data.twitterApisApiKey || (typeof data.twitterApisApiKey === 'string' && data.twitterApisApiKey.trim() === '')) {
        encryptedTwitterApisKey = null;
      } else {
        encryptedTwitterApisKey = encryptSecret(data.twitterApisApiKey.trim());
      }
    }

    let encryptedTwitterApiIoKey: string | null | undefined = undefined;
    if (data.twitterApiIoApiKey !== undefined) {
      if (data.twitterApiIoApiKey === "configured") {
        encryptedTwitterApiIoKey = undefined; // Retain existing
      } else if (!data.twitterApiIoApiKey || (typeof data.twitterApiIoApiKey === 'string' && data.twitterApiIoApiKey.trim() === '')) {
        encryptedTwitterApiIoKey = null;
      } else {
        encryptedTwitterApiIoKey = encryptSecret(data.twitterApiIoApiKey.trim());
      }
    }

    const updatedAccount = await prisma.xAccount.update({
      where: { id: accountId },
      data: {
        postIntervalMin: data.postIntervalMin !== undefined ? parseInt(data.postIntervalMin) : undefined,
        postIntervalMax: data.postIntervalMax !== undefined ? parseInt(data.postIntervalMax) : undefined,
        autoReplyEnabled: data.autoReplyEnabled,
        replyTemplate: data.replyTemplate,
        replyThreshold: data.replyThreshold !== undefined ? parseInt(data.replyThreshold) : undefined,
        selfReplyMode: data.selfReplyMode,
        replyMediaUrl: data.replyMediaUrl,
        isActive: data.isActive,
        proxyUrl: data.proxyUrl,
        dailyApiLimit: data.dailyApiLimit !== undefined ? parseInt(data.dailyApiLimit) : undefined,
        qrtCommentMode: data.qrtCommentMode,
        qrtPostOrder: data.qrtPostOrder,
        postStartHour: data.postStartHour !== undefined ? parseInt(data.postStartHour) : undefined,
        postEndHour: data.postEndHour !== undefined ? parseInt(data.postEndHour) : undefined,
        normalPostEnabled: data.normalPostEnabled !== undefined ? data.normalPostEnabled : (data.enabled !== undefined ? data.enabled : undefined),
        normalPostOrder: data.normalPostOrder !== undefined ? data.normalPostOrder : (data.order !== undefined ? data.order : undefined),
        normalPostInterval: data.normalPostInterval !== undefined ? parseInt(data.normalPostInterval) : (data.interval !== undefined ? parseInt(data.interval) : undefined),
        normalPostFluctuation: data.normalPostFluctuation !== undefined ? parseInt(data.normalPostFluctuation) : (data.fluctuation !== undefined ? parseInt(data.fluctuation) : undefined),
        autoCleanupHours: data.autoCleanupHours !== undefined ? parseInt(data.autoCleanupHours) : undefined,
        normalPostReplyDelay: data.normalPostReplyDelay !== undefined ? parseInt(data.normalPostReplyDelay) : undefined,
        lineNotifyToken: data.lineNotifyToken !== undefined ? data.lineNotifyToken : undefined,
        postingApiProvider: data.postingApiProvider !== undefined ? data.postingApiProvider : undefined,
        ...(scheduleSlotsJson !== undefined ? { scheduleSlots: scheduleSlotsJson } : {}),
        ...(encryptedTwitterApisKey !== undefined ? { twitterApisApiKey: encryptedTwitterApisKey } : {}),
        ...(encryptedTwitterApiIoKey !== undefined ? { twitterApiIoApiKey: encryptedTwitterApiIoKey } : {}),
      }
    });

    // 2. Synchronous job coordination optimization:
    // Only coordinate if normalPostEnabled is true AND (slots changed, OR newly turned ON, OR explicit sync requested)
    // Minor setting changes (e.g. fluctuation, notification token) skip heavy coordination entirely.
    const isNewlyEnabling = !account.normalPostEnabled && updatedAccount.normalPostEnabled;
    const shouldCoordinate = updatedAccount.normalPostEnabled && (savedSlots !== null || isNewlyEnabling || Boolean(data.syncSchedule));

    let nextJob = null;
    let pendingJobsCount = 0;

    if (shouldCoordinate) {
      try {
        const now = new Date();
        const todayJst = now.toLocaleDateString("en-CA", { timeZone: "Asia/Tokyo" });
        const tomorrowJst = new Date(now.getTime() + 24 * 60 * 60 * 1000).toLocaleDateString("en-CA", { timeZone: "Asia/Tokyo" });

        await coordinateDailySchedule({
          xAccountId: accountId,
          jstDateStringYmd: todayJst,
          slots: savedSlots || undefined,
        });
        await coordinateDailySchedule({
          xAccountId: accountId,
          jstDateStringYmd: tomorrowJst,
          slots: savedSlots || undefined,
        });
      } catch (coordErr) {
        console.error('[ACCOUNT_PUT_COORD_ERROR]', coordErr);
      }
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
      success: true,
      ...sanitizeAccountForClient(updatedAccount),
      slots: savedSlots || undefined,
      isSystemDispatchEnabled: isXDispatchEnabled(),
      nextJob,
      pendingJobsCount,
    });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: 'Failed to update account settings' }, { status: 500 });
  }
}

export async function POST(req: Request, { params }: { params: Promise<{ accountId: string }> }) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user || !(session.user as any).id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const userId = (session.user as any).id;
    const { accountId } = await params;

    const account = await prisma.xAccount.findUnique({
      where: { id: accountId }
    });
    if (!account || account.userId !== userId) {
      return NextResponse.json({ error: 'Not found or unauthorized' }, { status: 404 });
    }

    const body = await req.json().catch(() => ({}));
    const { action, apiKey } = body;

    if (action === 'verify_twitter_apis' || action === 'verify_twitterapi_io') {
      const provider = action === 'verify_twitter_apis' ? 'TWITTER_APIS' : 'TWITTERAPI_IO';
      let targetKey: string | null = null;
      let keySource: 'UNSAVED' | 'ACCOUNT' | 'GLOBAL' | 'NONE' = 'NONE';
      let sourceNote = '';

      if (typeof apiKey === 'string' && apiKey.trim().length > 0 && apiKey.trim() !== 'configured') {
        // Unsaved input verification (never persisted to DB)
        targetKey = apiKey.trim();
        keySource = 'UNSAVED';
        sourceNote = '未保存入力キー';
      } else {
        // Priority resolution: 1. Account individual key -> 2. Logged-in user global key -> 3. None
        const userGlobalKeys = await prisma.user.findUnique({
          where: { id: userId },
          select: {
            globalTwitterApisApiKey: true,
            globalTwitterApiIoApiKey: true,
          },
        });
        const resolved = resolveDecryptedExternalApiKey(provider, account, userGlobalKeys);
        if (resolved.source === 'NONE' || !resolved.apiKey) {
          return NextResponse.json(
            {
              success: false,
              valid: false,
              canPost: false,
              keySource: 'NONE',
              keySourceLabel: 'APIキー未登録',
              message: '⚠️ APIキー未登録です。個別APIキーまたは共通APIキーを設定してください。',
            },
            { status: 400 }
          );
        }
        targetKey = resolved.apiKey;
        keySource = resolved.source;
        sourceNote = resolved.label;
      }

      const verifyResult = await verifyExternalApiKeyConnection(provider, targetKey, {
        sourceNote,
      });

      return NextResponse.json({
        ...verifyResult,
        keySource,
        keySourceLabel: sourceNote,
      });
    }

    return NextResponse.json({ error: 'Unsupported action' }, { status: 400 });
  } catch (error: any) {
    console.error('[ACCOUNT_POST_ERROR]', error);
    return NextResponse.json({ error: error?.message || 'Internal Server Error' }, { status: 500 });
  }
}

export async function DELETE(req: Request, { params }: { params: Promise<{ accountId: string }> }) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user || !(session.user as any).id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const userId = (session.user as any).id;
    const { accountId } = await params;

    // Verify ownership
    const account = await prisma.xAccount.findUnique({
      where: { id: accountId }
    });
    if (!account || account.userId !== userId) {
      return NextResponse.json({ error: 'Not found or unauthorized' }, { status: 404 });
    }

    await prisma.xAccount.delete({
      where: { id: accountId }
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: 'Failed to delete account' }, { status: 500 });
  }
}
