import { Client } from "pg";
import fs from "fs";
import path from "path";

function getDirectUrl(): string {
  const envPath = path.resolve(".env.supabase.backup");
  const content = fs.readFileSync(envPath, "utf-8");
  const match = content.match(/DIRECT_URL="([^"]+)"/) || content.match(/DATABASE_URL="([^"]+)"/);
  return match![1];
}

async function check() {
  const client = new Client({
    connectionString: getDirectUrl(),
    ssl: { rejectUnauthorized: false }
  });
  await client.connect();

  const postLogs = await client.query(`SELECT id, "postType", status, "createdAt" FROM "PostLog" ORDER BY "createdAt" DESC;`);
  console.log("PostLogs in Supabase:", postLogs.rows);

  const xAcc = await client.query(`
    SELECT id, handle, "isActive", "autoReplyEnabled", "normalPostEnabled", "lineNotifyToken", "dailyPostCount", "lastPostDate", "updatedAt" 
    FROM "XAccount";
  `);
  console.log("XAccount flags in Supabase:", xAcc.rows[0]);

  const targetAcc = await client.query(`SELECT id, handle, "isActive" FROM "TargetAccount";`);
  console.log("TargetAccount in Supabase count:", targetAcc.rows.length);

  const stocks = await client.query(`SELECT COUNT(*) as count FROM "NormalPostStock";`);
  console.log("NormalPostStock count:", stocks.rows[0].count);

  await client.end();
}

check().catch(console.error);
