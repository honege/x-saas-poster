/**
 * X Engine Data Contracts & Types (Ported verbatim from Auto-Threads / XKeep)
 * Pure Node.js / Zero UI & Zero DB Dependencies / Zero Paid X API Cost
 */

export interface XPostMedia {
  id?: string;
  type: 'image' | 'video' | 'gif';
  url: string;
  previewUrl?: string;
  width?: number;
  height?: number;
  durationMs?: number;
  mimeType?: string;
}

export interface XPostMetrics {
  replies?: number;
  reposts?: number;
  likes?: number;
  quotes?: number;
  views?: number;
}

export interface XPostAuthor {
  id?: string;
  username: string;
  displayName?: string;
  profileImageUrl?: string;
}

export interface XPostResult {
  platform: 'x';
  postId: string;
  canonicalUrl: string;
  author: XPostAuthor;
  text: string;
  createdAt?: string;
  language?: string;
  metrics?: XPostMetrics;
  media: XPostMedia[];
  replyTo?: {
    postId?: string;
    username?: string;
  };
  quotedPost?: XPostResult;
}

export interface ProviderConfig {
  id: string;
  name: string;
  enabled: boolean;
  priority: number;
  timeoutMs: number;
  maxRetries: number;
}

export interface ProviderFetchOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface ProviderModule {
  config: ProviderConfig;
  fetchPost: (postId: string, options?: ProviderFetchOptions) => Promise<XPostResult>;
}

export class XEngineError extends Error {
  code: string;
  details: any;

  constructor(code: string, message: string, details: any = {}) {
    super(message);
    this.name = 'XEngineError';
    this.code = code;
    this.details = details;
  }
}
