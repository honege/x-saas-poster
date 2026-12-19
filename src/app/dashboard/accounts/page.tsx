"use client";

import React, { useEffect, useState } from "react";
import type { AccountsOverviewResponse } from "@/types/accountsOverview";
import AccountsClientPage from "./AccountsClientPage";

export default function AccountsOverviewPage() {
  const [initialOverview, setInitialOverview] =
    useState<AccountsOverviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/accounts/overview")
      .then(async (res) => {
        if (!res.ok) throw new Error("アカウント一覧の取得に失敗しました");
        return res.json();
      })
      .then((data) => {
        if (!cancelled) setInitialOverview(data);
      })
      .catch((err) => {
        if (!cancelled) setError(err?.message || "読み込みエラー");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <main
      className="container"
      style={{
        padding: "14px 12px",
        maxWidth: "1200px",
        margin: "0 auto",
        boxSizing: "border-box",
        overflowX: "hidden",
      }}
    >
      {error ? (
        <div className="glass-panel" style={{ padding: "24px", color: "#fca5a5" }}>
          {error}
        </div>
      ) : !initialOverview ? (
        <div
          className="glass-panel"
          style={{ padding: "32px", textAlign: "center", color: "var(--text-muted)" }}
        >
          全アカウント一覧を読み込み中...
        </div>
      ) : (
        <AccountsClientPage initialData={initialOverview} />
      )}
    </main>
  );
}
