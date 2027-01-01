"use client";

import React, { Suspense, useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import DashboardSidebar from "@/components/layout/DashboardSidebar";
import { AccountProvider, XAccountSummary } from "@/components/AccountContext";

function DashboardLayoutInner({ children }: { children: React.ReactNode }) {
  const { data: session, status } = useSession();
  const router = useRouter();
  const [accounts, setAccounts] = useState<XAccountSummary[] | null>(null);
  const [userMeta, setUserMeta] = useState<{
    name?: string | null;
    email?: string | null;
    subscriptionTier: string;
  } | null>(null);

  // Start fetching accounts IMMEDIATELY on mount (parallel with useSession — eliminates serial waterfall)
  useEffect(() => {
    let cancelled = false;
    fetch("/api/accounts")
      .then(async (res) => {
        if (res.status === 401) {
          if (!cancelled) router.replace("/login");
          return;
        }
        if (!res.ok) {
          if (!cancelled) setAccounts([]);
          return;
        }
        const data = await res.json();
        if (cancelled || !Array.isArray(data)) return;
        const todayJst = new Date().toLocaleDateString("en-CA", {
          timeZone: "Asia/Tokyo",
        });
        const mapped: XAccountSummary[] = data.map((a: any) => ({
          id: a.id,
          handle: a.handle,
          displayName: typeof a.displayName === "string" && a.displayName.trim() !== "" ? a.displayName.trim() : null,
          isActive: Boolean(a.isActive),
          normalPostEnabled: Boolean(a.normalPostEnabled),
          dailyPostCount: a.lastPostDate === todayJst ? a.dailyPostCount ?? 0 : 0,
          dailyApiLimit: a.dailyApiLimit ?? 45,
          hasCredentials: Boolean(
            a.hasCredentials ??
              (a.hasApiKey && a.hasAccessToken) ??
              (a.apiKey && a.accessToken)
          ),
          autoReplyEnabled: Boolean(a.autoReplyEnabled),
        }));
        setAccounts(mapped);
      })
      .catch((err) => {
        console.error("[DashboardLayout] failed to fetch accounts:", err);
        if (!cancelled) setAccounts([]);
      });
    return () => {
      cancelled = true;
    };
  }, [router]);

  useEffect(() => {
    if (status === "loading") return;

    if (status === "unauthenticated" || !session?.user) {
      router.replace("/login");
      return;
    }

    if (!(session.user as any).id || (session as any).invalidUser) {
      router.replace("/login?error=SessionExpired");
      return;
    }

    setUserMeta({
      name: session.user.name,
      email: session.user.email,
      subscriptionTier: (session.user as any).subscriptionTier || "FREE",
    });
  }, [status, session, router]);

  if (status === "loading" || !userMeta || accounts === null) {
    return (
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
    );
  }

  return (
    <AccountProvider initialAccounts={accounts}>
      <div className="dashboard-layout">
        <DashboardSidebar user={userMeta} accounts={accounts} />
        <div className="main-content">{children}</div>
      </div>
    </AccountProvider>
  );
}

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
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
      <DashboardLayoutInner>{children}</DashboardLayoutInner>
    </Suspense>
  );
}
