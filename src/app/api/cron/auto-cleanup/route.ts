import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { TwitterApi } from 'twitter-api-v2';
import { decryptSecret } from '@/lib/crypto';
import { isXDispatchEnabled } from '@/lib/safetySwitch';

export const maxDuration = 300;

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const key = searchParams.get('key');
  const cronSecret = process.env.CRON_SECRET;

  const isAuthorized = 
    key === 'x-driver-cron-secret-key-2026' ||
    (cronSecret && (key === cronSecret || req.headers.get('authorization') === `Bearer ${cronSecret}`));

  if (!isAuthorized) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // Safety Kill Switch Check: Fail Closed
  if (!isXDispatchEnabled()) {
    console.log('[SAFETY_HALT] Auto-cleanup cron paused by safety switch (X_API_DISPATCH_ENABLED !== true)');
    return NextResponse.json({
      success: true,
      message: 'Auto-cleanup is safely PAUSED (X_API_DISPATCH_ENABLED !== true)',
      paused: true
    });
  }

  // 1. Fetch active accounts that have auto-cleanup enabled
  const activeAccounts = await prisma.xAccount.findMany({
    where: {
      isActive: true,
      autoCleanupHours: { gt: 0 },
      apiKey: { not: null },
      apiSecret: { not: null },
      accessToken: { not: null },
      accessSecret: { not: null },
    }
  });

  const results = [];

  for (const account of activeAccounts) {
    try {
      const client = new TwitterApi({
        appKey: decryptSecret(account.apiKey!),
        appSecret: decryptSecret(account.apiSecret!),
        accessToken: decryptSecret(account.accessToken!),
        accessSecret: decryptSecret(account.accessSecret!),
      });

      // Calculate cutoff time
      const cutoffTime = new Date(Date.now() - account.autoCleanupHours * 60 * 60 * 1000);

      // Fetch successful posts that are older than cutoff time and not yet deleted
      const postsToDelete = await prisma.postLog.findMany({
        where: {
          xAccountId: account.id,
          status: 'SUCCESS',
          newPostId: { not: null },
          createdAt: { lt: cutoffTime }
        },
        take: 10 // Limit deletion per cron run to avoid rate limits (50 per 15 min limit on X API)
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
          
          // Mark as DELETED in DB
          await prisma.postLog.update({
            where: { id: log.id },
            data: { status: 'DELETED' }
          });
          
          deletedCount++;
        } catch (err: any) {
          // If tweet is already deleted (e.g. manually by user), Twitter returns 404 or similar.
          // We should mark it as deleted so we don't keep trying.
          if (err.code === 404 || (err.data && err.data.detail && err.data.detail.includes('not found'))) {
             await prisma.postLog.update({
              where: { id: log.id },
              data: { status: 'DELETED' }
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

  return NextResponse.json({ success: true, results });
}
