"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import QueueClientPage from "./QueueClientPage";
import { useRuntimeAccountId } from "@/lib/clientRouteParam";
import { useAccount } from "@/components/AccountContext";
import { formatAccountLabel } from "@/lib/accountLabel";

export default function QueuePageShell({ paramId }: { paramId: string }) {
  const router = useRouter();
  const { accounts: contextAccounts } = useAccount();
  const accountId = useRuntimeAccountId(paramId);
  const [account, setAccount] = useState<any>(null);
  const [jobs, setJobs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    setLoading(true);
    Promise.all([
      fetch(`/api/accounts/${encodeURIComponent(accountId)}`),
      fetch(`/api/accounts/${encodeURIComponent(accountId)}/queue`),
    ])
      .then(async ([accRes, queueRes]) => {
        if (accRes.status === 401 || queueRes.status === 401) {
          router.replace("/login?error=SessionExpired");
          return;
        }
        if (accRes.status === 404) {
          router.replace("/dashboard");
          return;
        }
        const accData = accRes.ok ? await accRes.json() : null;
        const queueData = queueRes.ok ? await queueRes.json() : null;
        if (!cancelled) {
          setAccount(accData);
          const list = Array.isArray(queueData)
            ? queueData
            : Array.isArray(queueData?.jobs)
            ? queueData.jobs
            : [];
          setJobs(list);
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
      <main className="container" style={{ padding: "30px 20px", maxWidth: "1100px", margin: "0 auto" }}>
        <div className="glass-panel" style={{ padding: "32px", textAlign: "center", color: "var(--text-muted)" }}>
          予約キューを読み込み中...
        </div>
      </main>
    );
  }

  return (
    <main className="container" style={{ padding: "30px 20px", maxWidth: "1100px", margin: "0 auto" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "28px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "16px" }}>
          <Link
            href={`/dashboard?accountId=${account.id}`}
            className="btn"
            style={{ background: "rgba(255,255,255,0.1)", padding: "8px 16px", borderRadius: "8px" }}
          >
            ← ダッシュボードへ戻る
          </Link>
          <h1 style={{ fontSize: "1.75rem", fontWeight: "bold" }}>
            ジョブキュー & 運行管理{" "}
            <span style={{ fontSize: "1rem", color: "var(--text-muted)", fontWeight: "normal" }}>
              - {formatAccountLabel(contextAccounts.find((a) => a.id === account.id) || account)}
            </span>
          </h1>
        </div>
      </div>
      <QueueClientPage account={account} initialJobs={jobs} />
    </main>
  );
}
