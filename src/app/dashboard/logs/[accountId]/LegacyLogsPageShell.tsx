"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRuntimeAccountId } from "@/lib/clientRouteParam";

export default function LegacyLogsPageShell({ paramAccountId }: { paramAccountId: string }) {
  const router = useRouter();
  const accountId = useRuntimeAccountId(paramAccountId);
  const [account, setAccount] = useState<any>(null);
  const [logs, setLogs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    setLoading(true);
    Promise.all([
      fetch(`/api/accounts/${encodeURIComponent(accountId)}`),
      fetch(`/api/accounts/${encodeURIComponent(accountId)}/logs`),
    ])
      .then(async ([accRes, logsRes]) => {
        if (accRes.status === 401 || logsRes.status === 401) {
          router.replace("/login?error=SessionExpired");
          return;
        }
        if (accRes.status === 404) {
          router.replace("/dashboard");
          return;
        }
        const accData = accRes.ok ? await accRes.json() : null;
        const logsData = logsRes.ok ? await logsRes.json() : [];
        if (!cancelled) {
          setAccount(accData);
          setLogs(Array.isArray(logsData) ? logsData : logsData?.logs || []);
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
      <main className="container" style={{ padding: "20px 10px", maxWidth: "800px" }}>
        <div className="glass-panel" style={{ padding: "32px", textAlign: "center", color: "var(--text-muted)" }}>
          投稿ログを読み込み中...
        </div>
      </main>
    );
  }

  return (
    <main className="container" style={{ padding: "20px 10px", maxWidth: "800px" }}>
      <div className="flex" style={{ justifyContent: "space-between", alignItems: "center", marginBottom: "24px" }}>
        <h1 style={{ fontSize: "1.5rem", fontWeight: "bold" }}>投稿ログ ({account.handle})</h1>
        <Link href="/dashboard" className="btn" style={{ background: "rgba(255,255,255,0.1)" }}>
          戻る
        </Link>
      </div>

      <div className="glass-panel">
        <h2 style={{ fontSize: "1.2rem", marginBottom: "16px", color: "var(--text-muted)" }}>
          最近の活動 (最新50件)
        </h2>

        {logs.length === 0 ? (
          <p style={{ color: "var(--text-muted)" }}>まだ投稿の記録がありません。</p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
            {logs.slice(0, 50).map((log: any) => (
              <div
                key={log.id}
                style={{
                  background: "rgba(0,0,0,0.2)",
                  padding: "16px",
                  borderRadius: "8px",
                  borderLeft: log.status === "SUCCESS" ? "4px solid #10b981" : "4px solid #f43f5e",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "8px" }}>
                  <span style={{ fontWeight: "bold", color: log.status === "SUCCESS" ? "#10b981" : "#f43f5e" }}>
                    {log.status === "SUCCESS" ? "✅ 成功" : "❌ 失敗"}
                  </span>
                  <span style={{ fontSize: "0.8rem", color: "var(--text-muted)" }}>
                    {new Date(log.createdAt).toLocaleString("ja-JP")}
                  </span>
                </div>

                <div style={{ fontSize: "0.9rem", color: "var(--text-muted)" }}>
                  <p>
                    <strong>種類:</strong> {log.postType}
                  </p>
                  {log.targetHandle && (
                    <p>
                      <strong>対象:</strong> @{log.targetHandle}
                    </p>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </main>
  );
}
