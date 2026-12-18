import { PrismaClient } from '@prisma/client';
import fs from 'fs';
import path from 'path';

function getDirectUrl(): string {
  const envPath = path.resolve('.env.supabase.backup');
  if (fs.existsSync(envPath)) {
    const content = fs.readFileSync(envPath, 'utf-8');
    const match = content.match(/DIRECT_URL="([^"]+)"/) || content.match(/DATABASE_URL="([^"]+)"/);
    if (match) return match[1];
  }
  const vcheckPath = path.resolve('.env.vcheck');
  if (fs.existsSync(vcheckPath)) {
    const content = fs.readFileSync(vcheckPath, 'utf-8');
    const match = content.match(/DIRECT_URL="?([^"\n\r]+)"?/) || content.match(/DATABASE_URL="?([^"\n\r]+)"?/);
    if (match) return match[1];
  }
  return process.env.DIRECT_URL || process.env.DATABASE_URL || '';
}

async function auditProductionDb() {
  const url = getDirectUrl();
  const prisma = new PrismaClient({ datasources: { db: { url } } });

  try {
    const accounts = await prisma.xAccount.findMany({
      select: {
        id: true,
        handle: true,
        isActive: true,
        normalPostEnabled: true,
        normalPostOrder: true,
        normalPostFluctuation: true,
        createdAt: true,
      },
    });
    console.log('=== REAL PRODUCTION ACCOUNTS ===');
    console.log(JSON.stringify(accounts, null, 2));

    const totalStocks = await prisma.normalPostStock.count();
    const unpostedStocks = await prisma.normalPostStock.count({ where: { isPosted: false } });
    console.log(`=== REAL PRODUCTION STOCKS: Total=${totalStocks}, Unposted=${unpostedStocks} ===`);

    const jobs = await prisma.postJob.groupBy({
      by: ['status', 'jobType'],
      _count: true,
    });
    console.log('=== REAL PRODUCTION JOBS SUMMARY ===');
    console.log(JSON.stringify(jobs, null, 2));
  } catch (err) {
    console.error('Audit failed:', err);
  } finally {
    await prisma.$disconnect();
  }
}

auditProductionDb();
