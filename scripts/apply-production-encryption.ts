import { Client } from "pg";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import assert from "node:assert/strict";
import { encryptSecret, decryptSecret } from "../src/lib/crypto";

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

function getProductionKey(): string {
  const keyPath = path.join(BACKUP_DIR, "byok_production.key");
  if (!fs.existsSync(keyPath)) {
    throw new Error("Production key file missing: " + keyPath);
  }
  return fs.readFileSync(keyPath, "utf-8").trim();
}

function sha256(val: string | null): string {
  if (val === null || val === undefined) return "null";
  return crypto.createHash("sha256").update(val).digest("hex");
}

async function applyProductionKeyEncryption() {
  console.log("================================================================================");
  console.log("[ENCRYPTION MIGRATION] Starting AES-256-GCM Key Encryption for @iroiro0029");
  console.log("================================================================================");

  // 1. Load and validate BYOK_ENCRYPTION_KEY
  const masterKey = getProductionKey();
  assert.equal(masterKey.length, 64, "Key must be 64-hex string (256-bit)");
  console.log(`✔ BYOK_ENCRYPTION_KEY loaded from secure store (Length: ${masterKey.length} hex chars / 32 bytes)`);

  const directUrl = getDirectUrl();
  const parsed = new URL(directUrl.replace(/^postgresql:\/\//, "http://"));
  console.log(`[TARGET] Host: ${parsed.hostname}, Port: ${parsed.port}, DB: ${parsed.pathname.slice(1)}`);

  const client = new Client({
    connectionString: directUrl,
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 15000,
  });

  await client.connect();
  console.log("✔ Connected to Supabase DB via Direct connection.");

  try {
    // 2. Start Transaction with Lock & Statement Timeouts
    await client.query("BEGIN;");
    await client.query("SET LOCAL lock_timeout = '5s';");
    await client.query("SET LOCAL statement_timeout = '30s';");
    console.log("✔ Transaction started with 5s lock timeout.");

    // 3. Lock target account row FOR UPDATE to prevent race conditions
    const accountRes = await client.query(`
      SELECT id, handle, "isActive", "updatedAt", "apiKey", "apiSecret", "accessToken", "accessSecret"
      FROM "XAccount"
      WHERE handle = '@iroiro0029'
      FOR UPDATE;
    `);

    assert.equal(accountRes.rows.length, 1, "Must find exactly 1 target account (@iroiro0029)");
    const acc = accountRes.rows[0];
    console.log(`✔ Row locked FOR UPDATE: ID=${acc.id}, Handle=${acc.handle}, Active=${acc.isActive}`);

    // Verify all 4 keys are present
    assert.ok(acc.apiKey, "apiKey must not be null");
    assert.ok(acc.apiSecret, "apiSecret must not be null");
    assert.ok(acc.accessToken, "accessToken must not be null");
    assert.ok(acc.accessSecret, "accessSecret must not be null");

    // Check if already encrypted (double encryption prevention)
    const isAlreadyEncrypted =
      acc.apiKey.startsWith("enc:v1:") &&
      acc.apiSecret.startsWith("enc:v1:") &&
      acc.accessToken.startsWith("enc:v1:") &&
      acc.accessSecret.startsWith("enc:v1:");

    if (isAlreadyEncrypted) {
      console.log("⚠ Account keys are ALREADY encrypted. Double encryption prevented.");
      await client.query("ROLLBACK;");
      await client.end();
      return;
    }

    const keyFields = [
      { name: "apiKey", plain: acc.apiKey },
      { name: "apiSecret", plain: acc.apiSecret },
      { name: "accessToken", plain: acc.accessToken },
      { name: "accessSecret", plain: acc.accessSecret },
    ];

    const encryptedValues: Record<string, string> = {};
    const originalHashes: Record<string, string> = {};

    // 4. In-memory encryption & pre-flight round-trip verification
    console.log("[PRE-FLIGHT] Verifying AES-256-GCM round-trip before updating database...");
    for (const field of keyFields) {
      assert.ok(!field.plain.startsWith("enc:v1:"), `${field.name} must be plaintext before migration`);
      const plainHash = sha256(field.plain);
      originalHashes[field.name] = plainHash;

      // Encrypt
      const enc = encryptSecret(field.plain, masterKey);
      assert.ok(enc.startsWith("enc:v1:"), `${field.name} encrypted value must start with enc:v1:`);
      const parts = enc.slice("enc:v1:".length).split(":");
      assert.equal(parts.length, 3, `${field.name} must have 3 segments (iv:tag:cipher)`);

      // Pre-flight Decrypt & Assert
      const dec = decryptSecret(enc, masterKey);
      assert.equal(dec, field.plain, `${field.name} decrypted value must equal original plaintext`);
      assert.equal(sha256(dec), plainHash, `${field.name} hash must match original`);

      encryptedValues[field.name] = enc;
      console.log(`✔ Key ${field.name}: Length=${field.plain.length}, SHA256=${plainHash.slice(0, 16)}... -> Pre-flight MATCH 100%`);
    }

    // 5. Atomic Update in Transaction
    console.log("[MIGRATING] Applying encrypted values to Supabase XAccount...");
    const updateRes = await client.query(`
      UPDATE "XAccount"
      SET "apiKey" = $1,
          "apiSecret" = $2,
          "accessToken" = $3,
          "accessSecret" = $4,
          "updatedAt" = CURRENT_TIMESTAMP
      WHERE id = $5 AND handle = '@iroiro0029';
    `, [
      encryptedValues.apiKey,
      encryptedValues.apiSecret,
      encryptedValues.accessToken,
      encryptedValues.accessSecret,
      acc.id,
    ]);

    assert.equal(updateRes.rowCount, 1, "Exactly 1 row must be updated");
    console.log("✔ UPDATE executed: exactly 1 row updated.");

    // 6. Commit Transaction
    await client.query("COMMIT;");
    console.log("✔ Transaction COMMITTED successfully.");

    // 7. Post-Migration Strict Verification
    console.log("[VERIFYING] Starting post-migration verification on committed DB state...");
    const postRes = await client.query(`
      SELECT id, handle, "isActive", "updatedAt", "apiKey", "apiSecret", "accessToken", "accessSecret"
      FROM "XAccount"
      WHERE handle = '@iroiro0029';
    `);

    assert.equal(postRes.rows.length, 1);
    const postAcc = postRes.rows[0];

    const postKeyFields = [
      { name: "apiKey", enc: postAcc.apiKey },
      { name: "apiSecret", enc: postAcc.apiSecret },
      { name: "accessToken", enc: postAcc.accessToken },
      { name: "accessSecret", enc: postAcc.accessSecret },
    ];

    for (const field of postKeyFields) {
      assert.ok(field.enc, `${field.name} must not be null`);
      assert.ok(field.enc.startsWith("enc:v1:"), `${field.name} must start with enc:v1:`);
      const parts = field.enc.slice("enc:v1:".length).split(":");
      assert.equal(parts.length, 3, `${field.name} must have 3 segments`);

      // Decrypt committed value
      const decrypted = decryptSecret(field.enc, masterKey);
      const decryptedHash = sha256(decrypted);

      assert.equal(decryptedHash, originalHashes[field.name], `${field.name} decrypted hash must match original pre-migration hash`);
      console.log(`✔ Post-migration ${field.name}: Prefix=enc:v1:, Segments=3, Decrypted Hash Match 100%`);
    }

    // 8. Verify existing DB data preservation
    const userCount = await client.query(`SELECT COUNT(*) as count, email FROM "User" GROUP BY email;`);
    assert.equal(userCount.rows.length, 1);
    assert.equal(userCount.rows[0].email, "cjp490114@gmail.com");

    const postLogCount = await client.query(`SELECT COUNT(*) as count FROM "PostLog";`);
    assert.equal(Number(postLogCount.rows[0].count), 2);

    const postJobCount = await client.query(`SELECT COUNT(*) as count FROM "PostJob";`);
    assert.equal(Number(postJobCount.rows[0].count), 0);

    console.log(`✔ Existing data preserved: User=1 (${userCount.rows[0].email}), PostLog=2, PostJob=0`);

    await client.end();
    console.log("================================================================================");
    console.log("✔ API KEY ENCRYPTION MIGRATION COMPLETED AND VERIFIED WITH 100% SUCCESS");
    console.log("✔ ZERO SECRETS LOGGED");
    console.log("✔ ZERO EXTERNAL API CALLS MADE");
    console.log("================================================================================");
  } catch (err: any) {
    console.error("✖ ENCRYPTION MIGRATION FAILED, ROLLING BACK:", err);
    try {
      await client.query("ROLLBACK;");
    } catch (e) {}
    await client.end();
    process.exit(1);
  }
}

applyProductionKeyEncryption().catch((err) => {
  console.error("✖ FATAL ERROR:", err);
  process.exit(1);
});
