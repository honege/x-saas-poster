/**
 * Sanitizes XAccount data before sending to client.
 * Completely strips plain secret tokens while preserving truthy status
 * for UI conditional checks (e.g. `selectedAccount.apiKey ? '登録済み' : '未設定'`).
 */
export function sanitizeAccountForClient<
  T extends {
    apiKey?: string | null;
    apiSecret?: string | null;
    accessToken?: string | null;
    accessSecret?: string | null;
    twitterApisApiKey?: string | null;
    twitterApiIoApiKey?: string | null;
  }
>(account: T): T {
  return {
    ...account,
    apiKey: account.apiKey ? "configured" : null,
    apiSecret: account.apiSecret ? "configured" : null,
    accessToken: account.accessToken ? "configured" : null,
    accessSecret: account.accessSecret ? "configured" : null,
    twitterApisApiKey: account.twitterApisApiKey ? "configured" : null,
    twitterApiIoApiKey: (account as any).twitterApiIoApiKey ? "configured" : null,
  };
}
