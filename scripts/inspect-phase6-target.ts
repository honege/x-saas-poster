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
  const client = new Client({ connectionString: getDirectUrl(), ssl: { rejectUnauthorized: false } });
  await client.connect();

  const res = await client.query(`
    SELECT u.id as "userId", u.email, u.name, u."subscriptionTier", a.id as "accountId", a.handle
    FROM "User" u
    JOIN "XAccount" a ON a."userId" = u.id
    WHERE a.id = '5d53402c-8636-4515-987d-e93d19a38824';
  `);
  console.log("Account and Owner:", res.rows);

  const allAccounts = await client.query(`
    SELECT id, handle, "userId" FROM "XAccount" ORDER BY "createdAt" ASC;
  `);
  console.log("All XAccounts in production:", allAccounts.rows);

  const allUsers = await client.query(`
    SELECT id, email, name, "subscriptionTier" FROM "User";
  `);
  console.log("All Users in production:", allUsers.rows);

  await client.end();
}

main().catch(console.error);
