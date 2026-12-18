import { PrismaClient } from '@prisma/client';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(process.cwd(), '.env.supabase.backup'), override: true });

const prisma = new PrismaClient();

async function main() {
  const now = new Date();
  console.log(`Current Time (UTC): ${now.toISOString()}`);
  console.log(`Current Time (JST): ${new Date(now.getTime() + 9 * 3600 * 1000).toISOString().replace('Z', '+09:00')}`);

  const accounts = await prisma.xAccount.findMany({
    include: {
      postJobs: {
        where: {
          status: 'PENDING',
          scheduledAt: { gte: now },
        },
        orderBy: { scheduledAt: 'asc' },
        take: 3,
        select: {
          id: true,
          jobType: true,
          status: true,
          scheduledAt: true,
          sourceStockId: true,
        },
      },
      normalPostStocks: {
        where: { isPosted: false },
        select: { id: true },
      },
    },
    orderBy: { handle: 'asc' },
  });

  console.log(`\n=== 8 ACCOUNTS UPCOMING RESERVATION AUDIT ===`);
  for (const acc of accounts) {
    let slots: any[] = [];
    try {
      if (acc.scheduleSlots) {
        slots = JSON.parse(acc.scheduleSlots);
      }
    } catch {}

    const slotTypes = slots.map((s) => `${s.time}:${s.postType}(${s.isEnabled ? 'ON' : 'OFF'})`).join(', ');
    const nextJob = acc.postJobs.length > 0 ? acc.postJobs[0] : null;

    let reasonWhyNoJob = '';
    if (!nextJob) {
      if (!acc.normalPostEnabled) {
        reasonWhyNoJob = 'アカウント自動投稿がOFF';
      } else if (slots.length === 0) {
        reasonWhyNoJob = '投稿時間枠が未登録';
      } else if (slots.every((s) => !s.isEnabled)) {
        reasonWhyNoJob = 'すべての投稿枠がOFFに設定されている';
      } else if (slots.every((s) => s.postType.startsWith('QUOTE'))) {
        reasonWhyNoJob = '設定枠が引用投稿（QUOTE_POST）のみで通常投稿枠が未設定';
      } else if (acc.normalPostStocks.length === 0) {
        reasonWhyNoJob = '未投稿ストックが0件（ストック切れ）';
      } else {
        reasonWhyNoJob = '次回のCronまたはスケジュール同期待機中';
      }
    }

    console.log(`--------------------------------------------------`);
    console.log(`Account: ${acc.handle}`);
    console.log(`  ON/OFF: ${acc.normalPostEnabled ? 'ON (有効)' : 'OFF (停止中)'}`);
    console.log(`  Posting Provider: ${acc.postingApiProvider}`);
    console.log(`  Unposted Stocks: ${acc.normalPostStocks.length}件`);
    console.log(`  Configured Slots: [${slotTypes || '未設定'}]`);
    if (nextJob) {
      const scheduledJst = new Date(nextJob.scheduledAt.getTime() + 9 * 3600 * 1000).toISOString().replace('Z', '+09:00');
      console.log(`  Next Job ID: ${nextJob.id}`);
      console.log(`  Next Job Type: ${nextJob.jobType}`);
      console.log(`  Next Job Scheduled (JST): ${scheduledJst}`);
    } else {
      console.log(`  Next Job: なし`);
      console.log(`  Reason: ${reasonWhyNoJob}`);
    }
  }
}

main().catch(console.error).finally(() => prisma.$disconnect());
