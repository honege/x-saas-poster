import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import { prisma } from '../src/lib/prisma';

async function main() {
  await prisma.$executeRawUnsafe(`ALTER TABLE public."XAccount" ADD COLUMN IF NOT EXISTS "twitterApiIoApiKey" TEXT;`);
  await prisma.$executeRawUnsafe(`ALTER TABLE public."PostLog" ADD COLUMN IF NOT EXISTS "apiCostUsd" DOUBLE PRECISION;`);
  console.log('ALTER TABLE SUCCESS: columns added.');
  const columns = await prisma.$queryRawUnsafe(`
    SELECT column_name FROM information_schema.columns WHERE table_name='PostLog';
  `);
  console.log('POSTLOG_COLUMNS:', columns);
}

main().catch(console.error).finally(() => prisma.$disconnect());
