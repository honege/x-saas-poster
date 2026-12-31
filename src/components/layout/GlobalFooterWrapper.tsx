"use client";

import { usePathname } from "next/navigation";
import Footer from "@/components/Footer";

/**
 * Hides the marketing footer on logged-in /dashboard* management screens,
 * keeping it strictly on public pages (matching Auto-Threads management UX).
 */
export default function GlobalFooterWrapper() {
  const pathname = usePathname();

  if (pathname?.startsWith("/dashboard")) {
    return null;
  }

  return <Footer />;
}
