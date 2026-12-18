import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import assert from 'node:assert';
import { PrismaClient } from '@prisma/client';
import { sanitizeGlobalKeysForClient } from '../src/lib/globalSettingsService';

const prisma = new PrismaClient();

async function main() {
  console.log('=== [Phase 8-33-B] Post-Migration READ-ONLY Production DB Verification ===\n');

  // 1. Verify 2 columns exist in public."User" and are nullable TEXT
  const cols = await prisma.$queryRawUnsafe<
    Array<{ table_schema: string; column_name: string; data_type: string; is_nullable: string }>
  >(
    `SELECT table_schema, column_name, data_type, is_nullable
     FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'User'
       AND column_name IN ('globalTwitterApisApiKey', 'globalTwitterApiIoApiKey')
     ORDER BY column_name;`
  );
  console.log('1. public."User" columns:', cols);
  assert.strictEqual(cols.length, 2, 'Both columns must exist in public."User"');
  for (const col of cols) {
    assert.strictEqual(col.is_nullable, 'YES', `${col.column_name} must be nullable`);
  }

  // 2. Verify exact server query used by /dashboard/global-settings & /api/global-settings
  const sampleAccount = await prisma.xAccount.findFirst({
    orderBy: { createdAt: 'asc' },
    select: { id: true, userId: true, handle: true },
  });
  assert(sampleAccount, 'At least one XAccount must exist');

  const [user, xAccounts] = await Promise.all([
    prisma.user.findUnique({
      where: { id: sampleAccount.userId },
      select: {
        globalTwitterApisApiKey: true,
        globalTwitterApiIoApiKey: true,
      },
    }),
    prisma.xAccount.findMany({
      where: { userId: sampleAccount.userId },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        handle: true,
        isActive: true,
        normalPostEnabled: true,
        postingApiProvider: true,
        normalPostOrder: true,
        normalPostFluctuation: true,
        twitterApisApiKey: true,
        twitterApiIoApiKey: true,
      },
    }),
  ]);
  assert(user, 'User must be found');
  const sanitizedGlobal = sanitizeGlobalKeysForClient(user);
  console.log('2. Global settings server query succeeded:', sanitizedGlobal, `accounts=${xAccounts.length}`);

  // 3. Verify exact server query used by /dashboard/settings/[accountId]
  const [indAccount, indUserKeys, unposted, total] = await Promise.all([
    prisma.xAccount.findFirst({
      where: { id: sampleAccount.id, userId: sampleAccount.userId },
    }),
    prisma.user.findUnique({
      where: { id: sampleAccount.userId },
      select: { globalTwitterApisApiKey: true, globalTwitterApiIoApiKey: true },
    }),
    prisma.normalPostStock.count({ where: { xAccountId: sampleAccount.id, isPosted: false } }),
    prisma.normalPostStock.count({ where: { xAccountId: sampleAccount.id } }),
  ]);
  assert(indAccount && indUserKeys, 'Individual settings server query must succeed');
  console.log(`3. Individual settings server query succeeded for ${indAccount.handle} (stock: ${unposted}/${total})`);

  // 4. Verify all 8 production accounts invariant
  const allAccounts = await prisma.xAccount.findMany({
    orderBy: { createdAt: 'asc' },
    select: {
      handle: true,
      isActive: true,
      normalPostEnabled: true,
      postingApiProvider: true,
      normalPostOrder: true,
      normalPostFluctuation: true,
      twitterApisApiKey: true,
      twitterApiIoApiKey: true,
    },
  });
  assert.strictEqual(allAccounts.length, 8, 'Exactly 8 production accounts must exist');
  console.log('\n4. Production 8 accounts invariant check:');
  for (const acc of allAccounts) {
    console.log(
      `   ${acc.handle} | active=${acc.isActive} | autoPost=${acc.normalPostEnabled} | provider=${acc.postingApiProvider} | order=${acc.normalPostOrder} | fluc=±${acc.normalPostFluctuation}m | tApis=${Boolean(acc.twitterApisApiKey)} | tIo=${Boolean(acc.twitterApiIoApiKey)}`
    );
  }
  console.log('\n✅ ALL POST-MIGRATION READ-ONLY VERIFICATIONS PASSED!');
}

main()
  .catch((err) => {
    console.error('❌ Verification failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
