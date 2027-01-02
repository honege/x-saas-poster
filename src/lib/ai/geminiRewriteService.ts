/**
 * Gemini AI Rewrite Service for X-Driver (Phase SETTINGS-07).
 *
 * Reuses Auto-Threads' AiRewriteService.php design:
 * - 3 rewrite levels: mild (0.3), standard (0.7), creative (0.95)
 * - Outer quote stripping (`cleanOuterQuotes`)
 * - Connect timeout <= 8s, total timeout <= 20s, NO automatic retry, NO mock fallback
 *
 * X-Driver strict safety rules:
 * - User-scoped Gemini API key ONLY (NO fallback to developer/shared/other-tool keys)
 * - Model configurable via GEMINI_REWRITE_MODEL env (default: `gemini-3.1-flash-lite`)
 * - Preserves ALL URLs, hashtags, mentions, and PR disclosures (verified pre vs post)
 * - Checks X weighted length (URLs count as 23, CJK/full-width = 2, ASCII = 1, max 280)
 * - Never throws; returns explicit status so Worker safely falls back to original text
 */

export type AiRewriteLevel = "mild" | "standard" | "creative";

export const DEFAULT_GEMINI_REWRITE_MODEL = "gemini-3.1-flash-lite";
export const GEMINI_TOTAL_TIMEOUT_MS = 20000;
export const GEMINI_CONNECT_TIMEOUT_MS = 8000;
export const X_MAX_WEIGHTED_LENGTH = 280;
export const X_URL_WEIGHTED_LENGTH = 23;

export interface AiRewriteResult {
  usedRewrite: boolean;
  status:
    | "REWRITTEN"
    | "SKIPPED_DISABLED"
    | "SKIPPED_NO_KEY"
    | "FAILED_HTTP"
    | "FAILED_TIMEOUT"
    | "FAILED_EMPTY"
    | "FAILED_LENGTH"
    | "FAILED_PROTECTED_MISMATCH"
    | "FAILED_ERROR";
  content: string;
  model: string;
  errorReason?: string;
}

export function getGeminiRewriteModel(): string {
  const fromEnv = process.env.GEMINI_REWRITE_MODEL?.trim();
  return fromEnv && fromEnv.length > 0 ? fromEnv : DEFAULT_GEMINI_REWRITE_MODEL;
}

export function normalizeAiRewriteLevel(raw: unknown): AiRewriteLevel {
  if (raw === "mild" || raw === "creative" || raw === "standard") return raw;
  return "standard";
}

export function getRewriteConfigForLevel(level: AiRewriteLevel): {
  instruction: string;
  temperature: number;
} {
  if (level === "mild") {
    return {
      instruction:
        "元の文脈・ニュアンス・構成・口調を尊重しながら、語尾や一部の表現を自然に少しだけ言い換えた（微修正した）文章",
      temperature: 0.3,
    };
  }
  if (level === "creative") {
    return {
      instruction:
        "元の要点・事実関係・口調・キャラクターを保ちつつ、全体の構成、言い回し、語彙をしっかり書き換えた自然な文章",
      temperature: 0.95,
    };
  }
  return {
    instruction:
      "意味や文脈・口調を保ちつつ、表現や言い回し、語彙を自然に書き換えた文章",
    temperature: 0.7,
  };
}

/**
 * Port of Auto-Threads AiRewriteService::cleanOuterQuotes().
 */
export function cleanOuterQuotes(str: string): string {
  let val = str.trim();
  const pairs: Array<[string, string]> = [
    ['"', '"'],
    ["'", "'"],
    ["「", "」"],
    ["『", "』"],
  ];
  let changed = true;
  while (changed && val.length >= 2) {
    changed = false;
    for (const [open, close] of pairs) {
      if (val.startsWith(open) && val.endsWith(close)) {
        val = val.slice(open.length, val.length - close.length).trim();
        changed = true;
      }
    }
  }
  return val;
}

/**
 * Calculates X (Twitter) weighted character length (max 280):
 * - Every URL counts as 23 weighted characters (t.co wrapping).
 * - Code points in standard ASCII/Latin-1/basic ranges count as 1; CJK/full-width/emoji count as 2.
 */
export function calculateXWeightedLength(text: string): number {
  const urlRegex = /https?:\/\/\S+/gi;
  let urlCount = 0;
  const withoutUrls = text.replace(urlRegex, () => {
    urlCount++;
    return "";
  });

  let weight = urlCount * X_URL_WEIGHTED_LENGTH;
  for (const ch of withoutUrls) {
    const cp = ch.codePointAt(0) ?? 0;
    // Matches X's v2/v3 single-weight Latin/ASCII ranges vs double-weight CJK/emoji
    if (
      (cp >= 0x0000 && cp <= 0x10ff) ||
      (cp >= 0x2000 && cp <= 0x200d) ||
      (cp >= 0x2010 && cp <= 0x201f) ||
      (cp >= 0x2032 && cp <= 0x2037)
    ) {
      weight += 1;
    } else {
      weight += 2;
    }
  }
  return weight;
}

export interface ProtectedTokens {
  urls: string[];
  hashtags: string[];
  mentions: string[];
  prMarkers: string[];
}

export function extractProtectedTokens(text: string): ProtectedTokens {
  const urls = Array.from(new Set(text.match(/https?:\/\/\S+/gi) || [])).sort();
  const hashtags = Array.from(
    new Set(text.match(/(?:^|[\s\u3000])(#[^\s#\u3000]+)/g)?.map((m) => m.trim()) || [])
  ).sort();
  const mentions = Array.from(
    new Set(text.match(/(?:^|[\s\u3000])(@[A-Za-z0-9_]+)/g)?.map((m) => m.trim()) || [])
  ).sort();
  const prCandidates = ["#PR", "#pr", "【PR】", "[PR]", "#プロモーション", "#広告", "PR："];
  const prMarkers = prCandidates.filter((marker) => text.includes(marker)).sort();
  return { urls, hashtags, mentions, prMarkers };
}

function sameStringArray(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function verifyProtectedTokens(original: string, rewritten: string): boolean {
  const orig = extractProtectedTokens(original);
  const next = extractProtectedTokens(rewritten);
  return (
    sameStringArray(orig.urls, next.urls) &&
    sameStringArray(orig.hashtags, next.hashtags) &&
    sameStringArray(orig.mentions, next.mentions) &&
    sameStringArray(orig.prMarkers, next.prMarkers)
  );
}

export function buildRewritePrompt(originalText: string, level: AiRewriteLevel): string {
  const { instruction } = getRewriteConfigForLevel(level);
  return [
    `以下のX（旧Twitter）投稿文をベースに、${instruction}を1パターンだけ作成してください。`,
    "",
    "【厳守条件】",
    "- 事実関係・商品名・価格・割引率を変更しない",
    "- 存在しない体験談を追加しない",
    "- PR表記（#PR / 【PR】等）を削除・変更しない",
    "- URL（アフィリエイトURL含む）を1文字も変更せず、元投稿にないURLを追加しない",
    "- ハッシュタグ・@メンションを勝手に追加・削除・変更しない",
    "- Xの投稿文字数制限（全角140文字 / 半角280文字相当、URLは23文字換算）以内に収める",
    "- 挨拶・解説・前置き・記号での囲み（「」や\"\"等）を付けず、純粋な投稿本文のみを出力する",
    "",
    "【元の文章】",
    originalText,
  ].join("\n");
}

export interface RewriteParams {
  originalText: string;
  apiKey: string | null | undefined;
  level?: AiRewriteLevel | string | null;
  model?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Performs a single-shot Gemini rewrite request (max 1 call, no retries, no mock fallback).
 * Always returns safe fallback content (`originalText`) on any error or validation failure.
 */
export async function rewritePostTextWithGemini(params: RewriteParams): Promise<AiRewriteResult> {
  const model = (params.model || getGeminiRewriteModel()).trim();
  const originalText = params.originalText ?? "";
  const apiKey = typeof params.apiKey === "string" ? params.apiKey.trim() : "";

  if (!apiKey) {
    return {
      usedRewrite: false,
      status: "SKIPPED_NO_KEY",
      content: originalText,
      model,
      errorReason: "GEMINI_API_KEY_NOT_CONFIGURED",
    };
  }

  const level = normalizeAiRewriteLevel(params.level);
  const { temperature } = getRewriteConfigForLevel(level);
  const prompt = buildRewritePrompt(originalText, level);
  const fetchFn = params.fetchImpl ?? fetch;
  const timeoutMs = Math.min(GEMINI_TOTAL_TIMEOUT_MS, params.timeoutMs ?? GEMINI_TOTAL_TIMEOUT_MS);

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetchFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature,
        },
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      return {
        usedRewrite: false,
        status: "FAILED_HTTP",
        content: originalText,
        model,
        errorReason: `HTTP_${res.status}`,
      };
    }

    const data: any = await res.json().catch(() => null);
    const rawCandidate = String(data?.candidates?.[0]?.content?.parts?.[0]?.text ?? "");
    const cleaned = cleanOuterQuotes(rawCandidate);

    if (!cleaned) {
      return {
        usedRewrite: false,
        status: "FAILED_EMPTY",
        content: originalText,
        model,
        errorReason: "EMPTY_RESPONSE",
      };
    }

    if (calculateXWeightedLength(cleaned) > X_MAX_WEIGHTED_LENGTH) {
      return {
        usedRewrite: false,
        status: "FAILED_LENGTH",
        content: originalText,
        model,
        errorReason: "EXCEEDED_X_WEIGHTED_LENGTH",
      };
    }

    if (!verifyProtectedTokens(originalText, cleaned)) {
      return {
        usedRewrite: false,
        status: "FAILED_PROTECTED_MISMATCH",
        content: originalText,
        model,
        errorReason: "PROTECTED_TOKENS_MISMATCH",
      };
    }

    return {
      usedRewrite: true,
      status: "REWRITTEN",
      content: cleaned,
      model,
    };
  } catch (err: any) {
    if (err?.name === "AbortError") {
      return {
        usedRewrite: false,
        status: "FAILED_TIMEOUT",
        content: originalText,
        model,
        errorReason: "TIMEOUT",
      };
    }
    return {
      usedRewrite: false,
      status: "FAILED_ERROR",
      content: originalText,
      model,
      errorReason: "REQUEST_ERROR",
    };
  } finally {
    clearTimeout(timer);
  }
}
