"use client";

import { useEffect, useState } from "react";

/**
 * Extracts a dynamic account ID from the live browser pathname when served from
 * a static Next.js export shell (`_`) via Apache RewriteRule on Xserver.
 * Never hardcodes account IDs at build time; works for any existing or newly created account.
 */
export function extractAccountIdFromPathname(pathname: string | null | undefined): string {
  if (!pathname) return "";
  const patterns = [
    /^\/dashboard\/accounts\/([^/]+)\/(?:stock|timeline|logs|queue|settings)(?:\/|$)/,
    /^\/dashboard\/settings\/([^/]+)(?:\/comments)?(?:\/|$)/,
    /^\/dashboard\/logs\/([^/]+)(?:\/|$)/,
    /^\/dashboard\/normal-posts\/([^/]+)(?:\/|$)/,
    /^\/dashboard\/targets\/([^/]+)(?:\/|$)/,
  ];
  for (const re of patterns) {
    const m = pathname.match(re);
    if (m && m[1] && m[1] !== "_") {
      return decodeURIComponent(m[1]);
    }
  }
  return "";
}

export function useRuntimeAccountId(paramValue?: string): string {
  const initialFromParam = paramValue && paramValue !== "_" ? paramValue : "";
  const [accountId, setAccountId] = useState<string>(() => {
    if (initialFromParam) return initialFromParam;
    if (typeof window !== "undefined") {
      return extractAccountIdFromPathname(window.location.pathname);
    }
    return "";
  });

  useEffect(() => {
    const resolved =
      (paramValue && paramValue !== "_" ? paramValue : "") ||
      (typeof window !== "undefined"
        ? extractAccountIdFromPathname(window.location.pathname)
        : "");
    if (resolved && resolved !== accountId) {
      setAccountId(resolved);
    }
  }, [paramValue, accountId]);

  return accountId;
}
