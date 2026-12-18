import * as dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';

async function inspectEnv(envFile: string) {
  const parsed = dotenv.config({ path: envFile, override: true }).parsed || {};
  const keys = Object.keys(parsed).filter((k) => k.includes('DATABASE') || k.includes('DIRECT') || k.includes('POSTGRES') || k.includes('SUPABASE'));
  console.log(`\n=== ${envFile} ===`);
  console.log('Matching DB env keys:', keys);

  for (const k of keys) {
    const val = (parsed[k] || '').trim();
    try {
      const url = new URL(val);
      console.log(`  ${k}: ${url.protocol}//${url.username.slice(0, 12)}***@${url.hostname}:${url.port}${url.pathname}${url.search}`);
    } catch {
      console.log(`  ${k}: (length=${val.length}, non-URL or starts with: ${val.slice(0, 15)}...)`);
    }
  }

  const dbUrl = (parsed.DATABASE_URL || '').trim();
  if (!dbUrl || !dbUrl.startsWith('postgres')) return;

  const prisma = new PrismaClient({
    datasources: { db: { url: dbUrl } },
  });

  try {
    const tables = await prisma.$queryRawUnsafe<Array<{ table_schema: string; table_name: string }>>(
      `SELECT table_schema, table_name FROM information_schema.tables WHERE table_name IN ('User', 'XAccount') ORDER BY table_schema, table_name;`
    );
    const cols = await prisma.$queryRawUnsafe<Array<{ table_schema: string; column_name: string }>>(
      `SELECT table_schema, column_name FROM information_schema.columns WHERE table_name = 'User' AND column_name IN ('globalTwitterApisApiKey', 'globalTwitterApiIoApiKey') ORDER BY table_schema, column_name;`
    );
    console.log('  Tables (User/XAccount):', tables);
    console.log('  User global key columns:', cols);
  } catch (e: any) {
    console.log(`  Query error: ${e?.message}`);
  } finally {
    await prisma.$disconnect();
  }
}

async function main() {
  await inspectEnv('.env');
  await inspectEnv('.env.local');
  await inspectEnv('.env.supabase.backup');
  await inspectEnv('.env.production.local');
}

main();
