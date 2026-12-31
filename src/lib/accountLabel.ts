export type AccountLabelLike = {
  handle?: string | null;
  displayName?: string | null;
};

/**
 * Formats an X account as "表示名（@handle）" when displayName is set,
 * or "@handle" when unset. Never fabricates a display name.
 */
export function formatAccountLabel(acc?: AccountLabelLike | null): string {
  if (!acc) return "アカウント";
  const cleanHandle = String(acc.handle || "").trim().replace(/^@/, "");
  const handlePart = cleanHandle ? `@${cleanHandle}` : "アカウント";
  const display = typeof acc.displayName === "string" ? acc.displayName.trim() : "";
  if (display !== "") {
    return `${display}（${handlePart}）`;
  }
  return handlePart;
}

/**
 * Compact label for tight summary rows: "表示名" when set, or "@handle" when unset.
 */
export function formatAccountShortLabel(acc?: AccountLabelLike | null): string {
  if (!acc) return "アカウント";
  const display = typeof acc.displayName === "string" ? acc.displayName.trim() : "";
  if (display !== "") {
    return display;
  }
  const cleanHandle = String(acc.handle || "").trim().replace(/^@/, "");
  return cleanHandle ? `@${cleanHandle}` : "アカウント";
}
