"use client";

import React, { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import DashboardClient, { AccountSummaryData } from "./DashboardClient";
import { useAccount } from "@/components/AccountContext";

function DashboardPageInner() {
  const searchParams = useSearchParams();
  const { accounts, selectedAccountId, loading } = useAccount();
  const [initialSummary, setInitialSummary] = useState<AccountSummaryData | null>(
    null
  );
  const [summaryLoaded, setSummaryLoaded] = useState(false);

  const queryAccountId = searchParams?.get("accountId") || "";
  const effectiveAccountId =
    (queryAccountId && accounts.some((a) => a.id === queryAccountId)
      ? queryAccountId
      : "") ||
    (selectedAccountId && accounts.some((a) => a.id === selectedAccountId)
      ? selectedAccountId
      : "") ||
    accounts[0]?.id ||
    "";

  useEffect(() => {
    if (!effectiveAccountId) {
      if (!loading) setSummaryLoaded(true);
      return;
    }
    let cancelled = false;
    fetch(`/api/accounts/${encodeURIComponent(effectiveAccountId)}/summary`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled) {
          setInitialSummary(data);
          setSummaryLoaded(true);
        }
      })
      .catch(() => {
        if (!cancelled) setSummaryLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [effectiveAccountId, loading]);

  if (loading || (!summaryLoaded && accounts.length > 0)) {
    return (
      <main className="dashboard-main-container">
        <div
          className="glass-panel-dashboard"
          style={{ textAlign: "center", padding: "48px 20px", color: "var(--text-muted)" }}
        >
          ダッシュボードを読み込み中...
        </div>
      </main>
    );
  }

  if (accounts.length === 0) {
    return (
      <main className="dashboard-main-container">
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: "24px",
          }}
        >
          <h1 style={{ fontSize: "1.75rem", fontWeight: "bold", color: "#fff" }}>
            ダッシュボード
          </h1>
        </div>
        <div
          className="glass-panel-dashboard"
          style={{ textAlign: "center", padding: "60px 20px" }}
        >
          <p
            style={{
              color: "var(--text-muted)",
              marginBottom: "24px",
              fontSize: "1.1rem",
            }}
          >
            まだXアカウントが登録されていません。
          </p>
          <Link
            href="/dashboard/add-account"
            className="btn btn-primary"
            style={{
              padding: "12px 32px",
              fontSize: "1.1rem",
              borderRadius: "30px",
            }}
          >
            + 最初のアカウントを追加する
          </Link>
        </div>
      </main>
    );
  }

  const oauthSuccess = searchParams?.get("oauth_success");
  const oauthNotification = oauthSuccess
    ? {
        success: oauthSuccess === "true",
        handle: searchParams?.get("handle") || undefined,
        message: searchParams?.get("message") || undefined,
      }
    : null;

  return (
    <DashboardClient
      initialAccounts={accounts}
      initialSelectedAccountId={effectiveAccountId}
      initialSummary={initialSummary}
      oauthNotification={oauthNotification}
    />
  );
}

export default function DashboardPage() {
  return (
    <Suspense
      fallback={
        <main className="dashboard-main-container">
          <div
            className="glass-panel-dashboard"
            style={{ textAlign: "center", padding: "48px 20px", color: "var(--text-muted)" }}
          >
            読み込み中...
          </div>
        </main>
      }
    >
      <DashboardPageInner />
    </Suspense>
  );
}
