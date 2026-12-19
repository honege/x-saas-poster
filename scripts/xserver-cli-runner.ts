/**
 * X-Driver Standalone One-Shot Node.js CLI Runner for Xserver Standard Cron.
 *
 * Reuses 100% of existing TypeScript Worker / Scheduler / Auto-Reply / Buzz Monitor /
 * Video Chunked v2 Upload / Quote Post / LINE Notify / External API Adapters /
 * Atomic Claim / PostLog / Stale Recovery / Phase 3 O(1) Idle Fast-Exit logic.
 *
 * Usage:
 *   node xserver-cli-runner.cjs --mode=worker [--limit=5] [--force-catchup=1]
 *   node xserver-cli-runner.cjs --mode=daily-schedule [--days=2] [--recovery=60]
 *   node xserver-cli-runner.cjs --mode=auto-reply
 *   node xserver-cli-runner.cjs --mode=auto-cleanup
 *   node xserver-cli-runner.cjs --mode=health-check
 *   node xserver-cli-runner.cjs --mode=verify-runtime
 *
 * Safety:
 * - Strictly FAIL-CLOSED: When X_API_DISPATCH_ENABLED !== 'true', all dispatch/schedule/cleanup
 *   modes pause immediately with ZERO external X/LINE calls and ZERO DB mutations.
 * - Never prints plaintext secrets, API keys, OAuth tokens, or BYOK_ENCRYPTION_KEY.
 */

import crypto from 'crypto';
import { PrismaClient } from '@prisma/client';
import { runJobWorkerCycle } from '@/lib/queue/workerService';
import { coordinateAllActiveAccounts, coordinateDailySchedule } from '@/lib/queue/scheduleCoordinator';
import { executeScopedSingleNormalJob } from '@/lib/queue/scopedStockTestExecutor';
import { runAutoReplyCycle } from '@/lib/cron/autoReplyService';
import { runAutoCleanupCycle } from '@/lib/cron/autoCleanupService';
import { dispatchFixedApiAction } from '@/lib/cron/xserverApiActions';
import { isXDispatchEnabled, isScopedStockDispatchEnabled } from '@/lib/safetySwitch';
import { decryptSecret } from '@/lib/crypto';
import { isValidNumericXId } from '@/lib/xMediaUploadV2';

export type CliMode =
  | 'worker'
  | 'daily-schedule'
  | 'auto-reply'
  | 'auto-cleanup'
  | 'health-check'
  | 'verify-runtime'
  | 'api-action';

export interface CliArgs {
  mode: CliMode;
  action?: string;
  limit: number;
  days: number;
  recovery: number;
  forceCatchup: boolean;
}

const VALID_MODES: ReadonlySet<string> = new Set([
  'worker',
  'daily-schedule',
  'auto-reply',
  'auto-cleanup',
  'health-check',
  'verify-runtime',
  'api-action',
]);

export function parseCliArgs(argv: string[]): CliArgs {
  let mode = '';
  let action: string | undefined;
  let limit = 5;
  let days = 2;
  let recovery = 60;
  let forceCatchup = false;

  for (const arg of argv) {
    if (arg.startsWith('--mode=')) {
      mode = arg.slice('--mode='.length).trim();
    } else if (arg.startsWith('--action=')) {
      action = arg.slice('--action='.length).trim();
    } else if (arg.startsWith('--limit=')) {
      const n = parseInt(arg.slice('--limit='.length), 10);
      if (Number.isFinite(n) && n > 0 && n <= 50) limit = n;
    } else if (arg.startsWith('--days=')) {
      const n = parseInt(arg.slice('--days='.length), 10);
      if (Number.isFinite(n) && n > 0 && n <= 7) days = n;
    } else if (arg.startsWith('--recovery=')) {
      const n = parseInt(arg.slice('--recovery='.length), 10);
      if (Number.isFinite(n) && n >= 0 && n <= 360) recovery = n;
    } else if (arg === '--force-catchup=1' || arg === '--force-catchup') {
      forceCatchup = true;
    }
  }

  if (!VALID_MODES.has(mode)) {
    throw new Error(
      `Invalid or missing --mode. Expected one of: ${Array.from(VALID_MODES).join(', ')}`
    );
  }

  return {
    mode: mode as CliMode,
    action,
    limit,
    days,
    recovery,
    forceCatchup,
  };
}

/**
 * Zero-DB runtime verification (works even before MariaDB DB creation).
 */
export function runVerifyRuntime() {
  const t0 = Date.now();
  const key = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update('xdriver-runtime-check', 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const dec = Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');

  const prismaConstructorOk = typeof PrismaClient === 'function';

  return {
    success: dec === 'xdriver-runtime-check' && prismaConstructorOk,
    mode: 'verify-runtime',
    nodeVersion: process.version,
    opensslVersion: process.versions.openssl,
    platform: `${process.platform}-${process.arch}`,
    aes256GcmOk: dec === 'xdriver-runtime-check',
    prismaClientLoaded: prismaConstructorOk,
    dispatchEnabled: isXDispatchEnabled(),
    scopedStockDispatchEnabled: isScopedStockDispatchEnabled(),
    rssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
    elapsedMs: Date.now() - t0,
  };
}

/**
 * Strictly READ-ONLY MariaDB integrity + 37/37 BYOK decryption check.
 * NEVER outputs any plaintext secret or credential.
 */
export async function runHealthCheck(prisma: PrismaClient) {
  const t0 = Date.now();

  const versionRows = await prisma.$queryRawUnsafe<Array<{ v: string }>>(
    'SELECT VERSION() AS v'
  );
  const dbVersion = versionRows[0]?.v ?? 'unknown';

  const [
    userCount,
    accountCount,
    sessionCount,
    verificationTokenCount,
    xAccountCount,
    postJobCount,
    normalPostStockCount,
    commentStockCount,
    targetAccountCount,
    postLogCount,
    targetTweetStockCount,
    pendingJobCount,
    processingJobCount,
    unpostedStockCount,
  ] = await Promise.all([
    prisma.user.count(),
    prisma.account.count(),
    prisma.session.count(),
    prisma.verificationToken.count(),
    prisma.xAccount.count(),
    prisma.postJob.count(),
    prisma.normalPostStock.count(),
    prisma.commentStock.count(),
    prisma.targetAccount.count(),
    prisma.postLog.count(),
    prisma.targetTweetStock.count(),
    prisma.postJob.count({ where: { status: 'PENDING' } }),
    prisma.postJob.count({ where: { status: 'PROCESSING' } }),
    prisma.normalPostStock.count({ where: { isPosted: false } }),
  ]);

  // FK orphan verification (read-only)
  const fkChecks = await prisma.$queryRawUnsafe<
    Array<{ name: string; orphans: bigint | number }>
  >(`
    SELECT 'XAccount->User' AS name, COUNT(*) AS orphans
      FROM \`XAccount\` xa LEFT JOIN \`User\` u ON xa.\`userId\` = u.\`id\` WHERE u.\`id\` IS NULL
    UNION ALL
    SELECT 'NormalPostStock->XAccount', COUNT(*)
      FROM \`NormalPostStock\` s LEFT JOIN \`XAccount\` xa ON s.\`xAccountId\` = xa.\`id\` WHERE xa.\`id\` IS NULL
    UNION ALL
    SELECT 'PostJob->XAccount', COUNT(*)
      FROM \`PostJob\` j LEFT JOIN \`XAccount\` xa ON j.\`xAccountId\` = xa.\`id\` WHERE xa.\`id\` IS NULL
    UNION ALL
    SELECT 'PostLog->XAccount', COUNT(*)
      FROM \`PostLog\` l LEFT JOIN \`XAccount\` xa ON l.\`xAccountId\` = xa.\`id\` WHERE xa.\`id\` IS NULL
    UNION ALL
    SELECT 'TargetAccount->XAccount', COUNT(*)
      FROM \`TargetAccount\` t LEFT JOIN \`XAccount\` xa ON t.\`xAccountId\` = xa.\`id\` WHERE xa.\`id\` IS NULL
  `);

  const fkOrphansTotal = fkChecks.reduce((acc, r) => acc + Number(r.orphans), 0);

  // Idempotency key uniqueness check
  const dupIdempotencyRows = await prisma.$queryRawUnsafe<
    Array<{ dupCount: bigint | number }>
  >(`
    SELECT COUNT(*) AS dupCount FROM (
      SELECT \`idempotencyKey\` FROM \`PostJob\`
      GROUP BY \`idempotencyKey\`
      HAVING COUNT(*) > 1
    ) d
  `);
  const duplicateIdempotencyKeys = Number(dupIdempotencyRows[0]?.dupCount ?? 0);

  // X Post ID numeric precision check (18-19 digit Snowflakes preserved as String)
  const postLogsWithId = await prisma.postLog.findMany({
    where: { newPostId: { not: null } },
    select: { newPostId: true },
  });
  let numericPostIdsChecked = 0;
  let precisionViolations = 0;
  for (const row of postLogsWithId) {
    const id = row.newPostId?.trim();
    if (!id) continue;
    // Skip non-numeric LINE retry keys if any; validate numeric X Snowflakes
    if (/^\d+$/.test(id)) {
      numericPostIdsChecked++;
      if (!isValidNumericXId(id)) {
        precisionViolations++;
      }
    }
  }

  // BYOK encryption verification (NEVER log plaintext)
  let byokTotalEncrypted = 0;
  let byokDecryptOk = 0;
  let byokDecryptFailed = 0;

  const checkEncField = (val: string | null | undefined) => {
    if (!val || !val.startsWith('enc:v1:')) return;
    byokTotalEncrypted++;
    try {
      const plain = decryptSecret(val);
      if (plain && plain.length > 0 && !plain.startsWith('enc:v1:')) {
        byokDecryptOk++;
      } else {
        byokDecryptFailed++;
      }
    } catch {
      byokDecryptFailed++;
    }
  };

  const [usersEnc, xAccountsEnc] = await Promise.all([
    prisma.user.findMany({
      select: {
        globalTwitterApisApiKey: true,
        globalTwitterApiIoApiKey: true,
      },
    }),
    prisma.xAccount.findMany({
      select: {
        apiKey: true,
        apiSecret: true,
        accessToken: true,
        accessSecret: true,
        twitterApisApiKey: true,
        twitterApiIoApiKey: true,
        lineNotifyToken: true,
      },
    }),
  ]);

  for (const u of usersEnc) {
    checkEncField(u.globalTwitterApisApiKey);
    checkEncField(u.globalTwitterApiIoApiKey);
  }
  for (const xa of xAccountsEnc) {
    checkEncField(xa.apiKey);
    checkEncField(xa.apiSecret);
    checkEncField(xa.accessToken);
    checkEncField(xa.accessSecret);
    checkEncField(xa.twitterApisApiKey);
    checkEncField(xa.twitterApiIoApiKey);
    checkEncField(xa.lineNotifyToken);
  }

  const allChecksPassed =
    fkOrphansTotal === 0 &&
    duplicateIdempotencyKeys === 0 &&
    precisionViolations === 0 &&
    byokDecryptFailed === 0;

  return {
    success: allChecksPassed,
    mode: 'health-check',
    dbVersion,
    dispatchEnabled: isXDispatchEnabled(),
    tables: {
      User: userCount,
      Account: accountCount,
      Session: sessionCount,
      VerificationToken: verificationTokenCount,
      XAccount: xAccountCount,
      PostJob: postJobCount,
      NormalPostStock: normalPostStockCount,
      CommentStock: commentStockCount,
      TargetAccount: targetAccountCount,
      PostLog: postLogCount,
      TargetTweetStock: targetTweetStockCount,
    },
    queueState: {
      pendingJobs: pendingJobCount,
      processingJobs: processingJobCount,
      unpostedStocks: unpostedStockCount,
    },
    integrity: {
      fkOrphansTotal,
      duplicateIdempotencyKeys,
      numericPostIdsChecked,
      precisionViolations,
      byokTotalEncrypted,
      byokDecryptOk,
      byokDecryptFailed,
    },
    elapsedMs: Date.now() - t0,
  };
}

export async function runWorkerMode(prisma: PrismaClient, args: CliArgs) {
  // Fail-Closed Safety Switch Check
  if (!isXDispatchEnabled()) {
    if (isScopedStockDispatchEnabled()) {
      const approvalToken = process.env.X_SCOPED_STOCK_APPROVAL_TOKEN?.trim();
      const approvedJobId = process.env.X_SCOPED_STOCK_APPROVED_JOB_ID?.trim();
      const approvedAccountId = process.env.X_SCOPED_STOCK_APPROVED_ACCOUNT_ID?.trim();
      const approvedStockId = process.env.X_SCOPED_STOCK_APPROVED_STOCK_ID?.trim();
      const approvedText = process.env.X_SCOPED_STOCK_APPROVED_TEXT?.trim();

      if (approvalToken && approvedJobId && approvedAccountId && approvedStockId && approvedText) {
        const scopedResult = await executeScopedSingleNormalJob(
          {
            jobId: approvedJobId,
            xAccountId: approvedAccountId,
            sourceStockId: approvedStockId,
            expectedText: approvedText,
            allowScopedDispatch: true,
            approvalToken,
            workerId: `xserver_cli_scoped_${Date.now()}`,
            now: new Date(),
          },
          prisma
        );
        return {
          success: scopedResult.executed,
          mode: 'worker',
          scopedOnly: true,
          data: scopedResult,
        };
      }
    }

    return {
      success: true,
      mode: 'worker',
      paused: true,
      message: 'Worker dispatch is safely PAUSED (X_API_DISPATCH_ENABLED !== true). Zero DB writes, zero X API calls.',
    };
  }

  const workerResult = await runJobWorkerCycle(
    {
      workerId: `xserver_cli_${process.pid}_${Date.now()}`,
      maxJobsToProcess: args.limit,
      timeLimitMs: 45000,
    },
    prisma
  );

  // Background catch-up: throttled to 15-minute boundaries unless --force-catchup=1
  let catchupAccountsScheduled = 0;
  try {
    const now = new Date();
    if (args.forceCatchup || now.getUTCMinutes() % 15 === 0) {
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
        const todayJst = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Tokyo' });
        const tomorrowJst = new Date(now.getTime() + 24 * 60 * 60 * 1000).toLocaleDateString(
          'en-CA',
          { timeZone: 'Asia/Tokyo' }
        );

        for (const acc of accountsNeedingJobs) {
          await coordinateDailySchedule(
            { xAccountId: acc.id, jstDateStringYmd: todayJst, now, recoveryWindowMinutes: 60 },
            prisma
          );
          await coordinateDailySchedule(
            { xAccountId: acc.id, jstDateStringYmd: tomorrowJst, now, recoveryWindowMinutes: 60 },
            prisma
          );
          catchupAccountsScheduled++;
        }
      }
    }
  } catch (catchupErr: any) {
    console.warn('[XSERVER_CLI_WORKER_CATCHUP_WARN]', catchupErr?.message || catchupErr);
  }

  return {
    success: true,
    mode: 'worker',
    paused: false,
    catchupAccountsScheduled,
    data: workerResult,
  };
}

export async function runDailyScheduleMode(prisma: PrismaClient, args: CliArgs) {
  if (!isXDispatchEnabled()) {
    return {
      success: true,
      mode: 'daily-schedule',
      paused: true,
      message: 'Daily schedule generation is safely PAUSED (X_API_DISPATCH_ENABLED !== true).',
    };
  }

  const todayJst = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Tokyo' });
  await prisma.xAccount
    .updateMany({
      where: {
        OR: [{ lastPostDate: { not: todayJst } }, { lastPostDate: null }],
        dailyPostCount: { gt: 0 },
      },
      data: {
        dailyPostCount: 0,
        lastPostDate: todayJst,
      },
    })
    .catch((e) => console.warn('[XSERVER_CLI_DAILY_SCHEDULE] dailyPostCount reset warning:', e));

  const result = await coordinateAllActiveAccounts(
    {
      daysAhead: args.days,
      recoveryWindowMinutes: args.recovery,
    },
    prisma
  );

  return {
    success: true,
    mode: 'daily-schedule',
    paused: false,
    data: result,
  };
}

export async function executeCli(argv: string[], customPrisma?: PrismaClient) {
  const args = parseCliArgs(argv);

  if (args.mode === 'verify-runtime') {
    return runVerifyRuntime();
  }

  // Zero-DB fast-exit when dispatch is disabled for dispatch/schedule/cleanup modes
  if (
    !isXDispatchEnabled() &&
    (args.mode === 'daily-schedule' ||
      args.mode === 'auto-reply' ||
      args.mode === 'auto-cleanup' ||
      (args.mode === 'worker' && !isScopedStockDispatchEnabled()))
  ) {
    return {
      success: true,
      mode: args.mode,
      paused: true,
      zeroDbFastExit: true,
      message: `${args.mode} safely PAUSED (X_API_DISPATCH_ENABLED !== true). Zero DB connection, zero external calls.`,
    };
  }

  const prisma = customPrisma ?? new PrismaClient({ log: ['error'] });
  const shouldDisconnect = !customPrisma;

  try {
    switch (args.mode) {
      case 'worker':
        return await runWorkerMode(prisma, args);
      case 'daily-schedule':
        return await runDailyScheduleMode(prisma, args);
      case 'auto-reply':
        return { mode: 'auto-reply', ...(await runAutoReplyCycle(prisma)) };
      case 'auto-cleanup':
        return { mode: 'auto-cleanup', ...(await runAutoCleanupCycle(prisma)) };
      case 'health-check':
        return await runHealthCheck(prisma);
      case 'api-action': {
        const chunks: Buffer[] = [];
        if (!process.stdin.isTTY) {
          for await (const chunk of process.stdin) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          }
        }
        const rawStdin = Buffer.concat(chunks).toString('utf8').trim();
        const payload = rawStdin ? JSON.parse(rawStdin) : {};
        const actionRes = await dispatchFixedApiAction(args.action || '', payload, prisma);
        return {
          success: actionRes.status >= 200 && actionRes.status < 300,
          mode: 'api-action',
          action: args.action,
          status: actionRes.status,
          body: actionRes.body,
        };
      }
      default:
        throw new Error(`Unsupported mode: ${args.mode}`);
    }
  } finally {
    if (shouldDisconnect) {
      await prisma.$disconnect().catch(() => {});
    }
  }
}

// Direct CLI entrypoint
const isMainModule =
  typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module;

if (isMainModule) {
  executeCli(process.argv.slice(2))
    .then((output) => {
      console.log(JSON.stringify(output));
      process.exit(output.success === false ? 1 : 0);
    })
    .catch((err) => {
      console.error(
        JSON.stringify({
          success: false,
          error: err instanceof Error ? err.message : String(err),
        })
      );
      process.exit(1);
    });
}
