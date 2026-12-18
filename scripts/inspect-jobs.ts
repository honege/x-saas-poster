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

  console.log('=== INSPECTING ALL POSTJOBS FOR @yamadam0001 ===');
  const jobs = await prisma.postJob.findMany({
    where: { xAccountId: '5d53402c-8636-4515-987d-e93d19a38824' },
    orderBy: { createdAt: 'desc' },
  });

  for (const j of jobs) {
    console.log(`\nJob ID: ${j.id}`);
    console.log(`  jobType: ${j.jobType}, status: ${j.status}`);
    console.log(`  scheduledAt (UTC): ${j.scheduledAt.toISOString()}`);
    console.log(`  attempts: ${j.attemptCount} / ${j.maxAttempts}`);
    console.log(`  sourceStockId: ${j.sourceStockId}`);
    console.log(`  idempotencyKey: ${j.idempotencyKey}`);
    console.log(`  errorCode: ${j.errorCode}`);
    console.log(`  errorMessage: ${j.errorMessage}`);
    console.log(`  createdAt: ${j.createdAt.toISOString()}`);
    console.log(`  payload: ${JSON.stringify(j.payload)}`);
  }

  await prisma.$disconnect();
}

main().catch(console.error);
