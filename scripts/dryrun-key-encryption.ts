import { Client } from "pg";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import assert from "node:assert/strict";
import { encryptSecret, decryptSecret } from "../src/lib/crypto";

const BACKUP_DIR = path.resolve("C:/Users/Owner/OneDrive/kaihatu2026.3/supabase-backups");

function getDirectUrl(): string {
  const envPath = path.resolve(".env.supabase.backup");
  const content = fs.readFileSync(envPath, "utf-8");
  const match = content.match(/DIRECT_URL="([^"]+)"/) || content.match(/DATABASE_URL="([^"]+)"/);
  return match![1];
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

async function runDryRun() {
  console.log("================================================================================");
  console.log("[DRY-RUN] Production Key Encryption Verification (READ-ONLY, ZERO DB WRITES)");
  console.log("================================================================================");

  // 1. Key validation
  const key = getProductionKey();
  assert.equal(key.length, 64, "Key must be 64-hex string (256-bit)");
  console.log(`✔ Loaded BYOK_ENCRYPTION_KEY from secure store (Length: ${key.length} hex chars / 32 bytes)`);

  // 2. Connect to Supabase read-only
  const client = new Client({
    connectionString: getDirectUrl(),
    ssl: { rejectUnauthorized: false },
  });
  await client.connect();
  await client.query("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY;");
  console.log("✔ Connected to Supabase DB in strict READ ONLY session.");

  // 3. Read account
  const accRes = await client.query(`
    SELECT id, handle, "apiKey", "apiSecret", "accessToken", "accessSecret"
    FROM "XAccount"
    WHERE handle = '@iroiro0029';
  `);
  assert.equal(accRes.rows.length, 1, "Must find @iroiro0029 account");
  const acc = accRes.rows[0];
  console.log(`✔ Found XAccount: ID=${acc.id}, Handle=${acc.handle}`);

  const keys = [
    { name: "apiKey", val: acc.apiKey },
    { name: "apiSecret", val: acc.apiSecret },
    { name: "accessToken", val: acc.accessToken },
    { name: "accessSecret", val: acc.accessSecret },
  ];

  // 4. Test in-memory encryption & decryption for all 4 keys
  for (const k of keys) {
    assert.ok(k.val, `${k.name} must not be null`);
    assert.ok(!k.val.startsWith("enc:v1:"), `${k.name} must be plaintext pre-migration`);

    const originalHash = sha256(k.val);
    const originalLen = k.val.length;

    // Encrypt
    const encrypted = encryptSecret(k.val, key);
    assert.ok(encrypted.startsWith("enc:v1:"), `${k.name} must start with enc:v1:`);
    const parts = encrypted.slice("enc:v1:".length).split(":");
    assert.equal(parts.length, 3, `${k.name} must have 3 segments (iv:tag:cipher)`);

    // Decrypt
    const decrypted = decryptSecret(encrypted, key);
    assert.equal(decrypted, k.val, `${k.name} round-trip decryption must equal plaintext`);
    assert.equal(sha256(decrypted), originalHash, `${k.name} decrypted hash must match original`);

    // Test idempotency (double encryption prevention)
    const doubleEncrypted = encryptSecret(encrypted, key);
    assert.equal(doubleEncrypted, encrypted, `${k.name} double encryption must return identical ciphertext`);

    // Test plaintext fallback of decryptSecret
    const fallbackDecrypted = decryptSecret(k.val, key);
    assert.equal(fallbackDecrypted, k.val, `${k.name} plaintext fallback must return plaintext`);

    console.log(`✔ Key ${k.name}: Length=${originalLen}, SHA256=${originalHash.slice(0, 16)}... -> Encrypt/Decrypt Round-Trip MATCH 100%`);
  }

  // 5. Test wrong key failure protection
  const wrongKey = crypto.randomBytes(32).toString("hex");
  const sampleEncrypted = encryptSecret(acc.apiKey, key);
  let failedAsExpected = false;
  try {
    decryptSecret(sampleEncrypted, wrongKey);
  } catch (err: any) {
    failedAsExpected = true;
    console.log(`✔ Wrong-key tampering protection verified: Throws ${err.name}`);
  }
  assert.ok(failedAsExpected, "Decryption with wrong key must throw error");

  await client.end();
  console.log("================================================================================");
  console.log("✔ ALL 4 API KEYS PASS AES-256-GCM ROUND-TRIP PRE-FLIGHT VERIFICATION");
  console.log("✔ ZERO CHANGES MADE TO SUPABASE DATABASE");
  console.log("================================================================================");
}

runDryRun().catch((err) => {
  console.error("✖ DRY-RUN FAILED:", err);
  process.exit(1);
});
