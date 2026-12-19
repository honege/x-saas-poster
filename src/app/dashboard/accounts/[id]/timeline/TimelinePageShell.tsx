"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import TimelineClientPage from "./TimelineClientPage";
import { useRuntimeAccountId } from "@/lib/clientRouteParam";

export default function TimelinePageShell({ paramId }: { paramId: string }) {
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
      <main className="container" style={{ padding: "12px 10px", maxWidth: "880px", margin: "0 auto" }}>
        <div className="glass-panel" style={{ padding: "32px", textAlign: "center", color: "var(--text-muted)" }}>
          タイムラインを読み込み中...
        </div>
      </main>
    );
  }

  return (
    <main
      className="container"
      style={{
        padding: "12px 10px",
        maxWidth: "880px",
        margin: "0 auto",
        boxSizing: "border-box",
        overflowX: "hidden",
      }}
    >
      <TimelineClientPage account={account} />
    </main>
  );
}
