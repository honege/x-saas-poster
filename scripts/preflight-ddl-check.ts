import { Client } from "pg";
import fs from "fs";
import path from "path";

const BACKUP_DIR = path.resolve("C:/Users/Owner/OneDrive/kaihatu2026.3/supabase-backups");

function getDirectUrl(): string {
  const envPath = path.resolve(".env.supabase.backup");
  if (!fs.existsSync(envPath)) {
    throw new Error(".env.supabase.backup does not exist");
  }
  const content = fs.readFileSync(envPath, "utf-8");
  const match = content.match(/DIRECT_URL="([^"]+)"/) || content.match(/DATABASE_URL="([^"]+)"/);
  if (!match) {
    throw new Error("Neither DIRECT_URL nor DATABASE_URL found in .env.supabase.backup");
  }
  return match[1];
}

async function runPreflightCheck() {
  console.log("================================================================================");
  console.log("[PREFLIGHT] X-Driver Production Supabase Pre-DDL Inspection");
  console.log("================================================================================");

  // 1. Check backup existence
  const jsonFiles = fs.readdirSync(BACKUP_DIR).filter((f) => f.startsWith("supabase_backup_") && f.endsWith(".json"));
  const sqlFiles = fs.readdirSync(BACKUP_DIR).filter((f) => f.startsWith("supabase_backup_") && f.endsWith(".sql"));
  const manifestFiles = fs.readdirSync(BACKUP_DIR).filter((f) => f.startsWith("manifest_") && f.endsWith(".json"));

  if (jsonFiles.length === 0 || sqlFiles.length === 0 || manifestFiles.length === 0) {
    throw new Error("[PREFLIGHT ABORT] No backup files found in " + BACKUP_DIR);
  }
  console.log(`✔ Verified backup files exist: ${jsonFiles.length} JSON, ${sqlFiles.length} SQL, ${manifestFiles.length} manifests`);

  // 2. Connect to Supabase using DIRECT_URL with READ ONLY session
  const directUrl = getDirectUrl();
  const parsed = new URL(directUrl.replace(/^postgresql:\/\//, "http://"));
  console.log(`[PREFLIGHT] Connecting to Supabase Host: ${parsed.hostname}, Port: ${parsed.port}, DB: ${parsed.pathname.slice(1)}...`);

  const client = new Client({
    connectionString: directUrl,
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 15000,
  });

  await client.connect();
  console.log("✔ Connected to Supabase DB successfully.");

  await client.query("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY;");
  console.log("✔ Session set to TRANSACTION READ ONLY.");

  // 3. Inspect target database identity
  const dbIdentRes = await client.query(`
    SELECT current_database() as db, current_user as usr, version() as ver;
  `);
  console.log(`✔ DB Identity: Database=${dbIdentRes.rows[0].db}, User=${dbIdentRes.rows[0].usr}`);
  console.log(`✔ Version: ${dbIdentRes.rows[0].ver.split(" on ")[0]}`);

  // 4. Inspect current tables in public schema
  const tablesRes = await client.query(`
    SELECT table_name 
    FROM information_schema.tables 
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
    ORDER BY table_name;
  `);
  const tables = tablesRes.rows.map((r) => r.table_name);
  console.log(`✔ Current tables (${tables.length}):`, tables.join(", "));

  // 5. Inspect PostJob table existence
  const postJobExists = tables.includes("PostJob");
  console.log(`✔ PostJob table exists? ${postJobExists} (Expected: false)`);
  if (postJobExists) {
    throw new Error("[PREFLIGHT ABORT] PostJob table already exists!");
  }

  // 6. Inspect XAccount columns
  const xAccountColsRes = await client.query(`
    SELECT column_name 
    FROM information_schema.columns 
    WHERE table_schema = 'public' AND table_name = 'XAccount';
  `);
  const xAccountCols = xAccountColsRes.rows.map((r) => r.column_name);
  const scheduleSlotsExists = xAccountCols.includes("scheduleSlots");
  console.log(`✔ XAccount.scheduleSlots exists? ${scheduleSlotsExists} (Expected: false)`);
  if (scheduleSlotsExists) {
    throw new Error("[PREFLIGHT ABORT] XAccount.scheduleSlots already exists!");
  }

  // 7. Inspect TargetAccount columns
  const targetColsRes = await client.query(`
    SELECT column_name 
    FROM information_schema.columns 
    WHERE table_schema = 'public' AND table_name = 'TargetAccount';
  `);
  const targetCols = targetColsRes.rows.map((r) => r.column_name);
  const xUserIdExists = targetCols.includes("xUserId");
  console.log(`✔ TargetAccount.xUserId exists? ${xUserIdExists} (Expected: false)`);
  if (xUserIdExists) {
    throw new Error("[PREFLIGHT ABORT] TargetAccount.xUserId already exists!");
  }

  // 8. Inspect Enums
  const enumRes = await client.query(`
    SELECT typname FROM pg_type WHERE typname IN ('JobType', 'JobStatus');
  `);
  const existingEnums = enumRes.rows.map((r) => r.typname);
  console.log(`✔ Existing Enums: [${existingEnums.join(", ")}] (Expected: empty)`);

  // 9. Inspect Prisma Migration table
  const prismaMigrationRes = await client.query(`
    SELECT table_name FROM information_schema.tables 
    WHERE table_schema = 'public' AND table_name = '_prisma_migrations';
  `);
  const hasPrismaMigrations = prismaMigrationRes.rows.length > 0;
  console.log(`✔ _prisma_migrations table exists? ${hasPrismaMigrations}`);
  if (hasPrismaMigrations) {
    const migRows = await client.query(`SELECT migration_name, finished_at FROM "_prisma_migrations" ORDER BY started_at;`);
    console.log(`✔ Existing migrations count: ${migRows.rows.length}`);
    for (const m of migRows.rows) {
      console.log(`   - ${m.migration_name} (finished: ${m.finished_at})`);
    }
  }

  // 10. Inspect row counts and data integrity
  const userCountRes = await client.query(`SELECT COUNT(*) as count FROM "User";`);
  const xAccCountRes = await client.query(`SELECT COUNT(*) as count FROM "XAccount";`);
  const postLogCountRes = await client.query(`SELECT COUNT(*) as count FROM "PostLog";`);

  const userCount = Number(userCountRes.rows[0].count);
  const xAccCount = Number(xAccCountRes.rows[0].count);
  const postLogCount = Number(postLogCountRes.rows[0].count);

  console.log(`✔ Data verification: User=${userCount} (Expected: 1), XAccount=${xAccCount} (Expected: 1), PostLog=${postLogCount} (Expected: 2)`);
  if (userCount !== 1 || xAccCount !== 1 || postLogCount !== 2) {
    throw new Error(`[PREFLIGHT ABORT] Row count mismatch! User=${userCount}, XAccount=${xAccCount}, PostLog=${postLogCount}`);
  }

  // 11. Check XAccount details without logging secrets
  const xAccDetailRes = await client.query(`
    SELECT "id", "handle", "isActive", 
           ("apiKey" IS NOT NULL) as has_api_key,
           ("apiKey" LIKE 'enc:v1:%') as is_encrypted
    FROM "XAccount";
  `);
  const acc = xAccDetailRes.rows[0];
  console.log(`✔ Target XAccount: ID=${acc.id}, Handle=${acc.handle}, Active=${acc.isActive}`);
  console.log(`✔ API Key present: ${acc.has_api_key}, Already encrypted: ${acc.is_encrypted} (Expected: true, false)`);

  if (!acc.has_api_key) {
    throw new Error("[PREFLIGHT ABORT] XAccount API key is missing!");
  }
  if (acc.is_encrypted) {
    throw new Error("[PREFLIGHT ABORT] XAccount API key is already encrypted!");
  }

  await client.end();
  console.log("================================================================================");
  console.log("✔ PREFLIGHT CHECK PASSED 100%. Safe to apply DDL migration.");
  console.log("================================================================================");
}

runPreflightCheck().catch((err) => {
  console.error("✖ PREFLIGHT FAILED:", err);
  process.exit(1);
});
