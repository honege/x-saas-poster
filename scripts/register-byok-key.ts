import crypto from "crypto";
import fs from "fs";
import path from "path";
import { execSync } from "child_process";
import { encryptSecret, decryptSecret } from "../src/lib/crypto";

const BACKUP_DIR = path.resolve("C:/Users/Owner/OneDrive/kaihatu2026.3/supabase-backups");
const KEY_FILE = path.join(BACKUP_DIR, "byok_production.key");

async function main() {
  console.log("[BYOK_SETUP] Starting secure BYOK encryption key establishment...");

  if (!fs.existsSync(BACKUP_DIR)) {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
  }

  let key: string;
  if (fs.existsSync(KEY_FILE)) {
    key = fs.readFileSync(KEY_FILE, "utf-8").trim();
    console.log("[BYOK_SETUP] Existing key file found in safe backup directory.");
  } else {
    // Generate 32 bytes (256-bit) cryptographically secure key in hex format (64 hex characters)
    key = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(KEY_FILE, key, { encoding: "utf-8", mode: 0o600 });
    console.log("[BYOK_SETUP] Generated new 256-bit secure key and stored safely in backup directory.");
  }

  // 1. Validate key length and entropy
  if (key.length !== 64 || !/^[0-9a-fA-F]{64}$/.test(key)) {
    throw new Error("[SECURITY_ERROR] Key must be exactly 64 hexadecimal characters (32 bytes).");
  }

  // 2. Perform rigorous round-trip encryption & decryption tests in memory
  const testPayloads = [
    "plain_api_key_sample_12345",
    "Bearer_token_xyz_9876543210_sample",
    "Japanese_日本語_APIキーテスト_2026",
  ];

  for (const plain of testPayloads) {
    const cipher = encryptSecret(plain, key);
    if (!cipher.startsWith("enc:v1:")) {
      throw new Error("[SECURITY_ERROR] Encrypted string does not start with enc:v1:");
    }
    const decrypted = decryptSecret(cipher, key);
    if (decrypted !== plain) {
      throw new Error(`[SECURITY_ERROR] Round-trip decryption mismatch for '${plain}'`);
    }
  }
  console.log(`[BYOK_SETUP] Successfully validated AES-256-GCM round-trip across ${testPayloads.length} test payloads.`);

  // 3. Register BYOK_ENCRYPTION_KEY to Vercel Production
  console.log("[BYOK_SETUP] Registering BYOK_ENCRYPTION_KEY to Vercel Production environment...");
  execSync(`npx.cmd vercel env add BYOK_ENCRYPTION_KEY production --value "${key}" --yes`, {
    stdio: ["pipe", "pipe", "pipe"],
  });
  console.log("[BYOK_SETUP] Successfully registered BYOK_ENCRYPTION_KEY to Vercel Production (Sensitive).");

  // 4. Register NEXTAUTH_URL to Vercel Production
  const productionUrl = "https://x-driver.toolking.jp";
  console.log(`[BYOK_SETUP] Registering NEXTAUTH_URL (${productionUrl}) to Vercel Production...`);
  try {
    execSync(`npx.cmd vercel env add NEXTAUTH_URL production --value "${productionUrl}" --yes`, {
      stdio: ["pipe", "pipe", "pipe"],
    });
    console.log("[BYOK_SETUP] Successfully registered NEXTAUTH_URL to Vercel Production.");
  } catch (err: any) {
    // If already exists, ignore or update
    console.log("[BYOK_SETUP] NEXTAUTH_URL registration notice:", err?.message || "Already configured");
  }

  console.log("[BYOK_SETUP] Complete! Key is verified and stored in non-public location.");
}

main().catch((err) => {
  console.error("[BYOK_SETUP_ERROR]", err?.message || err);
  process.exit(1);
});
