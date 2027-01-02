import { PrismaClient } from '@prisma/client';
import { TwitterApi } from 'twitter-api-v2';
import { prisma as defaultPrisma } from '@/lib/prisma';
import { sendLineNotify } from '@/lib/line';
import { postSelfReply } from '@/lib/twitter';
import { deleteSupabaseMedia } from '@/lib/supabase';
import { decryptSecret } from '@/lib/crypto';
import { isXDispatchEnabled, isBuzzMonitorEnabled } from '@/lib/safetySwitch';

export interface AutoReplyCycleResult {
  success: boolean;
  paused?: boolean;
  idle?: boolean;
  message?: string;
  results: Array<Record<string, unknown>>;
}

/**
 * Shared O(1)-optimized Auto-Reply & Buzz Monitoring Cycle.
 * Used identically by both Next.js `/api/cron/auto-reply` and Xserver One-Shot Node CLI (`scripts/xserver-cli-runner.ts`).
 */
export async function runAutoReplyCycle(
  prisma: PrismaClient = defaultPrisma
): Promise<AutoReplyCycleResult> {
  // Safety switch check: Fail Closed
  if (!isXDispatchEnabled()) {
    console.log('[SAFETY_HALT] Auto-reply execution paused by safety switch (X_API_DISPATCH_ENABLED !== true)');
    return {
      success: true,
      paused: true,
      message: 'Auto-reply and buzz monitoring paused by safety switch (X_API_DISPATCH_ENABLED !== true).',
      results: [],
    };
  }

  // Phase SETTINGS-06: Dedicated fail-closed guard for Part 2 (Buzz Monitor / LINE Notify / Auto Chase-Reply).
  // When false or unset, Part 2 DB queries and ALL X API read/write calls for buzz monitoring are skipped,
  // while Part 1 (CSV-attached self-replies) continues to execute normally.
  const buzzMonitorEnabled = isBuzzMonitorEnabled();

  // Phase 3 O(1) Optimization:
  // Query pending CSV self-replies AND (only when BUZZ_MONITOR_ENABLED=true) buzz-enabled account IDs FIRST.
  // When neither exists (idle state), exit immediately with ZERO XAccount credential reads/decrypts!
  const [allPendingReplies, buzzEnabledAccountIds] = await Promise.all([
    prisma.postLog.findMany({
      where: {
        postType: 'NORMAL_POST',
        status: 'SUCCESS',
        replyPosted: false,
        replyContent: { not: null },
      },
      select: {
        id: true,
        xAccountId: true,
        newPostId: true,
        replyContent: true,
        replyMediaUrls: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'asc' },
      take: 50,
    }),
    buzzMonitorEnabled
      ? prisma.xAccount.findMany({
          where: {
            isActive: true,
            autoReplyEnabled: true,
          },
          select: { id: true },
        })
      : Promise.resolve([] as Array<{ id: string }>),
  ]);

  const targetAccountIdSet = new Set<string>([
    ...allPendingReplies.map((l) => l.xAccountId),
    ...buzzEnabledAccountIds.map((a) => a.id),
  ]);

  if (targetAccountIdSet.size === 0) {
    return { success: true, idle: true, results: [] };
  }

  // Fetch credentials ONLY for accounts that actually have due self-replies or buzz monitoring enabled
  const activeAccounts = await prisma.xAccount.findMany({
    where: {
      id: { in: Array.from(targetAccountIdSet) },
      isActive: true,
      apiKey: { not: null },
      apiSecret: { not: null },
      accessToken: { not: null },
      accessSecret: { not: null },
    },
    select: {
      id: true,
      handle: true,
      apiKey: true,
      apiSecret: true,
      accessToken: true,
      accessSecret: true,
      normalPostReplyDelay: true,
      autoReplyEnabled: true,
      replyThreshold: true,
      selfReplyMode: true,
      lineNotifyToken: true,
      replyTemplate: true,
      replyMediaUrl: true,
    },
  });

  if (activeAccounts.length === 0) {
    return { success: true, idle: true, results: [] };
  }

  const pendingByAccount = new Map<string, typeof allPendingReplies>();
  for (const log of allPendingReplies) {
    const arr = pendingByAccount.get(log.xAccountId) || [];
    arr.push(log);
    pendingByAccount.set(log.xAccountId, arr);
  }

  const results: Array<Record<string, unknown>> = [];

  for (const account of activeAccounts) {
    const delayMinutes = account.normalPostReplyDelay || 5;
    const cutoffMs = Date.now() - delayMinutes * 60 * 1000;
    const pendingReplies = (pendingByAccount.get(account.id) || []).filter(
      (log) => log.createdAt.getTime() < cutoffMs
    );

    if (pendingReplies.length === 0 && (!buzzMonitorEnabled || !account.autoReplyEnabled)) {
      continue;
    }

    try {
      const rawApiKey = decryptSecret(account.apiKey!);
      const rawApiSecret = decryptSecret(account.apiSecret!);
      const rawAccessToken = decryptSecret(account.accessToken!);
      const rawAccessSecret = decryptSecret(account.accessSecret!);

      const client = new TwitterApi({
        appKey: rawApiKey,
        appSecret: rawApiSecret,
        accessToken: rawAccessToken,
        accessSecret: rawAccessSecret,
      });

      // PART 1: CSV AUTO-REPLY AFTER DELAY
      try {
        for (const log of pendingReplies) {
          if (log.newPostId && log.replyContent) {
            try {
              const replyTweet = await postSelfReply(
                rawApiKey,
                rawApiSecret,
                rawAccessToken,
                rawAccessSecret,
                log.newPostId,
                log.replyContent,
                log.replyMediaUrls || undefined
              );

              await prisma.postLog.update({
                where: { id: log.id },
                data: { replyPosted: true },
              });

              await prisma.postLog.create({
                data: {
                  xAccountId: account.id,
                  postType: 'NORMAL_POST_SELF_REPLY',
                  originalPostId: log.newPostId,
                  newPostId: replyTweet.id,
                  status: 'SUCCESS',
                },
              });

              if (log.replyMediaUrls) {
                const urls = log.replyMediaUrls.split(',').map((url) => url.trim());
                for (const url of urls) {
                  await deleteSupabaseMedia(url);
                }
              }

              results.push({
                account: account.handle,
                type: 'CSV_SELF_REPLY',
                status: 'SUCCESS',
                mainTweetId: log.newPostId,
              });
            } catch (err: any) {
              console.error(`Failed to post CSV reply to tweet ${log.newPostId} for ${account.handle}:`, err);
              if (err.code === 403 || err.code === 404) {
                await prisma.postLog.update({
                  where: { id: log.id },
                  data: { replyPosted: true },
                });
              }
            }
          }
        }
      } catch (replyErr: any) {
        console.error(`Error processing CSV delay replies for ${account.handle}:`, replyErr);
      }

      // PART 2: BUZZ DETECTION & NOTIFICATION / AUTO REPLY (Sealed unless BUZZ_MONITOR_ENABLED === "true")
      if (buzzMonitorEnabled && account.autoReplyEnabled) {
        try {
          const me = await client.v2.me();
          if (me.data) {
            const myTimeline = await client.v2.userTimeline(me.data.id, {
              max_results: 10,
              'tweet.fields': ['public_metrics', 'created_at'],
            });

            const tweets = myTimeline.tweets || [];

            for (const tweet of tweets) {
              const likes = tweet.public_metrics?.like_count || 0;

              if (likes >= account.replyThreshold) {
                const alreadyHandled = await prisma.postLog.findFirst({
                  where: {
                    xAccountId: account.id,
                    postType: { in: ['BUZZ_NOTIFICATION', 'BUZZ_AUTO_REPLY'] },
                    originalPostId: tweet.id,
                    status: { in: ['SUCCESS', 'SENT'] },
                  },
                  select: { id: true },
                });

                if (alreadyHandled) continue;

                let actionExecuted = false;
                const mode = account.selfReplyMode || 'NOTIFY_ONLY';

                if ((mode === 'NOTIFY_ONLY' || mode === 'BOTH') && account.lineNotifyToken) {
                  try {
                    const tweetUrl = `https://x.com/${account.handle.replace('@', '')}/status/${tweet.id}`;
                    const notificationMessage = `\n【Xドライバー】バズ検知通知！\nアカウント: ${account.handle}\nいいね数: ${likes} (閾値: ${account.replyThreshold})\nツイート内容:\n${tweet.text.substring(0, 100)}...\n\nURL: ${tweetUrl}\n\nアフィリリンク等を自分でリプライしましょう！`;
                    const sendRes = await sendLineNotify(account.lineNotifyToken, notificationMessage);

                    if (sendRes.status === 'SENT' || sendRes.success) {
                      await prisma.postLog.create({
                        data: {
                          xAccountId: account.id,
                          postType: 'BUZZ_NOTIFICATION',
                          originalPostId: tweet.id,
                          newPostId: sendRes.retryKey,
                          status: 'SENT',
                        },
                      });
                      actionExecuted = true;
                    }
                  } catch (err: any) {
                    console.error(`Failed to send LINE Notify:`, err);
                  }
                }

                if ((mode === 'AUTO_POST' || mode === 'BOTH') && account.replyTemplate) {
                  try {
                    const replyResult = await postSelfReply(
                      rawApiKey,
                      rawApiSecret,
                      rawAccessToken,
                      rawAccessSecret,
                      tweet.id,
                      account.replyTemplate,
                      account.replyMediaUrl || undefined
                    );

                    await prisma.postLog.create({
                      data: {
                        xAccountId: account.id,
                        postType: 'BUZZ_AUTO_REPLY',
                        originalPostId: tweet.id,
                        newPostId: replyResult.id,
                        status: 'SUCCESS',
                        replyPosted: true,
                      },
                    });
                    actionExecuted = true;
                  } catch (err: any) {
                    console.error(`Failed to auto-reply to buzz tweet ${tweet.id}:`, err);
                  }
                }

                if (actionExecuted) {
                  results.push({
                    account: account.handle,
                    type: 'BUZZ_ACTION',
                    mode,
                    status: 'SUCCESS',
                    tweetId: tweet.id,
                  });
                }
              }
            }
          }
        } catch (buzzErr: any) {
          console.error(`Error processing buzz detection for ${account.handle}:`, buzzErr);
        }
      }
    } catch (error: any) {
      console.error(`Error in auto-reply for ${account.handle}:`, error);
      results.push({ account: account.handle, status: 'FAILED', error: error.message });
    }
  }

  return { success: true, results };
}
