import { PrismaClient } from '@prisma/client';
import fs from 'fs';
import path from 'path';

function getDirectUrl(): string {
  const envPath = path.resolve('.env.supabase.backup');
  const content = fs.readFileSync(envPath, 'utf-8');
  const match = content.match(/DIRECT_URL="([^"]+)"/) || content.match(/DATABASE_URL="([^"]+)"/);
  return match![1];
}

async function main() {
  const prisma = new PrismaClient({
    datasources: { db: { url: getDirectUrl() } },
  });

  console.log('=== AUDITING POSTJOB, POSTLOG & STOCK VIA PRISMA ===');

  const job = await prisma.postJob.findUnique({
    where: { id: '370035fc-693a-44a7-93be-fa72b9b9a9b7' },
  });
  console.log('1. PostJob:');
  console.log(JSON.stringify(job, null, 2));

  const stock = await prisma.normalPostStock.findUnique({
    where: { id: '343b9b88-48ee-4413-ac56-d8ec9fa15d7a' },
  });
  console.log('\n2. NormalPostStock:');
  console.log(JSON.stringify(stock, null, 2));

  const logs = await prisma.postLog.findMany({
    where: { xAccountId: '5d53402c-8636-4515-987d-e93d19a38824' },
    orderBy: { createdAt: 'desc' },
    take: 5,
  });
  console.log('\n3. Recent PostLogs for @yamadam0001:');
  console.log(JSON.stringify(logs, null, 2));

  await prisma.$disconnect();
}

main().catch(console.error);
