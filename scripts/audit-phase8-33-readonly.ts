import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  console.log('=== [Phase 8-33] Production 8 Accounts READ-ONLY Integrity Snapshot ===\n');

  const accounts = await prisma.xAccount.findMany({
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      handle: true,
      isActive: true,
      normalPostEnabled: true,
      postingApiProvider: true,
      normalPostOrder: true,
      normalPostFluctuation: true,
      scheduleSlots: true,
      apiKey: true,
      twitterApisApiKey: true,
      twitterApiIoApiKey: true,
      updatedAt: true,
      _count: {
        select: {
          normalPostStocks: true,
          postJobs: true,
          postLogs: true,
        },
      },
    },
  });

  console.log(`Total XAccounts: ${accounts.length}\n`);

  for (const acc of accounts) {
    let slotCount = 0;
    try {
      if (acc.scheduleSlots) {
        const parsed = JSON.parse(acc.scheduleSlots);
        slotCount = Array.isArray(parsed) ? parsed.length : 0;
      }
    } catch {}

    console.log(
      `${acc.handle} | active=${acc.isActive} | autoPost=${acc.normalPostEnabled} | provider=${acc.postingApiProvider} | order=${acc.normalPostOrder} | fluc=±${acc.normalPostFluctuation}m | slots=${slotCount} | byok=${Boolean(acc.apiKey)} | tApis=${Boolean(acc.twitterApisApiKey)}(enc:${Boolean(acc.twitterApisApiKey?.startsWith('enc:v1:'))}) | tIo=${Boolean(acc.twitterApiIoApiKey)} | stocks=${acc._count.normalPostStocks} | jobs=${acc._count.postJobs} | logs=${acc._count.postLogs}`
    );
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
