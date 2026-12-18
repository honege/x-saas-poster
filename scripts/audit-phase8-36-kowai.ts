import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  console.log('=== [Phase 8-36] @kowai0012 READ-ONLY Audit ===\n');

  const account = await prisma.xAccount.findFirst({
    where: { handle: '@kowai0012' },
    include: {
      user: {
        select: {
          id: true,
          globalTwitterApisApiKey: true,
          globalTwitterApiIoApiKey: true,
        },
      },
    },
  });

  if (!account) {
    console.log('Account @kowai0012 not found.');
    return;
  }

  const [unpostedStockCount, totalStockCount, pendingJobs] = await Promise.all([
    prisma.normalPostStock.count({
      where: { xAccountId: account.id, isPosted: false },
    }),
    prisma.normalPostStock.count({
      where: { xAccountId: account.id },
    }),
    prisma.postJob.findMany({
      where: { xAccountId: account.id, status: 'PENDING' },
      orderBy: { scheduledAt: 'asc' },
      select: {
        id: true,
        jobType: true,
        status: true,
        scheduledAt: true,
      },
    }),
  ]);

  const hasOfficialByok = Boolean(
    account.apiKey && account.apiSecret && account.accessToken && account.accessSecret
  );
  const hasIndividualTwitterApis = Boolean(account.twitterApisApiKey?.trim());
  const hasIndividualTwitterApiIo = Boolean(account.twitterApiIoApiKey?.trim());
  const hasGlobalTwitterApis = Boolean(account.user?.globalTwitterApisApiKey?.trim());
  const hasGlobalTwitterApiIo = Boolean(account.user?.globalTwitterApiIoApiKey?.trim());

  let slotsSummary: string[] = [];
  try {
    if (account.scheduleSlots) {
      const parsed = JSON.parse(account.scheduleSlots);
      if (Array.isArray(parsed)) {
        slotsSummary = parsed.map((s: any) => `${s.time}(${s.postType}, enabled=${s.isEnabled})`);
      }
    }
  } catch {}

  console.log(`Handle               : ${account.handle}`);
  console.log(`Account ID           : ${account.id}`);
  console.log(`isActive             : ${account.isActive}`);
  console.log(`normalPostEnabled    : ${account.normalPostEnabled}`);
  console.log(`postingApiProvider   : ${account.postingApiProvider}`);
  console.log(`normalPostOrder      : ${account.normalPostOrder}`);
  console.log(`normalPostFluctuation: ±${account.normalPostFluctuation}分`);
  console.log(`scheduleSlots        : ${slotsSummary.join(', ') || '(none)'}`);
  console.log(`Stock                : 未投稿 ${unpostedStockCount}件 / 全 ${totalStockCount}件`);
  console.log(`Official OAuth/BYOK  : ${hasOfficialByok ? '登録済み（4キー完備）' : '未完備'}`);
  console.log(`TwitterAPIs Key      : 個別=${hasIndividualTwitterApis ? '登録済み' : '未設定'} / 共通=${hasGlobalTwitterApis ? '登録済み' : '未設定'}`);
  console.log(`TwitterAPI.io Key    : 個別=${hasIndividualTwitterApiIo ? '登録済み' : '未設定'} / 共通=${hasGlobalTwitterApiIo ? '登録済み' : '未設定'}`);
  console.log(`Pending Jobs (${pendingJobs.length})    :`);
  for (const j of pendingJobs) {
    const jst = new Date(j.scheduledAt.getTime() + 9 * 3600 * 1000).toISOString().replace('Z', '+09:00');
    console.log(`  - ${j.id} | ${j.jobType} | ${j.status} | scheduledAt(JST)=${jst}`);
  }
}

main()
  .catch((err) => {
    console.error('Audit error:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
