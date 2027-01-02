"use client";

import React, { useEffect, useState } from "react";
import { Settings } from "lucide-react";
import SystemSettingsClientPage from "./SystemSettingsClientPage";

interface SystemSettingsPayload {
  hasGlobalTwitterApisKey?: boolean;
  hasGlobalTwitterApiIoKey?: boolean;
  hasGeminiApiKey?: boolean;
  aiRewriteLevel?: "mild" | "standard" | "creative";
  globalKeys?: {
    hasGlobalTwitterApisKey: boolean;
    hasGlobalTwitterApiIoKey: boolean;
    hasGeminiApiKey?: boolean;
  };
}

export default function SystemSettingsPage() {
  const [data, setData] = useState<SystemSettingsPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/global-settings")
      .then(async (res) => {
        if (!res.ok) throw new Error("システム設定の取得に失敗しました");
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

  const normalizedLevel =
    data?.aiRewriteLevel === "mild" || data?.aiRewriteLevel === "creative"
      ? data.aiRewriteLevel
      : "standard";

  return (
    <main
      className="dashboard-main-container"
      style={{ maxWidth: "780px", margin: "0 auto", padding: "16px 12px 28px" }}
    >
      <div style={{ marginBottom: "14px" }}>
        <h1
          style={{
            fontSize: "1.25rem",
            fontWeight: 700,
            margin: "0 0 3px 0",
            display: "flex",
            alignItems: "center",
            gap: "8px",
            color: "#f8fafc",
          }}
        >
          <Settings size={20} color="#60a5fa" style={{ flexShrink: 0 }} />
          <span>システム設定</span>
        </h1>
        <p style={{ fontSize: "0.75rem", color: "var(--text-muted)", margin: 0 }}>
          ログインユーザー共通の設定を管理します
        </p>
      </div>

      {error ? (
        <div
          className="glass-panel"
          style={{ padding: "18px", textAlign: "center", color: "#f87171", fontSize: "0.86rem" }}
        >
          {error}
        </div>
      ) : !data ? (
        <div
          className="glass-panel"
          style={{ padding: "18px", textAlign: "center", color: "var(--text-muted)", fontSize: "0.86rem" }}
        >
          システム設定を読み込み中...
        </div>
      ) : (
        <SystemSettingsClientPage
          initialHasGlobalTwitterApisKey={Boolean(
            data.hasGlobalTwitterApisKey ?? data.globalKeys?.hasGlobalTwitterApisKey
          )}
          initialHasGlobalTwitterApiIoKey={Boolean(
            data.hasGlobalTwitterApiIoKey ?? data.globalKeys?.hasGlobalTwitterApiIoKey
          )}
          initialHasGeminiApiKey={Boolean(
            data.hasGeminiApiKey ?? data.globalKeys?.hasGeminiApiKey
          )}
          initialAiRewriteLevel={normalizedLevel}
        />
      )}
    </main>
  );
}
