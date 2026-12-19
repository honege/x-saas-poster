import { PrismaClient } from '@prisma/client';
import { TwitterApi } from 'twitter-api-v2';
import { prisma as defaultPrisma } from '@/lib/prisma';
import { decryptSecret } from '@/lib/crypto';
import { isXDispatchEnabled } from '@/lib/safetySwitch';

export interface AutoCleanupCycleResult {
  success: boolean;
  paused?: boolean;
  message?: string;
  results: Array<Record<string, unknown>>;
}

/**
 * Shared Auto-Cleanup Cycle.
 * Used identically by both Next.js `/api/cron/auto-cleanup` and Xserver One-Shot Node CLI (`scripts/xserver-cli-runner.ts`).
 */
export async function runAutoCleanupCycle(
  prisma: PrismaClient = defaultPrisma
): Promise<AutoCleanupCycleResult> {
  // Safety Kill Switch Check: Fail Closed
  if (!isXDispatchEnabled()) {
    console.log('[SAFETY_HALT] Auto-cleanup paused by safety switch (X_API_DISPATCH_ENABLED !== true)');
    return {
      success: true,
      paused: true,
      message: 'Auto-cleanup is safely PAUSED (X_API_DISPATCH_ENABLED !== true)',
      results: [],
    };
  }

  const activeAccounts = await prisma.xAccount.findMany({
    where: {
      isActive: true,
      autoCleanupHours: { gt: 0 },
      apiKey: { not: null },
      apiSecret: { not: null },
      accessToken: { not: null },
      accessSecret: { not: null },
    },
    select: {
      id: true,
      handle: true,
      autoCleanupHours: true,
      apiKey: true,
      apiSecret: true,
      accessToken: true,
      accessSecret: true,
    },
  });

  const results: Array<Record<string, unknown>> = [];

  for (const account of activeAccounts) {
    try {
      const client = new TwitterApi({
        appKey: decryptSecret(account.apiKey!),
        appSecret: decryptSecret(account.apiSecret!),
        accessToken: decryptSecret(account.accessToken!),
        accessSecret: decryptSecret(account.accessSecret!),
      });

      const cutoffTime = new Date(Date.now() - account.autoCleanupHours * 60 * 60 * 1000);

      const postsToDelete = await prisma.postLog.findMany({
        where: {
          xAccountId: account.id,
          status: 'SUCCESS',
          newPostId: { not: null },
          createdAt: { lt: cutoffTime },
        },
        select: {
          id: true,
          newPostId: true,
        },
        take: 10,
      });

      if (postsToDelete.length === 0) {
        results.push({ account: account.handle, status: 'NO_TWEETS_TO_CLEAN' });
        continue;
      }

      let deletedCount = 0;

      for (const log of postsToDelete) {
        try {
          if (log.newPostId) {
            await client.v2.deleteTweet(log.newPostId);
          }
          await prisma.postLog.update({
            where: { id: log.id },
            data: { status: 'DELETED' },
          });
          deletedCount++;
        } catch (err: any) {
          if (err.code === 404 || (err.data && err.data.detail && err.data.detail.includes('not found'))) {
            await prisma.postLog.update({
              where: { id: log.id },
              data: { status: 'DELETED' },
            });
          } else {
            console.error(`Failed to delete tweet ${log.newPostId} for account ${account.handle}:`, err);
          }
        }
      }

      results.push({ account: account.handle, status: 'SUCCESS', deletedCount });
    } catch (error: any) {
      console.error(`Error processing auto-cleanup for ${account.handle}:`, error);
      results.push({ account: account.handle, status: 'FAILED', error: error.message });
    }
  }

  return { success: true, results };
}
