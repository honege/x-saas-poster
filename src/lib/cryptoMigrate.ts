import { encryptSecret } from "./crypto";

export interface MigrationResult {
  totalAccounts: number;
  migratedAccounts: number;
  migratedKeysCount: number;
  errors: string[];
}

/**
 * Safely migrates all existing plaintext BYOK secrets in XAccount records to AES-256-GCM encryption.
 * Idempotent: already encrypted fields (starting with 'enc:v1:') are ignored.
 */
export async function migrateAllAccountSecrets(prisma: any): Promise<MigrationResult> {
  const result: MigrationResult = {
    totalAccounts: 0,
    migratedAccounts: 0,
    migratedKeysCount: 0,
    errors: [],
  };

  try {
    const accounts = await prisma.xAccount.findMany({
      select: {
        id: true,
        handle: true,
        apiKey: true,
        apiSecret: true,
        accessToken: true,
        accessSecret: true,
      },
    });

    result.totalAccounts = accounts.length;

    for (const acc of accounts) {
      let needsUpdate = false;
      let keysUpdatedInAccount = 0;
      const updateData: Record<string, string> = {};

      const fields: Array<"apiKey" | "apiSecret" | "accessToken" | "accessSecret"> = [
        "apiKey",
        "apiSecret",
        "accessToken",
        "accessSecret",
      ];

      for (const field of fields) {
        const val = acc[field];
        if (val && typeof val === "string" && !val.startsWith("enc:v1:")) {
          updateData[field] = encryptSecret(val);
          needsUpdate = true;
          keysUpdatedInAccount++;
        }
      }

      if (needsUpdate) {
        try {
          await prisma.xAccount.update({
            where: { id: acc.id },
            data: updateData,
          });
          result.migratedAccounts++;
          result.migratedKeysCount += keysUpdatedInAccount;
        } catch (err: any) {
          result.errors.push(`Failed to migrate account ${acc.handle} (${acc.id}): ${err.message}`);
        }
      }
    }
  } catch (err: any) {
    result.errors.push(`Failed to query accounts for migration: ${err.message}`);
  }

  return result;
}
