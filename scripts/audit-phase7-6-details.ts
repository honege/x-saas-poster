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
  const prisma = new PrismaClient({ datasources: { db: { url: getDirectUrl() } } });

  const job = await prisma.postJob.findUnique({
    where: { id: '1d678949-71f6-4117-845e-a901a5e26ea4' },
  });

  const logs = await prisma.postLog.findMany({
    where: { xAccountId: '5d53402c-8636-4515-987d-e93d19a38824' },
    orderBy: { createdAt: 'desc' },
    take: 5,
  });

  const target = await prisma.targetAccount.findUnique({
    where: { id: 'a7436d34-816c-47a8-a1a3-5250d548f1e7' },
  });

  console.log('=== TARGET ACCOUNT ===');
  console.log(JSON.stringify(target, null, 2));

  console.log('\n=== POST JOB ===');
  console.log(JSON.stringify(job, null, 2));

  console.log('\n=== RECENT POST LOGS ===');
  console.log(JSON.stringify(logs, null, 2));

  await prisma.$disconnect();
}

main().catch(console.error);
