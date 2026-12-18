import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import { prisma } from '../src/lib/prisma';

async function main() {
  const sample = await prisma.xAccount.findFirst();
  console.log('ACCOUNT_FIELDS:', Object.keys(sample || {}));
  const sampleLog = await prisma.postLog.findFirst();
  console.log('POSTLOG_FIELDS:', Object.keys(sampleLog || {}));
  const accounts = await prisma.xAccount.findMany({
    select: {
      id: true,
      handle: true,
      normalPostEnabled: true,
      dailyPostCount: true,
      lastPostDate: true,
      postingApiProvider: true,
      twitterApisApiKey: true,
      isActive: true,
      updatedAt: true,
    },
  });
  console.log('CURRENT_PROD_ACCOUNTS:', JSON.stringify(accounts, null, 2));
}

main().finally(() => prisma.$disconnect());
