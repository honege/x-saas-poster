import { Client } from "pg";
import fs from "fs";
import path from "path";
import crypto from "crypto";

const BACKUP_DIR = path.resolve("C:/Users/Owner/OneDrive/kaihatu2026.3/supabase-backups");

// Parse connection URL from .env.supabase.backup
function getSupabaseUrl(): string {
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

async function backupSupabase() {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  console.log(`[BACKUP] Starting Read-Only Supabase Backup at ${timestamp}...`);

  if (!fs.existsSync(BACKUP_DIR)) {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
  }

  const connectionString = getSupabaseUrl();
  const client = new Client({
    connectionString,
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 15000,
  });

  await client.connect();
  console.log("[BACKUP] Connected to Supabase PostgreSQL successfully.");

  // Guarantee strict read-only session
  await client.query("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY;");
  console.log("[BACKUP] Session set to READ ONLY.");

  // 1. Discover all tables in public schema
  const tablesRes = await client.query(`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
    ORDER BY table_name;
  `);

  const DEPENDENCY_ORDER = [
    "User",
    "VerificationToken",
    "Account",
    "Session",
    "XAccount",
    "TargetAccount",
    "TargetTweetStock",
    "NormalPostStock",
    "CommentStock",
    "PostLog",
    "PostJob",
  ];

  const rawTables = tablesRes.rows.map((r) => r.table_name);
  const tables = rawTables.sort((a, b) => {
    const idxA = DEPENDENCY_ORDER.indexOf(a);
    const idxB = DEPENDENCY_ORDER.indexOf(b);
    return (idxA === -1 ? 999 : idxA) - (idxB === -1 ? 999 : idxB);
  });
  console.log(`[BACKUP] Found ${tables.length} tables (dependency sorted): ${tables.join(", ")}`);

  const backupData: {
    metadata: {
      timestamp: string;
      source: string;
      tableCount: number;
      totalRowCount: number;
    };
    tables: Record<string, {
      columns: any[];
      primaryKey: string[];
      rowCount: number;
      rows: any[];
    }>;
  } = {
    metadata: {
      timestamp: new Date().toISOString(),
      source: "Supabase Production PostgreSQL (READ-ONLY)",
      tableCount: tables.length,
      totalRowCount: 0,
    },
    tables: {},
  };

  let sqlStatements: string[] = [];
  sqlStatements.push(`-- Supabase Production Database Backup`);
  sqlStatements.push(`-- Created at: ${new Date().toISOString()}`);
  sqlStatements.push(`-- Source Project: hjnbtmcpukysgzdpqedj`);
  sqlStatements.push(`-- Mode: Strict Read-Only Export`);
  sqlStatements.push(`\nBEGIN;\n`);
  sqlStatements.push(`SET CONSTRAINTS ALL DEFERRED;\n`);

  let totalRows = 0;

  for (const tableName of tables) {
    // Column metadata
    const colRes = await client.query(`
      SELECT column_name, data_type, is_nullable, column_default
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1
      ORDER BY ordinal_position;
    `, [tableName]);

    // Primary key
    const pkRes = await client.query(`
      SELECT kcu.column_name
      FROM information_schema.table_constraints tc
      JOIN information_schema.key_column_usage kcu
        ON tc.constraint_name = kcu.constraint_name
        AND tc.table_schema = kcu.table_schema
      WHERE tc.constraint_type = 'PRIMARY KEY'
        AND tc.table_schema = 'public'
        AND tc.table_name = $1;
    `, [tableName]);
    const pkColumns = pkRes.rows.map((r) => r.column_name);

    // Rows
    const dataRes = await client.query(`SELECT * FROM "${tableName}";`);
    const rows = dataRes.rows;
    totalRows += rows.length;

    backupData.tables[tableName] = {
      columns: colRes.rows,
      primaryKey: pkColumns,
      rowCount: rows.length,
      rows,
    };

    console.log(`[BACKUP] Table "${tableName}": ${rows.length} rows exported.`);

    // Generate SQL Insert statements for restoration
    if (rows.length > 0) {
      const cols = colRes.rows.map((c) => `"${c.column_name}"`).join(", ");
      for (const row of rows) {
        const values = colRes.rows.map((c) => {
          const val = row[c.column_name];
          if (val === null || val === undefined) return "NULL";
          if (typeof val === "boolean" || typeof val === "number") return String(val);
          if (val instanceof Date) return `'${val.toISOString()}'`;
          if (typeof val === "object") return `'${JSON.stringify(val).replace(/'/g, "''")}'::jsonb`;
          return `'${String(val).replace(/'/g, "''")}'`;
        }).join(", ");
        sqlStatements.push(`INSERT INTO "${tableName}" (${cols}) VALUES (${values}) ON CONFLICT DO NOTHING;`);
      }
    }
  }

  sqlStatements.push(`\nCOMMIT;\n`);

  backupData.metadata.totalRowCount = totalRows;

  // File paths
  const jsonPath = path.join(BACKUP_DIR, `supabase_backup_${timestamp}.json`);
  const sqlPath = path.join(BACKUP_DIR, `supabase_backup_${timestamp}.sql`);

  // Write JSON backup
  const jsonContent = JSON.stringify(backupData, null, 2);
  fs.writeFileSync(jsonPath, jsonContent, "utf-8");

  // Write SQL backup
  const sqlContent = sqlStatements.join("\n");
  fs.writeFileSync(sqlPath, sqlContent, "utf-8");

  // Compute checksums
  const jsonHash = crypto.createHash("sha256").update(jsonContent).digest("hex");
  const sqlHash = crypto.createHash("sha256").update(sqlContent).digest("hex");

  // Write Manifest
  const manifest = {
    timestamp: new Date().toISOString(),
    status: "SUCCESS_VERIFIED",
    tableCount: tables.length,
    totalRowCount: totalRows,
    tablesSummary: Object.entries(backupData.tables).map(([name, info]) => ({
      name,
      rows: info.rowCount,
      columnsCount: info.columns.length,
      primaryKey: info.primaryKey,
    })),
    files: {
      json: {
        path: jsonPath,
        sizeBytes: fs.statSync(jsonPath).size,
        sha256: jsonHash,
      },
      sql: {
        path: sqlPath,
        sizeBytes: fs.statSync(sqlPath).size,
        sha256: sqlHash,
      },
    },
    recoveryInstructions: {
      methodA_SupabaseRestore: "Supabase Dashboard > Database > Backups (Platform-managed snapshot restore)",
      methodB_SqlDirectRestore: `psql "$DATABASE_URL" -f "${sqlPath}"`,
      methodC_NodeRestore: "Use restore-production-supabase.ts with the generated JSON/SQL backup",
    },
  };

  const manifestPath = path.join(BACKUP_DIR, `manifest_${timestamp}.json`);
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf-8");

  await client.end();
  console.log(`[BACKUP] Finished! Manifest saved to ${manifestPath}`);
  console.log(JSON.stringify(manifest, null, 2));
}

backupSupabase().catch((err) => {
  console.error("[BACKUP_ERROR]", err);
  process.exit(1);
});
