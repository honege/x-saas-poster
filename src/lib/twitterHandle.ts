/**
 * Twitter / X Handle Normalization and Validation Helper
 *
 * Rules:
 * 1. Strips leading '@' characters.
 * 2. Trims leading and trailing whitespace.
 * 3. Normalizes to lowercase for consistent case-insensitive comparisons.
 * 4. Rejects empty, whitespace-only, or invalid format handles.
 *    X (Twitter) usernames must consist of 1 to 15 alphanumeric characters or underscores: /^[a-zA-Z0-9_]{1,15}$/
 * 5. Strictly prevents ambiguous or partial matching across accounts.
 */

export const TWITTER_HANDLE_REGEX = /^[a-zA-Z0-9_]{1,15}$/;

/**
 * Normalizes an X / Twitter handle to its canonical bare format (e.g., "username").
 * Returns `null` if the input is null, undefined, empty, or fails the valid X username regex.
 */
export function normalizeTwitterHandle(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) {
    return null;
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  // Strip leading '@' character(s)
  const stripped = trimmed.replace(/^@+/, "").trim();
  if (!stripped) {
    return null;
  }

  // Validate format against Twitter/X handle rules
  if (!TWITTER_HANDLE_REGEX.test(stripped)) {
    return null;
  }

  return stripped.toLowerCase();
}

/**
 * Formats a valid Twitter handle with a leading '@' (e.g., "@username").
 * Returns `null` if the handle is invalid.
 */
export function formatTwitterHandleWithAt(raw: string | null | undefined): string | null {
  const normalized = normalizeTwitterHandle(raw);
  if (!normalized) {
    return null;
  }
  return `@${normalized}`;
}

/**
 * Compares two Twitter handles for equality, ignoring leading '@', whitespace, and case.
 * Returns `false` if either handle is null, undefined, or invalid.
 */
export function areTwitterHandlesEqual(
  a: string | null | undefined,
  b: string | null | undefined
): boolean {
  const normA = normalizeTwitterHandle(a);
  const normB = normalizeTwitterHandle(b);

  if (!normA || !normB) {
    return false;
  }

  return normA === normB;
}
