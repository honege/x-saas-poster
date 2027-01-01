"use client";

import React, { Suspense } from "react";
import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import DashboardSidebar from "@/components/layout/DashboardSidebar";
import { AccountProvider } from "@/components/AccountContext";

const UNIFIED_SHELL_PATHS = new Set(["/guide", "/guide/api", "/pricing"]);

export function isUnifiedPublicPath(pathname?: string | null): boolean {
  if (!pathname) return false;
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return UNIFIED_SHELL_PATHS.has(normalized);
}

export default function PublicOrDashboardShell({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const { data: session, status } = useSession();

  const shouldUseDashboardShell =
    isUnifiedPublicPath(pathname) && status === "authenticated" && Boolean(session?.user);

  if (!shouldUseDashboardShell) {
    return <div style={{ flex: 1 }}>{children}</div>;
  }

  const userMeta = {
    name: session?.user?.name ?? null,
    email: session?.user?.email ?? null,
    subscriptionTier: (session?.user as any)?.subscriptionTier || "FREE",
  };

  return (
    <Suspense
      fallback={
        <div
          style={{
            minHeight: "100vh",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: "var(--text-muted)",
          }}
        >
          読み込み中...
        </div>
      }
    >
      <AccountProvider>
        <div className="dashboard-layout">
          <DashboardSidebar user={userMeta} />
          <div className="main-content">{children}</div>
        </div>
      </AccountProvider>
    </Suspense>
  );
}
