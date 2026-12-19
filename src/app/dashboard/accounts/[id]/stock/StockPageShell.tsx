"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import StockClientPage from "./StockClientPage";
import { useRuntimeAccountId } from "@/lib/clientRouteParam";

export default function StockPageShell({ paramId }: { paramId: string }) {
  const router = useRouter();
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
          ストック管理を読み込み中...
        </div>
      </main>
    );
  }

  return (
    <main className="container" style={{ padding: "20px 10px", maxWidth: "1000px", margin: "0 auto" }}>
      <div style={{ display: "flex", alignItems: "center", gap: "16px", marginBottom: "32px" }}>
        <Link
          href={`/dashboard?accountId=${account.id}`}
          className="btn"
          style={{ background: "rgba(255,255,255,0.1)", padding: "8px 16px", borderRadius: "8px" }}
        >
          ← 戻る
        </Link>
        <h1 style={{ fontSize: "1.75rem", fontWeight: "bold" }}>
          自動ポスト (CSV投稿){" "}
          <span style={{ fontSize: "1rem", color: "var(--text-muted)", fontWeight: "normal" }}>
            - {account.handle}
          </span>
        </h1>
      </div>
      <StockClientPage account={account} initialStocks={[]} />
    </main>
  );
}
