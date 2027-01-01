"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Settings } from "lucide-react";
import SettingsClientPage from "./SettingsClientPage";
import { useRuntimeAccountId } from "@/lib/clientRouteParam";
import { useAccount } from "@/components/AccountContext";
import { formatAccountLabel } from "@/lib/accountLabel";

export default function SettingsPageShell({ paramAccountId }: { paramAccountId: string }) {
  const router = useRouter();
  const { accounts: contextAccounts } = useAccount();
  const accountId = useRuntimeAccountId(paramAccountId);
  const [account, setAccount] = useState<any>(null);
  const [stockSummary, setStockSummary] = useState<{ unposted: number; total: number }>({
    unposted: 0,
    total: 0,
  });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    setLoading(true);
    Promise.all([
      fetch(`/api/accounts/${encodeURIComponent(accountId)}`),
      fetch(`/api/accounts/${encodeURIComponent(accountId)}/summary`),
      fetch(`/api/global-settings`),
    ])
      .then(async ([accRes, sumRes, globalRes]) => {
        if (accRes.status === 401) {
          router.replace("/login?error=SessionExpired");
          return;
        }
        if (accRes.status === 404) {
          router.replace("/dashboard");
          return;
        }
        const accData = accRes.ok ? await accRes.json() : null;
        const sumData = sumRes.ok ? await sumRes.json() : null;
        const globalData = globalRes.ok ? await globalRes.json() : null;
        if (!cancelled && accData) {
          setAccount({
            ...accData,
            hasGlobalTwitterApisKey: Boolean(
              accData.hasGlobalTwitterApisKey ??
                globalData?.hasGlobalTwitterApisKey ??
                globalData?.globalKeys?.hasGlobalTwitterApisKey
            ),
            hasGlobalTwitterApiIoKey: Boolean(
              accData.hasGlobalTwitterApiIoKey ??
                globalData?.hasGlobalTwitterApiIoKey ??
                globalData?.globalKeys?.hasGlobalTwitterApiIoKey
            ),
          });
          setStockSummary({
            unposted: Number(sumData?.stats?.unpostedStockCount ?? 0),
            total: Number(sumData?.stats?.totalStockCount ?? 0),
          });
          setLoading(false);
        } else if (!cancelled) {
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
      <main className="container" style={{ padding: "20px 10px", maxWidth: "700px", margin: "0 auto" }}>
        <div className="glass-panel" style={{ padding: "32px", textAlign: "center", color: "var(--text-muted)" }}>
          アカウント設定を読み込み中...
        </div>
      </main>
    );
  }

  return (
    <main className="container" style={{ padding: "20px 10px", maxWidth: "700px", margin: "0 auto" }}>
      <div className="flex" style={{ justifyContent: "space-between", alignItems: "center", marginBottom: "16px", gap: "10px", flexWrap: "wrap" }}>
        <h1 style={{ fontSize: "1.25rem", fontWeight: 700, display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
          <Settings size={18} color="#60a5fa" />
          アカウント設定
          <span style={{ fontSize: "0.9rem", color: "var(--text-muted)", fontWeight: 500 }}>
            {formatAccountLabel(contextAccounts.find((a) => a.id === account.id) || account)}
          </span>
        </h1>
        <Link
          href={`/dashboard?accountId=${account.id}`}
          className="btn"
          style={{
            background: "rgba(255,255,255,0.06)",
            border: "1px solid rgba(255,255,255,0.12)",
            padding: "7px 12px",
            borderRadius: "10px",
            fontSize: "0.8rem",
          }}
        >
          <ArrowLeft size={14} />
          戻る
        </Link>
      </div>

      <SettingsClientPage
        account={account}
        accountId={account.id}
        stockSummary={stockSummary}
      />
    </main>
  );
}
