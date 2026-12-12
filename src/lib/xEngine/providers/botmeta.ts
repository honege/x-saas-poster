/**
 * Twitterbot Meta Provider Implementation (Ported verbatim from Auto-Threads / XKeep)
 * Disabled by default per strict policy unless explicitly enabled
 */

import {
  ProviderConfig,
  ProviderFetchOptions,
  ProviderModule,
  XEngineError,
  XPostResult,
} from "../types";

export const config: ProviderConfig = {
  id: 'botmeta',
  name: 'Twitterbot OpenGraph Meta Provider',
  enabled: false,
  priority: 3,
  timeoutMs: 6000,
  maxRetries: 1,
};

export async function fetchPost(
  _postId: string,
  _options: ProviderFetchOptions = {}
): Promise<XPostResult> {
  throw new XEngineError(
    'PROVIDER_DISABLED',
    'Twitterbot Meta プロバイダーは初期設定で無効化されています。',
    { provider: config.id }
  );
}

export const botmetaProvider: ProviderModule = {
  config,
  fetchPost,
};
