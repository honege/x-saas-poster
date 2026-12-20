/**
 * Strict fixed-allowlist API actions invoked by PHP 8.3 Management API via one-shot Node CLI.
 *
 * Security invariants:
 * - Only fixed action names in ALLOWED_API_ACTIONS are accepted (NO arbitrary command execution).
 * - All user-scoped actions re-verify DB ownership (`userId`, `xAccountId`) inside Prisma.
 * - All external dispatch actions respect fail-closed safety switches (`X_API_DISPATCH_ENABLED`, `X_TEST_POST_ENABLED`).
 * - Zero paid X API fallback for X/Threads post copy/import (reuses free xEngine / threadsEngine).
 */

import { PrismaClient } from '@prisma/client';
import { coordinateDailySchedule } from '@/lib/queue/scheduleCoordinator';
import { fetchXPost } from '@/lib/xEngine';
import { fetchThreadsPost } from '@/lib/threadsEngine';
import {
  fetchImportedPostFree,
  ingestExternalMediaToStorage,
} from '@/lib/xPostImportService';
import { verifyExternalApiKeyConnection } from '@/lib/apiProviders/keyResolver';
import { verifyXCredentials } from '@/lib/twitter';
import { decryptSecret } from '@/lib/crypto';
import {
  clearMediaUsageCacheForUser,
  getUserMediaUsageReport,
} from '@/lib/mediaUsageService';
import { isTestPostDispatchEnabled, isXDispatchEnabled } from '@/lib/safetySwitch';

export const ALLOWED_API_ACTIONS = new Set([
  'sync-schedule',
  'x-fetch-url',
  'threads-fetch-url',
  'import-post',
  'verify-provider',
  'verify-credentials',
  'media-usage',
  'test-post',
] as const);

export type AllowedApiAction =
  | 'sync-schedule'
  | 'x-fetch-url'
  | 'threads-fetch-url'
  | 'import-post'
  | 'verify-provider'
  | 'verify-credentials'
  | 'media-usage'
  | 'test-post';

export interface ApiActionResponse {
  status: number;
  body: Record<string, unknown>;
}

export async function dispatchFixedApiAction(
  action: string,
  payload: Record<string, any>,
  prisma: PrismaClient
): Promise<ApiActionResponse> {
  if (!ALLOWED_API_ACTIONS.has(action as AllowedApiAction)) {
    return { status: 400, body: { error: `Unsupported fixed action: ${action}` } };
  }

  switch (action as AllowedApiAction) {
    case 'sync-schedule': {
      const userId = String(payload.userId || '').trim();
      const accountId = String(payload.accountId || '').trim();
      if (!userId || !accountId) {
        return { status: 400, body: { error: 'userId and accountId are required' } };
      }
      const owned = await prisma.xAccount.findFirst({
        where: { id: accountId, userId },
        select: { id: true, normalPostEnabled: true, isActive: true },
      });
      if (!owned) {
        return { status: 404, body: { error: 'Account not found or unauthorized' } };
      }
      if (!owned.isActive || !owned.normalPostEnabled) {
        return {
          status: 200,
          body: { success: true, synced: false, reason: 'ACCOUNT_DISABLED' },
        };
      }
      const now = new Date();
      const todayJst = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Tokyo' });
      const tomorrowJst = new Date(now.getTime() + 24 * 60 * 60 * 1000).toLocaleDateString(
        'en-CA',
        { timeZone: 'Asia/Tokyo' }
      );
      const todayRes = await coordinateDailySchedule(
        { xAccountId: owned.id, jstDateStringYmd: todayJst, now, recoveryWindowMinutes: 60 },
        prisma
      );
      const tomorrowRes = await coordinateDailySchedule(
        { xAccountId: owned.id, jstDateStringYmd: tomorrowJst, now, recoveryWindowMinutes: 60 },
        prisma
      );
      return {
        status: 200,
        body: { success: true, synced: true, today: todayRes, tomorrow: tomorrowRes },
      };
    }

    case 'x-fetch-url': {
      const url = String(payload.url || '').trim();
      if (!url) return { status: 400, body: { error: 'X (Twitter) 投稿のURLを入力してください。' } };
      let result;
      try {
        result = await fetchXPost(url);
      } catch (err: any) {
        const code = String(err?.code || 'FETCH_ERROR');
        const st =
          code === 'INVALID_DOMAIN' || code === 'INVALID_INPUT' || code === 'INVALID_POST_ID' || code === 'URL_PARSE_ERROR'
            ? 400
            : code === 'POST_NOT_FOUND'
              ? 404
              : 500;
        return {
          status: st,
          body: { success: false, error: err?.message || 'X投稿の取得に失敗しました。', errorCode: code },
        };
      }
      if (!result.success || !result.data) {
        return {
          status: 404,
          body: {
            success: false,
            error: '投稿データの取得に失敗しました。',
          },
        };
      }
      const data = result.data;
      const mediaItemsList = (data.media || []).map((item, idx) => ({
        type: (item.type === 'video' || item.type === 'gif' ? 'video' : 'image') as 'image' | 'video',
        url: item.url,
        previewUrl: item.previewUrl,
        order: idx,
        isGif: item.type === 'gif',
        durationSeconds:
          typeof item.durationMs === 'number' ? Math.ceil(item.durationMs / 1000) : undefined,
      }));
      const mediaUrls = mediaItemsList.map((item) => item.url);
      return {
        status: 200,
        body: {
          success: true,
          providerUsed: result.providerUsed,
          estimatedCostUsd: 0,
          post: {
            text: data.text || '',
            mediaUrl: mediaUrls.join(','),
            mediaUrls,
            mediaItems: mediaItemsList,
            authorName: data.author?.username || '',
            originalUrl: data.canonicalUrl || url,
            postId: data.postId,
            platform: 'x',
          },
        },
      };
    }

    case 'threads-fetch-url': {
      const url = String(payload.url || '').trim();
      if (!url) return { status: 400, body: { error: 'Threads投稿のURLを入力してください。' } };
      let result;
      try {
        result = await fetchThreadsPost(url);
      } catch (err: any) {
        const msg = String(err?.message || 'Threads投稿の取得に失敗しました。');
        const st = msg.startsWith('URL_INVALID') || msg.includes('URL') ? 400 : 422;
        return {
          status: st,
          body: { success: false, error: msg },
        };
      }
      if (!result.success || !result.data) {
        return {
          status: 404,
          body: {
            success: false,
            error: '投稿データの取得に失敗しました。',
          },
        };
      }
      const data = result.data;
      const mediaUrls = data.mediaItems.map((item) => item.url);
      return {
        status: 200,
        body: {
          success: true,
          estimatedCostUsd: 0,
          post: {
            text: data.text || '',
            mediaUrl: mediaUrls.join(','),
            mediaUrls,
            mediaItems: data.mediaItems,
            authorName: data.username.replace(/^@/, ''),
            originalUrl: data.canonicalUrl || data.originalUrl,
            shortcode: data.shortcode,
            fetchedAt: data.fetchedAt,
            platform: 'threads',
          },
        },
      };
    }

    case 'import-post': {
      const userId = String(payload.userId || '').trim();
      const accountId = String(payload.accountId || '').trim();
      const subAction = String(payload.action || 'fetch').trim();
      if (!userId || !accountId) {
        return { status: 400, body: { error: 'userId and accountId are required' } };
      }
      const owned = await prisma.xAccount.findFirst({
        where: { id: accountId, userId },
        select: { id: true },
      });
      if (!owned) {
        return { status: 404, body: { error: 'Account not found or unauthorized' } };
      }

      if (subAction === 'ingest_media') {
        const mediaUrl = String(payload.mediaUrl || '').trim();
        const expectedKind = payload.expectedKind === 'VIDEO' ? 'VIDEO' : 'IMAGE';
        if (!mediaUrl) {
          return { status: 400, body: { error: 'mediaUrl is required' } };
        }
        const ingested = await ingestExternalMediaToStorage({
          mediaUrl,
          expectedKind,
          userId,
          xAccountId: owned.id,
        });
        if (!ingested.success) {
          return {
            status: 400,
            body: {
              success: false,
              error: ingested.errorMessage || 'メディアの取り込みに失敗しました。',
              errorCode: ingested.errorCode,
            },
          };
        }
        clearMediaUsageCacheForUser(userId);
        return { status: 200, body: ingested as unknown as Record<string, unknown> };
      }

      const url = String(payload.url || '').trim();
      const platform =
        payload.platform === 'x' || payload.platform === 'threads' ? payload.platform : 'auto';
      if (!url) {
        return {
          status: 400,
          body: { error: 'X または Threads の投稿URLを入力してください。', errorCode: 'EMPTY_URL' },
        };
      }
      const preview = await fetchImportedPostFree({ url, platform });
      if (!preview.success) {
        return {
          status: 400,
          body: {
            error: preview.errorMessage || '投稿の取得に失敗しました。',
            errorCode: preview.errorCode,
            apiProvider: preview.apiProvider,
            estimatedCostUsd: 0,
          },
        };
      }
      return { status: 200, body: preview as unknown as Record<string, unknown> };
    }

    case 'verify-provider': {
      const userId = String(payload.userId || '').trim();
      const provider = String(payload.provider || '').trim().toUpperCase();
      const accountId = payload.accountId ? String(payload.accountId).trim() : '';
      let rawKey = typeof payload.apiKey === 'string' ? payload.apiKey.trim() : '';

      if (provider !== 'TWITTER_APIS' && provider !== 'TWITTERAPI_IO') {
        return { status: 400, body: { error: 'Invalid external API provider' } };
      }

      let keySource: 'unsaved_input' | 'account' | 'global' = 'unsaved_input';
      if (!rawKey && accountId) {
        const acc = await prisma.xAccount.findFirst({
          where: { id: accountId, userId },
          select: { twitterApisApiKey: true, twitterApiIoApiKey: true },
        });
        const encAcc = provider === 'TWITTER_APIS' ? acc?.twitterApisApiKey : acc?.twitterApiIoApiKey;
        if (encAcc) {
          rawKey = decryptSecret(encAcc);
          keySource = 'account';
        }
      }
      if (!rawKey && userId) {
        const user = await prisma.user.findUnique({
          where: { id: userId },
          select: { globalTwitterApisApiKey: true, globalTwitterApiIoApiKey: true },
        });
        const encGlobal =
          provider === 'TWITTER_APIS'
            ? user?.globalTwitterApisApiKey
            : user?.globalTwitterApiIoApiKey;
        if (encGlobal) {
          rawKey = decryptSecret(encGlobal);
          keySource = 'global';
        }
      }

      if (!rawKey) {
        return {
          status: 400,
          body: { success: false, connected: false, error: 'APIキーが未設定です。' },
        };
      }

      const verifyRes = await verifyExternalApiKeyConnection(provider, rawKey);
      return {
        status: verifyRes.success ? 200 : 400,
        body: {
          ...verifyRes,
          connected: verifyRes.valid,
          keySource,
          hasUnsavedInput: keySource === 'unsaved_input',
        },
      };
    }

    case 'verify-credentials': {
      const { apiKey, apiSecret, accessToken, accessSecret, handle } = payload;
      if (!apiKey || !apiSecret || !accessToken || !accessSecret) {
        return { status: 400, body: { error: '4つのX APIキーすべてが必要です。' } };
      }
      if (!isXDispatchEnabled()) {
        const cleanHandle = handle ? String(handle).replace(/^@/, '').trim() : 'x_user';
        return {
          status: 200,
          body: {
            success: true,
            safeMode: true,
            message: '安全モード（キルスイッチOFF）: 外部X API通信を行わずに安全に検証を完了しました。',
            username: cleanHandle,
          },
        };
      }
      const res = await verifyXCredentials({
        apiKey,
        apiSecret,
        accessToken,
        accessSecret,
        expectedHandle: handle,
      });
      return { status: res.success ? 200 : 400, body: res as unknown as Record<string, unknown> };
    }

    case 'media-usage': {
      const userId = String(payload.userId || '').trim();
      if (!userId) return { status: 400, body: { error: 'userId required' } };
      const usage = await getUserMediaUsageReport({
        userId,
        forceRefresh: Boolean(payload.forceRefresh),
        prisma,
      });
      return { status: 200, body: { success: true, ...usage } };
    }

    case 'test-post': {
      if (!isTestPostDispatchEnabled()) {
        return {
          status: 403,
          body: {
            success: false,
            error: 'テスト送信機能は安全スイッチ（X_TEST_POST_ENABLED=false）により停止中です。',
          },
        };
      }
      return {
        status: 403,
        body: {
          success: false,
          error: '実投稿テストは本番切替後の承認フローからのみ実行可能です。',
        },
      };
    }
  }
}
