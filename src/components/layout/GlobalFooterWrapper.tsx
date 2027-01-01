"use client";

import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import Footer from "@/components/Footer";
import { isUnifiedPublicPath } from "@/components/layout/PublicOrDashboardShell";

/**
 * Hides the marketing footer on logged-in /dashboard* management screens
 * and on logged-in unified shell pages (/guide, /guide/api, /pricing).
 */
export default function GlobalFooterWrapper() {
  const pathname = usePathname();
  const { data: session, status } = useSession();

  if (pathname?.startsWith("/dashboard")) {
    return null;
  }
  if (isUnifiedPublicPath(pathname) && status === "authenticated" && session?.user) {
    return null;
  }

  return <Footer />;
}
