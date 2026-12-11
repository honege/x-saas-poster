/**
 * Global Settings & Bulk Apply Service (Phase 8-33)
 *
 * Security & Integrity Guarantees:
 * - User-scoped global external API keys (AES-256-GCM encrypted, never leaked to client)
 * - No key deletion feature (existing keys retained when empty/omitted/"configured")
 * - Strict ownership verification on all target accountIds before any write
 * - Explicit whitelist of bulk-applicable fields ONLY:
 *     normalPostEnabled, postingApiProvider, normalPostOrder, normalPostFluctuation
 * - Never modifies isActive, scheduleSlots, stocks, PostJobs, BYOK, or individual API keys
 * - Transactional execution for all-or-nothing integrity; never reports partial failure as full success
 */

import { encryptSecret } from '@/lib/crypto';
import type { PostingApiProvider } from '@/lib/apiProviders/pricing';

export const ALLOWED_PROVIDERS: readonly PostingApiProvider[] = [
  'OFFICIAL',
  'TWITTER_APIS',
  'TWITTERAPI_IO',
] as const;

export const ALLOWED_POST_ORDERS = ['SEQUENTIAL', 'RANDOM'] as const;
export type NormalPostOrder = (typeof ALLOWED_POST_ORDERS)[number];

export interface GlobalKeyStatusForClient {
  hasGlobalTwitterApisKey: boolean;
  hasGlobalTwitterApiIoKey: boolean;
}

export function sanitizeGlobalKeysForClient(user?: {
  globalTwitterApisApiKey?: string | null;
  globalTwitterApiIoApiKey?: string | null;
} | null): GlobalKeyStatusForClient {
  return {
    hasGlobalTwitterApisKey: Boolean(
      user?.globalTwitterApisApiKey && user.globalTwitterApisApiKey.trim().length > 0
    ),
    hasGlobalTwitterApiIoKey: Boolean(
      user?.globalTwitterApiIoApiKey && user.globalTwitterApiIoApiKey.trim().length > 0
    ),
  };
}

export interface GlobalKeyUpdateInput {
  twitterApisApiKey?: string;
  twitterApiIoApiKey?: string;
}

export interface PreparedGlobalKeyUpdate {
  data: {
    globalTwitterApisApiKey?: string;
    globalTwitterApiIoApiKey?: string;
  };
  updatedTwitterApis: boolean;
  updatedTwitterApiIo: boolean;
}

/**
 * Prepares AES-256-GCM encrypted global key update payload.
 * Never deletes existing keys (empty / undefined / "configured" are ignored).
 */
export function prepareGlobalKeyUpdateData(
  input: GlobalKeyUpdateInput
): PreparedGlobalKeyUpdate {
  const data: {
    globalTwitterApisApiKey?: string;
    globalTwitterApiIoApiKey?: string;
  } = {};
  let updatedTwitterApis = false;
  let updatedTwitterApiIo = false;

  if (
    typeof input.twitterApisApiKey === 'string' &&
    input.twitterApisApiKey.trim().length > 0 &&
    input.twitterApisApiKey.trim() !== 'configured'
  ) {
    data.globalTwitterApisApiKey = encryptSecret(input.twitterApisApiKey.trim());
    updatedTwitterApis = true;
  }

  if (
    typeof input.twitterApiIoApiKey === 'string' &&
    input.twitterApiIoApiKey.trim().length > 0 &&
    input.twitterApiIoApiKey.trim() !== 'configured'
  ) {
    data.globalTwitterApiIoApiKey = encryptSecret(input.twitterApiIoApiKey.trim());
    updatedTwitterApiIo = true;
  }

  return { data, updatedTwitterApis, updatedTwitterApiIo };
}

export interface BulkApplyFields {
  normalPostEnabled?: boolean;
  postingApiProvider?: PostingApiProvider;
  normalPostOrder?: NormalPostOrder;
  normalPostFluctuation?: number;
}

export interface BulkApplyRequestPayload {
  accountIds: string[];
  fields: BulkApplyFields;
}

export interface BulkApplyAccountResult {
  accountId: string;
  handle: string;
  success: boolean;
  error?: string;
}

export interface BulkApplyResponse {
  success: boolean;
  statusCode: number;
  totalCount: number;
  successCount: number;
  failedCount: number;
  appliedFields: string[];
  newlyEnabledAccountIds?: string[];
  results: BulkApplyAccountResult[];
  error?: string;
}

export interface ValidatedBulkPayload {
  accountIds: string[];
  updateData: {
    normalPostEnabled?: boolean;
    postingApiProvider?: PostingApiProvider;
    normalPostOrder?: NormalPostOrder;
    normalPostFluctuation?: number;
  };
  appliedFields: string[];
}

export function validateBulkApplyPayload(
  raw: any
): { ok: true; value: ValidatedBulkPayload } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'リクエスト内容が不正です。' };
  }

  if (!Array.isArray(raw.accountIds) || raw.accountIds.length === 0) {
    return { ok: false, error: '適用対象のアカウントを1件以上選択してください。' };
  }

  const uniqueAccountIds: string[] = Array.from(
    new Set<string>(
      raw.accountIds
        .filter((id: unknown): id is string => typeof id === 'string' && id.trim().length > 0)
        .map((id: string) => id.trim())
    )
  );

  if (uniqueAccountIds.length === 0) {
    return { ok: false, error: '有効なアカウントIDが指定されていません。' };
  }

  const fields = raw.fields;
  if (!fields || typeof fields !== 'object') {
    return { ok: false, error: '一括適用する設定項目を1つ以上選択してください。' };
  }

  // Strictly build updateData from the 4 whitelisted fields ONLY (never includes isActive, slots, stocks, or API keys).
  const updateData: {
    normalPostEnabled?: boolean;
    postingApiProvider?: PostingApiProvider;
    normalPostOrder?: NormalPostOrder;
    normalPostFluctuation?: number;
  } = {};
  const appliedFields: string[] = [];

  if (fields.normalPostEnabled !== undefined) {
    if (typeof fields.normalPostEnabled !== 'boolean') {
      return { ok: false, error: '自動投稿ON/OFFは true または false で指定してください。' };
    }
    updateData.normalPostEnabled = fields.normalPostEnabled;
    appliedFields.push('normalPostEnabled');
  }

  if (fields.postingApiProvider !== undefined) {
    if (!ALLOWED_PROVIDERS.includes(fields.postingApiProvider)) {
      return { ok: false, error: `無効な投稿APIプロバイダーです: ${String(fields.postingApiProvider)}` };
    }
    updateData.postingApiProvider = fields.postingApiProvider;
    appliedFields.push('postingApiProvider');
  }

  if (fields.normalPostOrder !== undefined) {
    if (!ALLOWED_POST_ORDERS.includes(fields.normalPostOrder)) {
      return { ok: false, error: `無効な投稿順序です: ${String(fields.normalPostOrder)}` };
    }
    updateData.normalPostOrder = fields.normalPostOrder;
    appliedFields.push('normalPostOrder');
  }

  if (fields.normalPostFluctuation !== undefined) {
    const parsed = Number(fields.normalPostFluctuation);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 120) {
      return { ok: false, error: '投稿時刻の揺らぎは 0〜120 の整数（分）で指定してください。' };
    }
    updateData.normalPostFluctuation = parsed;
    appliedFields.push('normalPostFluctuation');
  }

  if (appliedFields.length === 0) {
    return { ok: false, error: '一括適用する設定項目を1つ以上選択してください。' };
  }

  return {
    ok: true,
    value: {
      accountIds: uniqueAccountIds,
      updateData,
      appliedFields,
    },
  };
}

export interface BulkApplyDbClient {
  xAccount: {
    findMany: (args: any) => Promise<Array<{ id: string; handle: string; userId?: string; normalPostEnabled?: boolean }>>;
    update: (args: any) => Promise<any>;
  };
  $transaction: <T>(fn: (tx: { xAccount: { update: (args: any) => Promise<any> } }) => Promise<T>) => Promise<T>;
}

/**
 * Executes bulk settings application for a logged-in user with strict ownership checks
 * and transactional all-or-nothing consistency.
 */
export async function applyBulkSettingsToAccounts(
  db: BulkApplyDbClient,
  userId: string,
  rawPayload: any
): Promise<BulkApplyResponse> {
  const validated = validateBulkApplyPayload(rawPayload);
  if (!validated.ok) {
    return {
      success: false,
      statusCode: 400,
      totalCount: 0,
      successCount: 0,
      failedCount: 0,
      appliedFields: [],
      results: [],
      error: validated.error,
    };
  }

  const { accountIds, updateData, appliedFields } = validated.value;

  // Strict ownership verification: every requested accountId MUST belong to userId
  const ownedAccounts = await db.xAccount.findMany({
    where: {
      id: { in: accountIds },
      userId,
    },
    select: {
      id: true,
      handle: true,
      normalPostEnabled: true,
    },
  });

  if (ownedAccounts.length !== accountIds.length) {
    const ownedSet = new Set(ownedAccounts.map((a) => a.id));
    const unauthorizedIds = accountIds.filter((id) => !ownedSet.has(id));
    return {
      success: false,
      statusCode: 403,
      totalCount: accountIds.length,
      successCount: 0,
      failedCount: accountIds.length,
      appliedFields,
      results: accountIds.map((id) => ({
        accountId: id,
        handle: ownedAccounts.find((a) => a.id === id)?.handle || id,
        success: false,
        error: unauthorizedIds.includes(id)
          ? 'アクセス権限がないか、アカウントが存在しません。'
          : '権限エラーにより全体がロールバックされました。',
      })),
      error: '指定されたアカウントの中にアクセス権限のないアカウントが含まれているため、一括適用を中止しました。',
    };
  }

  // Transactional all-or-nothing update: never triggers schedule regeneration or touches PostJob/Stock
  try {
    const results: BulkApplyAccountResult[] = [];
    await db.$transaction(async (tx) => {
      for (const acc of ownedAccounts) {
        await tx.xAccount.update({
          where: { id: acc.id },
          data: updateData,
        });
        results.push({
          accountId: acc.id,
          handle: acc.handle,
          success: true,
        });
      }
    });

    const newlyEnabledAccountIds =
      updateData.normalPostEnabled === true
        ? ownedAccounts.filter((acc) => acc.normalPostEnabled === false).map((acc) => acc.id)
        : [];

    return {
      success: true,
      statusCode: 200,
      totalCount: ownedAccounts.length,
      successCount: results.length,
      failedCount: 0,
      appliedFields,
      newlyEnabledAccountIds,
      results,
    };
  } catch (err: any) {
    const message = err?.message || 'データベース更新中にエラーが発生しました。';
    return {
      success: false,
      statusCode: 500,
      totalCount: ownedAccounts.length,
      successCount: 0,
      failedCount: ownedAccounts.length,
      appliedFields,
      results: ownedAccounts.map((acc) => ({
        accountId: acc.id,
        handle: acc.handle,
        success: false,
        error: 'トランザクション失敗によりロールバックされました。',
      })),
      error: `一括適用に失敗しました（全件ロールバック済み）: ${message}`,
    };
  }
}
