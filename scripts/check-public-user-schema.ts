import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  const sp = await prisma.$queryRawUnsafe<Array<{ search_path: string }>>(`SHOW search_path;`);
  console.log('Current search_path:', sp);

  const pubUserCols = await prisma.$queryRawUnsafe<Array<{ column_name: string; is_nullable: string; data_type: string }>>(
    `SELECT column_name, is_nullable, data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'User' ORDER BY ordinal_position;`
  );
  console.log('\npublic."User" columns:');
  for (const c of pubUserCols) {
    console.log(`  - ${c.column_name} (${c.data_type}, nullable=${c.is_nullable})`);
  }

  const pubTables = await prisma.$queryRawUnsafe<Array<{ table_name: string }>>(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = '_prisma_migrations';`
  );
  if (pubTables.length > 0) {
    const migs = await prisma.$queryRawUnsafe<Array<{ migration_name: string; finished_at: Date | null }>>(
      `SELECT migration_name, finished_at FROM "public"."_prisma_migrations" ORDER BY started_at DESC LIMIT 10;`
    );
    console.log('\nRecent public._prisma_migrations:', migs);
  } else {
    console.log('\nNo public._prisma_migrations table found.');
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
