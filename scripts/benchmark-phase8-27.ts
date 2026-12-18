import { PrismaClient } from '@prisma/client';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(process.cwd(), '.env.supabase.backup'), override: true });

const prisma = new PrismaClient();

async function main() {
  console.log('=== BASELINE BENCHMARK PHASE 8-27 ===');

  // 1. Stock page full query vs lean query
  const t0 = performance.now();
  const accFull = await prisma.xAccount.findUnique({
    where: { id: '8bdb8ad0-8eed-44ba-b8c9-042615e5608c' },
    include: { normalPostStocks: { orderBy: { createdAt: 'desc' } } }
  });
  const t1 = performance.now();
  console.log(`Stock Page Full Fetch (items: ${accFull?.normalPostStocks?.length}): ${(t1 - t0).toFixed(2)} ms`);

  const t2 = performance.now();
  const accLean = await prisma.xAccount.findUnique({
    where: { id: '8bdb8ad0-8eed-44ba-b8c9-042615e5608c' },
    select: { id: true, handle: true, userId: true, normalPostEnabled: true }
  });
  const t3 = performance.now();
  console.log(`Stock Page Lean Fetch: ${(t3 - t2).toFixed(2)} ms`);

  // 2. Account summary & metadata query
  const t4 = performance.now();
  const summary = await prisma.xAccount.findUnique({
    where: { id: '8bdb8ad0-8eed-44ba-b8c9-042615e5608c' },
    select: {
      id: true,
      handle: true,
      normalPostEnabled: true,
      normalPostOrder: true,
      normalPostFluctuation: true,
      postingApiProvider: true,
      dailyApiLimit: true,
      dailyPostCount: true,
    }
  });
  const t5 = performance.now();
  console.log(`Account Summary Fetch: ${(t5 - t4).toFixed(2)} ms`);

  // 3. All 8 accounts overview query
  const t6 = performance.now();
  const allAccounts = await prisma.xAccount.findMany({
    select: {
      id: true,
      handle: true,
      normalPostEnabled: true,
      postingApiProvider: true,
    }
  });
  const t7 = performance.now();
  console.log(`All 8 accounts fetch (${allAccounts.length} accounts): ${(t7 - t6).toFixed(2)} ms`);

  await prisma.$disconnect();
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
