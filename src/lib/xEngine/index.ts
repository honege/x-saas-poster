/**
 * X Engine Core Orchestrator (Ported verbatim from Auto-Threads / XKeep)
 * Pure Node.js / Zero UI / Zero DB / Zero Paid X API Fallback
 */

import { normalizeXUrl, NormalizedXUrl } from "./normalizer";
import { XEngineError, XPostResult, XPostMedia, ProviderModule } from "./types";
import { fxtwitterProvider } from "./providers/fxtwitter";
import { vxtwitterProvider } from "./providers/vxtwitter";
import { botmetaProvider } from "./providers/botmeta";

export const registeredProviders: ProviderModule[] = [
  fxtwitterProvider,
  vxtwitterProvider,
  botmetaProvider,
];

export interface FetchXPostResponse {
  success: boolean;
  providerUsed: string;
  providerName: string;
  executionTimeMs: number;
  logs: string[];
  data: XPostResult;
}

export interface FetchXPostOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Main fetch function for X Post (fxtwitter -> vxtwitter, ZERO paid X Official API fallback)
 */
export async function fetchXPost(
  inputUrl: string,
  options: FetchXPostOptions = {}
): Promise<FetchXPostResponse> {
  const startTime = Date.now();
  const logs: string[] = [];

  // Step 1: Normalize URL & Extract Post ID
  const normalized: NormalizedXUrl = normalizeXUrl(inputUrl);
  logs.push(`[Normalizer] Normalized URL: ${normalized.canonicalUrl} | Post ID: ${normalized.postId}`);

  // Step 2: Get Enabled Providers sorted by Priority
  const activeProviders = registeredProviders
    .filter(p => p.config.enabled)
    .sort((a, b) => a.config.priority - b.config.priority);

  if (activeProviders.length === 0) {
    throw new XEngineError(
      'NO_ACTIVE_PROVIDERS',
      '有効な取得プロバイダーが存在しません。プロバイダー設定をご確認ください。'
    );
  }

  let lastError: any = null;

  // Step 3: Try active providers in order of priority (Strict retry limits)
  for (const provider of activeProviders) {
    logs.push(`[Engine] Attempting provider: ${provider.config.name} (${provider.config.id})`);

    let attempts = 0;
    const maxRetries = Math.min(provider.config.maxRetries || 1, 2);

    while (attempts < maxRetries) {
      attempts++;
      try {
        const result = await provider.fetchPost(normalized.postId, {
          timeoutMs: options.timeoutMs ?? provider.config.timeoutMs,
          fetchImpl: options.fetchImpl,
        });

        // Strict validation: Ensure output postId matches requested postId
        if (!result || String(result.postId) !== String(normalized.postId)) {
          throw new XEngineError('POST_ID_MISMATCH', '取得データの投稿IDが一致しません。');
        }

        const durationMs = Date.now() - startTime;
        logs.push(`[Engine] Successfully fetched via ${provider.config.id} in ${durationMs}ms`);

        return {
          success: true,
          providerUsed: provider.config.id,
          providerName: provider.config.name,
          executionTimeMs: durationMs,
          logs,
          data: result,
        };
      } catch (err: any) {
        lastError = err;
        logs.push(
          `[Engine] Provider ${provider.config.id} attempt ${attempts} failed: [${err.code || 'ERROR'}] ${err.message}`
        );

        // Permanent errors should not retry or try next provider
        if (err.code === 'POST_NOT_FOUND' || err.code === 'POST_ID_MISMATCH') {
          break;
        }
      }
    }

    if (lastError && (lastError.code === 'POST_NOT_FOUND' || lastError.code === 'POST_ID_MISMATCH')) {
      break;
    }
  }

  const durationMs = Date.now() - startTime;
  const userMsg = lastError ? lastError.message : '投稿の取得に失敗しました。';

  throw new XEngineError(lastError?.code || 'FETCH_FAILED', userMsg, {
    executionTimeMs: durationMs,
    logs,
    lastError,
  });
}

export { normalizeXUrl, XEngineError };
export type { XPostResult, XPostMedia };
