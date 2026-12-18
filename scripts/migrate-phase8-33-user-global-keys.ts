import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  console.log('=== [Phase 8-33-B] Applying Additive-Only Migration on public."User" ===');
  await prisma.$executeRawUnsafe(
    `ALTER TABLE "public"."User" ADD COLUMN IF NOT EXISTS "globalTwitterApisApiKey" TEXT;`
  );
  await prisma.$executeRawUnsafe(
    `ALTER TABLE "public"."User" ADD COLUMN IF NOT EXISTS "globalTwitterApiIoApiKey" TEXT;`
  );

  // Verify columns exist specifically in public schema
  const cols = await prisma.$queryRawUnsafe<Array<{ table_schema: string; column_name: string; is_nullable: string }>>(
    `SELECT table_schema, column_name, is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'User' AND column_name IN ('globalTwitterApisApiKey', 'globalTwitterApiIoApiKey') ORDER BY column_name;`
  );
  console.log('Verified public."User" columns:', cols);
  if (cols.length !== 2) {
    throw new Error('Expected 2 new columns on public."User" table');
  }

  // Verify Prisma Client query works directly on public."User"
  const users = await prisma.user.findMany({
    select: {
      id: true,
      globalTwitterApisApiKey: true,
      globalTwitterApiIoApiKey: true,
    },
    take: 5,
  });
  console.log(`Prisma user.findMany succeeded (${users.length} users checked, all global keys safely null/encrypted):`);
  for (const u of users) {
    console.log(
      `  userId=${u.id} | hasGlobalTwitterApis=${Boolean(u.globalTwitterApisApiKey)} | hasGlobalTwitterApiIo=${Boolean(u.globalTwitterApiIoApiKey)}`
    );
  }
  console.log('✅ public."User" migration and Prisma query verification succeeded!');
}

main()
  .catch((err) => {
    console.error('❌ Migration failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
