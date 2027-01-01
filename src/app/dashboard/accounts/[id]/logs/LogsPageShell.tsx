"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import LogsClientPage from "./LogsClientPage";
import { useRuntimeAccountId } from "@/lib/clientRouteParam";
import { useAccount } from "@/components/AccountContext";
import { formatAccountLabel } from "@/lib/accountLabel";

export default function LogsPageShell({ paramId }: { paramId: string }) {
  const router = useRouter();
  const { accounts: contextAccounts } = useAccount();
  const accountId = useRuntimeAccountId(paramId);
  const [account, setAccount] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    setLoading(true);
    fetch(`/api/accounts/${encodeURIComponent(accountId)}`)
      .then(async (res) => {
        if (res.status === 401) {
          router.replace("/login?error=SessionExpired");
          return null;
        }
        if (res.status === 404) {
          router.replace("/dashboard");
          return null;
        }
        if (!res.ok) return null;
        return res.json();
      })
      .then((data) => {
        if (!cancelled) {
          setAccount(data);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [accountId, router]);

  if (loading || !account) {
    return (
      <main className="container" style={{ padding: "20px 10px", maxWidth: "1000px", margin: "0 auto" }}>
        <div className="glass-panel" style={{ padding: "32px", textAlign: "center", color: "var(--text-muted)" }}>
          ログを読み込み中...
        </div>
      </main>
    );
  }

  return (
    <main className="container" style={{ padding: "20px 10px", maxWidth: "1000px", margin: "0 auto" }}>
      <div style={{ display: "flex", alignItems: "center", gap: "16px", marginBottom: "32px", flexWrap: "wrap" }}>
        <Link
          href={`/dashboard/accounts/${account.id}/timeline`}
          className="btn"
          style={{
            background: "rgba(59, 130, 246, 0.2)",
            color: "#60a5fa",
            border: "1px solid rgba(59, 130, 246, 0.4)",
            padding: "8px 16px",
            borderRadius: "8px",
            textDecoration: "none",
          }}
        >
          ⏱️ タイムラインへ
        </Link>
        <Link
          href={`/dashboard?accountId=${account.id}`}
          className="btn"
          style={{ background: "rgba(255,255,255,0.1)", padding: "8px 16px", borderRadius: "8px", textDecoration: "none" }}
        >
          ← ダッシュボード
        </Link>
        <h1 style={{ fontSize: "1.75rem", fontWeight: "bold" }}>
          システム詳細ログ{" "}
          <span style={{ fontSize: "1rem", color: "var(--text-muted)", fontWeight: "normal" }}>
            - {formatAccountLabel(contextAccounts.find((a) => a.id === account.id) || account)}
          </span>
        </h1>
      </div>
      <LogsClientPage account={account} />
    </main>
  );
}
