import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  console.log('=== [Phase 8-31] Production DB READ-ONLY External API Key Audit ===\n');

  const accounts = await prisma.xAccount.findMany({
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      handle: true,
      isActive: true,
      normalPostEnabled: true,
      postingApiProvider: true,
      twitterApisApiKey: true,
      twitterApiIoApiKey: true,
      updatedAt: true,
    },
  });

  console.log(`Total accounts: ${accounts.length}\n`);

  for (const acc of accounts) {
    const hasTwitterApis = Boolean(acc.twitterApisApiKey && acc.twitterApisApiKey.trim().length > 0);
    const isTwitterApisEncrypted = Boolean(acc.twitterApisApiKey && acc.twitterApisApiKey.startsWith('enc:v1:'));

    const hasTwitterApiIo = Boolean(acc.twitterApiIoApiKey && acc.twitterApiIoApiKey.trim().length > 0);
    const isTwitterApiIoEncrypted = Boolean(acc.twitterApiIoApiKey && acc.twitterApiIoApiKey.startsWith('enc:v1:'));

    const updatedJst = new Date(acc.updatedAt.getTime() + 9 * 3600 * 1000).toISOString().replace('Z', '+09:00');

    console.log(`Account: ${acc.handle} (ID: ${acc.id})`);
    console.log(`  isActive=${acc.isActive}, normalPostEnabled=${acc.normalPostEnabled}, provider=${acc.postingApiProvider}`);
    console.log(`  TwitterAPIs Key  : saved=${hasTwitterApis}, encrypted(enc:v1:)=${isTwitterApisEncrypted}`);
    console.log(`  TwitterAPI.io Key: saved=${hasTwitterApiIo}, encrypted(enc:v1:)=${isTwitterApiIoEncrypted}`);
    console.log(`  updatedAt (JST)  : ${updatedJst}`);
    console.log('');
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
