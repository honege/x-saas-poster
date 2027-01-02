"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Settings2 } from "lucide-react";
import GlobalSettingsClientPage, {
  GlobalAccountItem,
} from "./GlobalSettingsClientPage";

interface GlobalSettingsPayload {
  hasGlobalTwitterApisKey?: boolean;
  hasGlobalTwitterApiIoKey?: boolean;
  globalKeys?: {
    hasGlobalTwitterApisKey: boolean;
    hasGlobalTwitterApiIoKey: boolean;
  };
  accounts: GlobalAccountItem[];
}

export default function GlobalSettingsPage() {
  const [data, setData] = useState<GlobalSettingsPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/global-settings")
      .then(async (res) => {
        if (!res.ok) throw new Error("一括設定の取得に失敗しました");
        return res.json();
      })
      .then((json) => {
        if (!cancelled) setData(json);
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
      style={{ padding: "20px 10px", maxWidth: "780px", margin: "0 auto" }}
    >
      <div
        className="flex"
        style={{
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: "20px",
          flexWrap: "wrap",
          gap: "12px",
        }}
      >
        <div>
          <h1 style={{ fontSize: "1.3rem", fontWeight: 700, margin: 0, display: "flex", alignItems: "center", gap: "8px" }}>
            <Settings2 size={18} color="#60a5fa" />
            一括設定
          </h1>
          <p
            style={{
              fontSize: "0.8rem",
              color: "var(--text-muted)",
              margin: "4px 0 0 0",
            }}
          >
            共通APIキー管理は「システム設定」へ移動しました。複数アカウントへの設定一括適用を行えます。
          </p>
        </div>
        <Link
          href="/dashboard"
          className="btn"
          style={{
            background: "rgba(255,255,255,0.06)",
            border: "1px solid rgba(255,255,255,0.12)",
            padding: "7px 12px",
            borderRadius: "10px",
            fontSize: "0.8rem",
            textDecoration: "none",
          }}
        >
          <ArrowLeft size={14} />
          ダッシュボード
        </Link>
      </div>

      {error ? (
        <div className="glass-panel" style={{ padding: "24px", color: "#fca5a5" }}>
          {error}
        </div>
      ) : !data ? (
        <div
          className="glass-panel"
          style={{ padding: "32px", textAlign: "center", color: "var(--text-muted)" }}
        >
          一括設定を読み込み中...
        </div>
      ) : (
        <GlobalSettingsClientPage
          initialHasGlobalTwitterApisKey={Boolean(
            data.hasGlobalTwitterApisKey ?? data.globalKeys?.hasGlobalTwitterApisKey
          )}
          initialHasGlobalTwitterApiIoKey={Boolean(
            data.hasGlobalTwitterApiIoKey ?? data.globalKeys?.hasGlobalTwitterApiIoKey
          )}
          initialAccounts={data.accounts || []}
        />
      )}
    </main>
  );
}
