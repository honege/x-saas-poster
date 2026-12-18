import { Client } from 'pg';
import fs from 'fs';
import path from 'path';

function getDirectUrl(): string {
  const envPath = path.resolve('.env.supabase.backup');
  const content = fs.readFileSync(envPath, 'utf-8');
  const match = content.match(/DIRECT_URL="([^"]+)"/) || content.match(/DATABASE_URL="([^"]+)"/);
  return match![1];
}

async function main() {
  const client = new Client({ connectionString: getDirectUrl(), ssl: { rejectUnauthorized: false } });
  await client.connect();

  const colRes = await client.query(`
    SELECT column_name, data_type, udt_name
    FROM information_schema.columns
    WHERE table_name = 'PostJob' AND column_name = 'scheduledAt';
  `);
  console.log("Column type:", colRes.rows);

  const curRes = await client.query(`SELECT "scheduledAt"::text, "scheduledAt" FROM "PostJob" WHERE id = '7145da04-1b86-40c0-ad37-2c4ffc8640ab'`);
  console.log("Current row:", curRes.rows);

  // Update using ISO string timestamp
  const targetIso = '2026-10-26 10:00:00+00';
  const updRes = await client.query(`
    UPDATE "PostJob"
    SET "scheduledAt" = $1,
        "updatedAt" = NOW()
    WHERE id = '7145da04-1b86-40c0-ad37-2c4ffc8640ab'
    RETURNING id, "scheduledAt"::text, "scheduledAt";
  `, [targetIso]);
  console.log("Updated row:", updRes.rows);

  await client.end();
}

main().catch(console.error);
