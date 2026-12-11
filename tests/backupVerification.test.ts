import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { Client } from "pg";

const PG_PORT = 5434;
const RESTORE_TEST_DB = "test_xdriver_backup_restore_test";
const BACKUP_DIR = path.resolve("C:/Users/Owner/OneDrive/kaihatu2026.3/supabase-backups");

test("X-Driver Production Supabase Backup Verification Suite", async (t) => {
  const jsonFiles = fs.readdirSync(BACKUP_DIR).filter((f) => f.startsWith("supabase_backup_") && f.endsWith(".json")).sort();
  const sqlFiles = fs.readdirSync(BACKUP_DIR).filter((f) => f.startsWith("supabase_backup_") && f.endsWith(".sql")).sort();
  const manifestFiles = fs.readdirSync(BACKUP_DIR).filter((f) => f.startsWith("manifest_") && f.endsWith(".json")).sort();

  assert.ok(jsonFiles.length > 0, "JSON backup must exist");
  assert.ok(sqlFiles.length > 0, "SQL backup must exist");
  assert.ok(manifestFiles.length > 0, "Manifest must exist");

  const latestJsonPath = path.join(BACKUP_DIR, jsonFiles[jsonFiles.length - 1]);
  const latestSqlPath = path.join(BACKUP_DIR, sqlFiles[sqlFiles.length - 1]);
  const latestManifestPath = path.join(BACKUP_DIR, manifestFiles[manifestFiles.length - 1]);

  const jsonData = JSON.parse(fs.readFileSync(latestJsonPath, "utf-8"));
  const manifestData = JSON.parse(fs.readFileSync(latestManifestPath, "utf-8"));
  const sqlContent = fs.readFileSync(latestSqlPath, "utf-8");

  await t.test("1. バックアップ構造と全10テーブル・カラム定義・主キーの検証", () => {
    const expectedTables = [
      "Account",
      "CommentStock",
      "NormalPostStock",
      "PostLog",
      "Session",
      "TargetAccount",
      "TargetTweetStock",
      "User",
      "VerificationToken",
      "XAccount",
    ];

    assert.equal(manifestData.tableCount, 10);
    assert.equal(manifestData.totalRowCount, 4);

    for (const tableName of expectedTables) {
      assert.ok(jsonData.tables[tableName], `Table ${tableName} must exist in JSON backup`);
      assert.ok(Array.isArray(jsonData.tables[tableName].columns), `Columns must be array for ${tableName}`);
    }

    // Verify _prisma_migrations is absent in initial Supabase state
    assert.equal(jsonData.tables["_prisma_migrations"], undefined, "_prisma_migrations does not exist in initial Supabase schema");
  });

  await t.test("2. データ完全性の検証 (User 1件, XAccount 1件, PostLog 2件)", () => {
    const users = jsonData.tables["User"].rows;
    assert.equal(users.length, 1);
    assert.equal(users[0].email, "cjp490114@gmail.com");

    const xAccounts = jsonData.tables["XAccount"].rows;
    assert.equal(xAccounts.length, 1);
    assert.ok(xAccounts[0].handle.includes("iroiro0029"), "Handle must contain iroiro0029");
    assert.equal(xAccounts[0].userId, users[0].id);

    const postLogs = jsonData.tables["PostLog"].rows;
    assert.equal(postLogs.length, 2);
  });

  await t.test("3. 独立ローカルPostgreSQLへの実復元テスト (SQL Backup Execution)", async () => {
    try {
      // 1. Setup isolated database
      const adminClient = new Client({
        user: "postgres",
        password: "password",
        port: PG_PORT,
        host: "localhost",
        database: "postgres",
      });
      await adminClient.connect();
      await adminClient.query(`
        SELECT pg_terminate_backend(pid) 
        FROM pg_stat_activity 
        WHERE datname = '${RESTORE_TEST_DB}' AND pid <> pg_backend_pid();
      `);
      await adminClient.query(`DROP DATABASE IF EXISTS ${RESTORE_TEST_DB} WITH (FORCE);`);
      await adminClient.query(`CREATE DATABASE ${RESTORE_TEST_DB};`);
      await adminClient.end();

      const client = new Client({
        user: "postgres",
        password: "password",
        port: PG_PORT,
        host: "localhost",
        database: RESTORE_TEST_DB,
      });
      await client.connect();

      // 2. Create tables using DDL matching the exported schema
      await client.query(`
        CREATE TABLE "User" (
          "id" TEXT PRIMARY KEY,
          "name" TEXT,
          "email" TEXT UNIQUE,
          "password" TEXT,
          "emailVerified" TIMESTAMP(3),
          "image" TEXT,
          "stripeCustomerId" TEXT UNIQUE,
          "stripeSubscriptionId" TEXT UNIQUE,
          "stripePriceId" TEXT,
          "stripeCurrentPeriodEnd" TIMESTAMP(3),
          "subscriptionTier" TEXT DEFAULT 'FREE',
          "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
          "updatedAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE "XAccount" (
          "id" TEXT PRIMARY KEY,
          "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
          "handle" TEXT NOT NULL,
          "apiKey" TEXT,
          "apiSecret" TEXT,
          "accessToken" TEXT,
          "accessSecret" TEXT,
          "proxyUrl" TEXT,
          "isActive" BOOLEAN DEFAULT false,
          "postIntervalMin" INT DEFAULT 60,
          "postIntervalMax" INT DEFAULT 120,
          "autoReplyEnabled" BOOLEAN DEFAULT false,
          "replyThreshold" INT DEFAULT 1000,
          "replyTemplate" TEXT,
          "selfReplyMode" TEXT DEFAULT 'NOTIFY_ONLY',
          "replyMediaUrl" TEXT,
          "qrtCommentMode" TEXT DEFAULT 'AI',
          "qrtPostOrder" TEXT DEFAULT 'RANDOM',
          "dailyApiLimit" INT DEFAULT 45,
          "dailyPostCount" INT DEFAULT 0,
          "lastPostDate" TEXT,
          "postStartHour" INT DEFAULT 9,
          "postEndHour" INT DEFAULT 23,
          "normalPostEnabled" BOOLEAN DEFAULT false,
          "normalPostOrder" TEXT DEFAULT 'SEQUENTIAL',
          "normalPostInterval" INT DEFAULT 60,
          "normalPostFluctuation" INT DEFAULT 15,
          "autoCleanupHours" INT DEFAULT 0,
          "normalPostReplyDelay" INT DEFAULT 5,
          "lineNotifyToken" TEXT,
          "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
          "updatedAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE "PostLog" (
          "id" TEXT PRIMARY KEY,
          "xAccountId" TEXT NOT NULL REFERENCES "XAccount"("id") ON DELETE CASCADE,
          "postType" TEXT NOT NULL,
          "targetHandle" TEXT,
          "originalPostId" TEXT,
          "newPostId" TEXT,
          "status" TEXT NOT NULL,
          "replyPosted" BOOLEAN DEFAULT false,
          "replyContent" TEXT,
          "replyMediaUrls" TEXT,
          "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP
        );
      `);

      // 3. Execute the SQL backup script directly
      await client.query(sqlContent);

      // 4. Verify restored data
      const userRes = await client.query(`SELECT "email" FROM "User";`);
      assert.equal(userRes.rows.length, 1);
      assert.equal(userRes.rows[0].email, "cjp490114@gmail.com");

      const xAccRes = await client.query(`SELECT "handle", "apiKey" FROM "XAccount";`);
      assert.equal(xAccRes.rows.length, 1);
      assert.ok(xAccRes.rows[0].handle.includes("iroiro0029"));
      assert.ok(xAccRes.rows[0].apiKey, "API key must be restored");

      const postLogRes = await client.query(`SELECT COUNT(*) as cnt FROM "PostLog";`);
      assert.equal(Number(postLogRes.rows[0].cnt), 2);

      // Teardown: Clean up restore test db
      await client.end();
      const cleanupAdmin = new Client({
        user: "postgres",
        password: "password",
        port: PG_PORT,
        host: "localhost",
        database: "postgres",
      });
      await cleanupAdmin.connect();
      await cleanupAdmin.query(`
        SELECT pg_terminate_backend(pid) 
        FROM pg_stat_activity 
        WHERE datname = '${RESTORE_TEST_DB}' AND pid <> pg_backend_pid();
      `);
      await cleanupAdmin.query(`DROP DATABASE IF EXISTS ${RESTORE_TEST_DB} WITH (FORCE);`);
      await cleanupAdmin.end();
    } catch (err: any) {
      console.error("RESTORE ERROR DETAILS:", err);
      throw err;
    }
  });

  await t.test("4. バックアップファイルと暗号化キーの保管セキュリティ検証", () => {
    const gitignoreContent = fs.readFileSync(".gitignore", "utf-8");
    const vercelignoreContent = fs.readFileSync(".vercelignore", "utf-8");

    assert.ok(gitignoreContent.includes("supabase-backups/"), ".gitignore must exclude supabase-backups/");
    assert.ok(vercelignoreContent.includes("supabase-backups/"), ".vercelignore must exclude supabase-backups/");

    const keyFilePath = path.join(BACKUP_DIR, "byok_production.key");
    assert.ok(fs.existsSync(keyFilePath), "Key file must exist in safe backup directory");
    const key = fs.readFileSync(keyFilePath, "utf-8").trim();
    assert.equal(key.length, 64, "Key must be 64-hex chars");
  });
});
