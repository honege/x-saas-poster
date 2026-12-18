import { Client } from "pg";
import fs from "fs";
import path from "path";

function getDirectUrl(): string {
  const envPath = path.resolve(".env.supabase.backup");
  const content = fs.readFileSync(envPath, "utf-8");
  const match = content.match(/DIRECT_URL="([^"]+)"/) || content.match(/DATABASE_URL="([^"]+)"/);
  return match![1];
}

async function main() {
  const directUrl = getDirectUrl();
  const client = new Client({ connectionString: directUrl, ssl: { rejectUnauthorized: false } });
  await client.connect();
  const res = await client.query(`
    SELECT id, 
           "scheduledAt"::text as scheduled_at_text, 
           "scheduledAt", 
           "updatedAt"::text as updated_at_text
    FROM "PostJob" 
    WHERE id = '370035fc-693a-44a7-93be-fa72b9b9a9b7';
  `);
  console.log("pg raw output:", res.rows);
  await client.end();

  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient({ datasources: { db: { url: directUrl } } });
  const prismaJob = await prisma.postJob.findUnique({ where: { id: '370035fc-693a-44a7-93be-fa72b9b9a9b7' } });
  console.log("Prisma job scheduledAt ISO:", prismaJob?.scheduledAt.toISOString());
  console.log("Prisma job scheduledAt JST:", new Date(prismaJob!.scheduledAt.getTime() + 9 * 3600 * 1000).toISOString().replace("Z", "+09:00"));
  await prisma.$disconnect();
}

main().catch(console.error);
