"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import TargetClientPage from "./TargetClientPage";
import { useRuntimeAccountId } from "@/lib/clientRouteParam";
import { useAccount } from "@/components/AccountContext";
import { formatAccountLabel } from "@/lib/accountLabel";

export default function TargetsPageShell({ paramAccountId }: { paramAccountId: string }) {
  const router = useRouter();
  const { accounts: contextAccounts } = useAccount();
  const accountId = useRuntimeAccountId(paramAccountId);
  const [account, setAccount] = useState<any>(null);
  const [targets, setTargets] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    setLoading(true);
    Promise.all([
      fetch(`/api/accounts/${encodeURIComponent(accountId)}`),
      fetch(`/api/accounts/${encodeURIComponent(accountId)}/targets`),
    ])
      .then(async ([accRes, tgtRes]) => {
        if (accRes.status === 401 || tgtRes.status === 401) {
          router.replace("/login?error=SessionExpired");
          return;
        }
        if (accRes.status === 404) {
          router.replace("/dashboard");
          return;
        }
        const accData = accRes.ok ? await accRes.json() : null;
        const tgtData = tgtRes.ok ? await tgtRes.json() : [];
        if (!cancelled) {
          setAccount(accData);
          setTargets(Array.isArray(tgtData) ? tgtData : tgtData?.targets || []);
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
          ターゲット設定を読み込み中...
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
          style={{ padding: "8px 16px", background: "rgba(255,255,255,0.1)", borderRadius: "8px" }}
        >
          ← 戻る
        </Link>
        <h1 style={{ fontSize: "1.75rem", fontWeight: "bold" }}>
          ライバル観察（追撃自動リプ）{" "}
          <span style={{ fontSize: "1rem", color: "var(--text-muted)" }}>
            - {formatAccountLabel(contextAccounts.find((a) => a.id === account.id) || account)}
          </span>
        </h1>
      </div>
      <TargetClientPage account={account} initialTargets={targets} />
    </main>
  );
}
