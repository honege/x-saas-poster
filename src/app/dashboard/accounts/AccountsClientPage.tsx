"use client";

import React, { useState, useCallback, useEffect } from "react";
import Link from "next/link";
import { useAccount } from "@/components/AccountContext";
import type {
  AccountOverviewItem,
  AccountsOverviewResponse,
} from "@/app/api/accounts/overview/route";
import {
  RefreshCw,
  ExternalLink,
  Users,
  CheckCircle2,
  PauseCircle,
  Layers,
  HardDrive,
  AlertTriangle,
} from "lucide-react";

interface MediaUsageSummary {
  available: boolean;
  totalBytes: number;
  imageCount: number;
  videoCount: number;
  totalFileCount: number;
  cached?: boolean;
  cleanupCandidates?: {
    thresholdDays: number;
    autoDeleteEnabled: boolean;
    candidateCount: number;
    estimatedReclaimableBytes: number;
    note: string;
  };
  errorMessage?: string;
}

function formatJstShort(iso: string | null | undefined): string {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    return d.toLocaleString("ja-JP", {
      timeZone: "Asia/Tokyo",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

function formatBytesReadable(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function getProviderLabel(provider: string): { label: string; color: string; bg: string } {
  if (provider === "TWITTER_APIS") {
    return { label: "TwitterAPIs", color: "#fbbf24", bg: "rgba(245, 158, 11, 0.16)" };
  }
  if (provider === "TWITTERAPI_IO") {
    return { label: "TwitterAPI.io", color: "#c084fc", bg: "rgba(168, 85, 247, 0.16)" };
  }
  return { label: "X公式API", color: "#60a5fa", bg: "rgba(59, 130, 246, 0.16)" };
}

export default function AccountsClientPage({
  initialData,
}: {
  initialData: AccountsOverviewResponse;
}) {
  const { setSelectedAccountId, updateAccountState } = useAccount();

  const [accounts, setAccounts] = useState<AccountOverviewItem[]>(initialData.accounts);
  const [isSystemDispatchEnabled, setIsSystemDispatchEnabled] = useState<boolean>(
    initialData.isSystemDispatchEnabled
  );
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);

  // Per-account toggle lock & error state (isolated per accountId)
  const [togglingMap, setTogglingMap] = useState<Record<string, boolean>>({});
  const [rowErrorMap, setRowErrorMap] = useState<Record<string, string>>({});

  // Compact X-Driver Media Storage Usage (cached 10 min server-side)
  const [mediaUsage, setMediaUsage] = useState<MediaUsageSummary | null>(null);
  const [loadingUsage, setLoadingUsage] = useState(false);

  const fetchMediaUsage = useCallback(async (forceRefresh = false) => {
    setLoadingUsage(true);
    try {
      const res = await fetch(`/api/media/usage${forceRefresh ? "?refresh=1" : ""}`);
      if (res.ok) {
        const data = await res.json();
        setMediaUsage(data);
      }
    } catch {
      // Non-blocking widget
    } finally {
      setLoadingUsage(false);
    }
  }, []);

  useEffect(() => {
    fetchMediaUsage(false);
  }, [fetchMediaUsage]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    setRefreshError(null);
    try {
      const res = await fetch("/api/accounts/overview");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data: AccountsOverviewResponse = await res.json();
      if (!data.success) throw new Error("データ取得に失敗しました。");
      setAccounts(data.accounts);
      setIsSystemDispatchEnabled(data.isSystemDispatchEnabled);
    } catch (err: any) {
      setRefreshError(err?.message || "一覧の更新に失敗しました。");
    } finally {
      setRefreshing(false);
    }
  }, []);

  // Individual normalPostEnabled toggle (NEVER mutates isActive; reverts on error; locks only target row)
  const handleToggleAutoPost = async (account: AccountOverviewItem) => {
    const accountId = account.id;
    if (togglingMap[accountId]) return;

    const previousVal = account.normalPostEnabled;
    const nextVal = !previousVal;

    setTogglingMap((prev) => ({ ...prev, [accountId]: true }));
    setRowErrorMap((prev) => {
      const copy = { ...prev };
      delete copy[accountId];
      return copy;
    });

    try {
      const res = await fetch(`/api/accounts/${accountId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ normalPostEnabled: nextVal }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `保存失敗 (HTTP ${res.status})`);
      }

      const confirmedVal = Boolean(data.normalPostEnabled);
      setAccounts((prev) =>
        prev.map((a) =>
          a.id === accountId
            ? {
                ...a,
                normalPostEnabled: confirmedVal,
                nextScheduledAt: data.nextJob?.scheduledAt ?? a.nextScheduledAt,
              }
            : a
        )
      );
      if (typeof data.isSystemDispatchEnabled === "boolean") {
        setIsSystemDispatchEnabled(data.isSystemDispatchEnabled);
      }
      updateAccountState(accountId, { normalPostEnabled: confirmedVal });
    } catch (err: any) {
      // Revert state cleanly & display error reason on that row only
      setAccounts((prev) =>
        prev.map((a) => (a.id === accountId ? { ...a, normalPostEnabled: previousVal } : a))
      );
      setRowErrorMap((prev) => ({
        ...prev,
        [accountId]: err?.message || "ON/OFFの更新に失敗しました。再試行してください。",
      }));
    } finally {
      setTogglingMap((prev) => ({ ...prev, [accountId]: false }));
    }
  };

  // Dynamic KPIs derived directly from DB data (no hardcoded counts)
  const totalAccounts = accounts.length;
  const autoPostOnCount = accounts.filter((a) => a.normalPostEnabled).length;
  const autoPostOffCount = totalAccounts - autoPostOnCount;
  const totalPendingStocks = accounts.reduce((sum, a) => sum + a.pendingStockCount, 0);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "14px", width: "100%", boxSizing: "border-box" }}>
      {/* Header */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "10px",
          paddingBottom: "10px",
          borderBottom: "1px solid rgba(255, 255, 255, 0.08)",
        }}
      >
        <div>
          <h1 style={{ fontSize: "1.3rem", fontWeight: "bold", color: "#fff", margin: 0, display: "flex", alignItems: "center", gap: "8px" }}>
            <Users style={{ width: "20px", height: "20px", color: "#60a5fa" }} />
            <span>全アカウント一覧</span>
          </h1>
          <p style={{ margin: "3px 0 0 0", fontSize: "0.76rem", color: "var(--text-muted)" }}>
            DB集計表示（X API消費なし）・個別ON/OFFは通常自動投稿（normalPostEnabled）のみ更新します
          </p>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
          <Link
            href="/dashboard/global-settings"
            style={{
              padding: "7px 12px",
              borderRadius: "8px",
              background: "rgba(255, 255, 255, 0.06)",
              border: "1px solid rgba(255, 255, 255, 0.12)",
              color: "#e4e4e7",
              fontSize: "0.8rem",
              fontWeight: "600",
              textDecoration: "none",
            }}
          >
            ⚙️ 一括設定
          </Link>
          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              padding: "7px 12px",
              borderRadius: "8px",
              background: "rgba(59, 130, 246, 0.18)",
              border: "1px solid rgba(59, 130, 246, 0.38)",
              color: "#60a5fa",
              fontSize: "0.8rem",
              fontWeight: "bold",
              cursor: refreshing ? "not-allowed" : "pointer",
            }}
          >
            <RefreshCw
              style={{
                width: "14px",
                height: "14px",
                animation: refreshing ? "spin 1s linear infinite" : "none",
              }}
            />
            <span>{refreshing ? "更新中..." : "更新"}</span>
          </button>
        </div>
      </div>

      {/* System Dispatch Halt Notice (separate from normalPostEnabled) */}
      {!isSystemDispatchEnabled && (
        <div
          style={{
            padding: "9px 12px",
            borderRadius: "8px",
            background: "rgba(245, 158, 11, 0.12)",
            border: "1px solid rgba(245, 158, 11, 0.35)",
            color: "#fcd34d",
            fontSize: "0.8rem",
            display: "flex",
            alignItems: "center",
            gap: "8px",
          }}
        >
          <AlertTriangle style={{ width: "16px", height: "16px", flexShrink: 0 }} />
          <span>
            システム全体送信停止ガードが有効（X_API_DISPATCH_ENABLED ≠ true）のため、個別スイッチをONにしても実投稿は保留されます。
          </span>
        </div>
      )}

      {refreshError && (
        <div
          role="alert"
          style={{
            padding: "9px 12px",
            borderRadius: "8px",
            background: "rgba(239, 68, 68, 0.14)",
            border: "1px solid rgba(239, 68, 68, 0.35)",
            color: "#fca5a5",
            fontSize: "0.82rem",
          }}
        >
          ⚠️ {refreshError}
        </div>
      )}

      {/* Top 4 Compact KPI Cards */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
          gap: "10px",
        }}
      >
        <div style={{ padding: "12px 14px", borderRadius: "10px", background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.08)", borderLeft: "3px solid #3b82f6" }}>
          <div style={{ fontSize: "0.74rem", color: "#a1a1aa", display: "flex", alignItems: "center", gap: "5px" }}>
            <Users style={{ width: "13px", height: "13px", color: "#60a5fa" }} />
            登録アカウント総数
          </div>
          <div style={{ fontSize: "1.35rem", fontWeight: "bold", color: "#fff", marginTop: "4px" }}>
            {totalAccounts} <span style={{ fontSize: "0.76rem", fontWeight: "normal", color: "#a1a1aa" }}>件</span>
          </div>
        </div>

        <div style={{ padding: "12px 14px", borderRadius: "10px", background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.08)", borderLeft: "3px solid #10b981" }}>
          <div style={{ fontSize: "0.74rem", color: "#a1a1aa", display: "flex", alignItems: "center", gap: "5px" }}>
            <CheckCircle2 style={{ width: "13px", height: "13px", color: "#34d399" }} />
            通常自動投稿 ON
          </div>
          <div style={{ fontSize: "1.35rem", fontWeight: "bold", color: "#34d399", marginTop: "4px" }}>
            {autoPostOnCount} <span style={{ fontSize: "0.76rem", fontWeight: "normal", color: "#a1a1aa" }}>件</span>
          </div>
        </div>

        <div style={{ padding: "12px 14px", borderRadius: "10px", background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.08)", borderLeft: "3px solid #71717a" }}>
          <div style={{ fontSize: "0.74rem", color: "#a1a1aa", display: "flex", alignItems: "center", gap: "5px" }}>
            <PauseCircle style={{ width: "13px", height: "13px", color: "#a1a1aa" }} />
            通常自動投稿 OFF
          </div>
          <div style={{ fontSize: "1.35rem", fontWeight: "bold", color: "#d4d4d8", marginTop: "4px" }}>
            {autoPostOffCount} <span style={{ fontSize: "0.76rem", fontWeight: "normal", color: "#a1a1aa" }}>件</span>
          </div>
        </div>

        <div style={{ padding: "12px 14px", borderRadius: "10px", background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.08)", borderLeft: "3px solid #f59e0b" }}>
          <div style={{ fontSize: "0.74rem", color: "#a1a1aa", display: "flex", alignItems: "center", gap: "5px" }}>
            <Layers style={{ width: "13px", height: "13px", color: "#fbbf24" }} />
            未投稿ストック合計
          </div>
          <div style={{ fontSize: "1.35rem", fontWeight: "bold", color: "#fbbf24", marginTop: "4px" }}>
            {totalPendingStocks} <span style={{ fontSize: "0.76rem", fontWeight: "normal", color: "#a1a1aa" }}>件</span>
          </div>
        </div>
      </div>

      {/* Compact X-Driver Media Storage Usage Strip (User-scoped x-driver/{userId}/ ONLY) */}
      <div
        style={{
          padding: "9px 12px",
          borderRadius: "9px",
          background: "rgba(255,255,255,0.025)",
          border: "1px solid rgba(255,255,255,0.07)",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "8px",
          fontSize: "0.78rem",
          color: "#d4d4d8",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: "5px", fontWeight: "bold", color: "#93c5fd" }}>
            <HardDrive style={{ width: "14px", height: "14px" }} />
            メディア保存容量（X-Driver専用領域）
          </span>
          {mediaUsage?.available ? (
            <>
              <span>使用量: <strong>{formatBytesReadable(mediaUsage.totalBytes)}</strong></span>
              <span>画像: <strong>{mediaUsage.imageCount}</strong></span>
              <span>動画: <strong>{mediaUsage.videoCount}</strong></span>
              <span>合計: <strong>{mediaUsage.totalFileCount}件</strong></span>
              {mediaUsage.cleanupCandidates && (
                <span style={{ color: "#a1a1aa" }}>
                  ・30日経過整理候補: {mediaUsage.cleanupCandidates.candidateCount}件（自動削除OFF）
                </span>
              )}
            </>
          ) : (
            <span style={{ color: "#a1a1aa" }}>
              {loadingUsage ? "集計中..." : mediaUsage?.errorMessage || "集計情報なし"}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => fetchMediaUsage(true)}
          disabled={loadingUsage}
          style={{
            padding: "3px 9px",
            borderRadius: "6px",
            background: "rgba(255,255,255,0.06)",
            border: "1px solid rgba(255,255,255,0.12)",
            color: "#d4d4d8",
            fontSize: "0.72rem",
            cursor: loadingUsage ? "not-allowed" : "pointer",
          }}
        >
          {loadingUsage ? "集計中..." : "容量再集計"}
        </button>
      </div>

      {/* Account Compact Rows (PC ~100-130px horizontal card / Mobile 1-col card, zero horizontal overflow) */}
      {accounts.length === 0 ? (
        <div
          className="glass-panel"
          style={{ padding: "36px 16px", textAlign: "center", borderStyle: "dashed" }}
        >
          <p style={{ color: "#e4e4e7", fontWeight: "bold", marginBottom: "8px" }}>
            登録されているXアカウントがありません
          </p>
          <Link
            href="/dashboard/add-account"
            className="btn btn-primary"
            style={{ padding: "8px 16px", borderRadius: "8px", textDecoration: "none", fontSize: "0.85rem" }}
          >
            ＋ アカウントを追加
          </Link>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          {accounts.map((acc) => {
            const isToggling = Boolean(togglingMap[acc.id]);
            const rowErr = rowErrorMap[acc.id];
            const providerMeta = getProviderLabel(acc.postingApiProvider);
            const effectiveBlockedNote =
              !acc.isActive
                ? "アカウント無効"
                : acc.postingApiProvider !== "OFFICIAL"
                  ? "外部API停止ガード"
                  : !isSystemDispatchEnabled
                    ? "全体停止中"
                    : null;

            return (
              <div
                key={acc.id}
                data-testid={`account-overview-row-${acc.id}`}
                style={{
                  padding: "10px 14px",
                  borderRadius: "10px",
                  background: "rgba(24, 24, 27, 0.72)",
                  border: "1px solid rgba(255, 255, 255, 0.08)",
                  borderLeft: acc.normalPostEnabled ? "3px solid #10b981" : "3px solid rgba(255,255,255,0.18)",
                  display: "flex",
                  flexDirection: "column",
                  gap: "7px",
                  boxSizing: "border-box",
                  width: "100%",
                }}
              >
                {/* Row Top: Identity + Badges + ON/OFF Toggle + Key Metrics + Quick Links */}
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    flexWrap: "wrap",
                    gap: "10px",
                  }}
                >
                  {/* Account Identity & Status Badges */}
                  <div style={{ display: "flex", alignItems: "center", gap: "9px", flexWrap: "wrap", minWidth: 0 }}>
                    <div
                      style={{
                        width: "30px",
                        height: "30px",
                        borderRadius: "50%",
                        background: "linear-gradient(135deg, #2563eb, #6366f1)",
                        color: "#fff",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontWeight: "bold",
                        fontSize: "0.82rem",
                        flexShrink: 0,
                      }}
                    >
                      {acc.handle.charAt(0).toUpperCase()}
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                      <span style={{ fontWeight: "bold", color: "#fff", fontSize: "0.94rem" }}>
                        @{acc.handle}
                      </span>

                      <span
                        style={{
                          fontSize: "11px",
                          padding: "1px 7px",
                          borderRadius: "999px",
                          background: acc.isActive ? "rgba(16,185,129,0.14)" : "rgba(239,68,68,0.16)",
                          color: acc.isActive ? "#34d399" : "#f87171",
                          border: acc.isActive ? "1px solid rgba(16,185,129,0.3)" : "1px solid rgba(239,68,68,0.3)",
                          fontWeight: "600",
                        }}
                      >
                        {acc.isActive ? "有効" : "無効"}
                      </span>

                      <span
                        style={{
                          fontSize: "11px",
                          padding: "1px 7px",
                          borderRadius: "999px",
                          background: providerMeta.bg,
                          color: providerMeta.color,
                          fontWeight: "600",
                        }}
                      >
                        {providerMeta.label}
                      </span>

                      {effectiveBlockedNote && (
                        <span
                          style={{
                            fontSize: "11px",
                            padding: "1px 7px",
                            borderRadius: "999px",
                            background: "rgba(245, 158, 11, 0.14)",
                            color: "#fcd34d",
                            border: "1px solid rgba(245, 158, 11, 0.3)",
                          }}
                        >
                          {effectiveBlockedNote}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Right Controls: Individual normalPostEnabled Toggle + Stock + Next Job + Links */}
                  <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
                    {/* Individual Auto-Post Toggle (normalPostEnabled ONLY) */}
                    <button
                      type="button"
                      role="switch"
                      aria-checked={acc.normalPostEnabled}
                      aria-label={`@${acc.handle} の通常自動投稿を${acc.normalPostEnabled ? "OFF" : "ON"}にする`}
                      disabled={isToggling}
                      onClick={() => handleToggleAutoPost(acc)}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "6px",
                        padding: "5px 11px",
                        borderRadius: "999px",
                        border: acc.normalPostEnabled
                          ? "1px solid rgba(16, 185, 129, 0.5)"
                          : "1px solid rgba(255, 255, 255, 0.18)",
                        background: acc.normalPostEnabled
                          ? "rgba(16, 185, 129, 0.2)"
                          : "rgba(255, 255, 255, 0.06)",
                        color: isToggling ? "#fbbf24" : acc.normalPostEnabled ? "#34d399" : "#a1a1aa",
                        fontSize: "0.78rem",
                        fontWeight: "bold",
                        cursor: isToggling ? "wait" : "pointer",
                        whiteSpace: "nowrap",
                      }}
                    >
                      <span>{isToggling ? "⏳ 保存中" : acc.normalPostEnabled ? "● 自動投稿 ON" : "○ 自動投稿 OFF"}</span>
                    </button>

                    <span style={{ fontSize: "0.78rem", color: "#d4d4d8", whiteSpace: "nowrap" }}>
                      未投稿 <strong style={{ color: "#fbbf24" }}>{acc.pendingStockCount}</strong>件
                    </span>

                    <span style={{ fontSize: "0.76rem", color: "#a1a1aa", whiteSpace: "nowrap" }}>
                      次回: <strong style={{ color: acc.nextScheduledAt ? "#93c5fd" : "#71717a" }}>
                        {acc.nextScheduledAt ? formatJstShort(acc.nextScheduledAt) : "予約なし"}
                      </strong>
                    </span>

                    {/* Quick Navigation Links */}
                    <div style={{ display: "flex", alignItems: "center", gap: "5px", flexWrap: "wrap" }}>
                      <Link
                        href={`/dashboard/accounts/${acc.id}/stock`}
                        onClick={() => setSelectedAccountId(acc.id)}
                        style={{
                          padding: "4px 8px",
                          borderRadius: "6px",
                          background: "rgba(59, 130, 246, 0.14)",
                          border: "1px solid rgba(59, 130, 246, 0.28)",
                          color: "#93c5fd",
                          fontSize: "0.74rem",
                          fontWeight: "600",
                          textDecoration: "none",
                        }}
                      >
                        ストック
                      </Link>
                      <Link
                        href={`/dashboard/accounts/${acc.id}/timeline`}
                        onClick={() => setSelectedAccountId(acc.id)}
                        style={{
                          padding: "4px 8px",
                          borderRadius: "6px",
                          background: "rgba(255, 255, 255, 0.06)",
                          border: "1px solid rgba(255, 255, 255, 0.12)",
                          color: "#e4e4e7",
                          fontSize: "0.74rem",
                          fontWeight: "600",
                          textDecoration: "none",
                        }}
                      >
                        タイムライン
                      </Link>
                      <Link
                        href={`/dashboard/settings/${acc.id}`}
                        onClick={() => setSelectedAccountId(acc.id)}
                        style={{
                          padding: "4px 8px",
                          borderRadius: "6px",
                          background: "rgba(255, 255, 255, 0.06)",
                          border: "1px solid rgba(255, 255, 255, 0.12)",
                          color: "#e4e4e7",
                          fontSize: "0.74rem",
                          fontWeight: "600",
                          textDecoration: "none",
                        }}
                      >
                        設定
                      </Link>
                    </div>
                  </div>
                </div>

                {/* Row Bottom: Latest Successful Post (2-line compact preview + X link) */}
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "10px",
                    paddingTop: "5px",
                    borderTop: "1px solid rgba(255, 255, 255, 0.05)",
                    fontSize: "0.78rem",
                    flexWrap: "wrap",
                  }}
                >
                  {acc.latestSuccessPost ? (
                    <>
                      <div style={{ display: "flex", alignItems: "baseline", gap: "8px", minWidth: 0, flex: 1 }}>
                        <span style={{ color: "#94a3b8", fontSize: "0.72rem", whiteSpace: "nowrap", flexShrink: 0 }}>
                          最新成功: {formatJstShort(acc.latestSuccessPost.postedAt)}
                        </span>
                        <span
                          style={{
                            color: "#e4e4e7",
                            overflow: "hidden",
                            display: "-webkit-box",
                            WebkitLineClamp: 2,
                            WebkitBoxOrient: "vertical",
                            wordBreak: "break-word",
                            lineHeight: "1.4",
                          }}
                        >
                          {acc.latestSuccessPost.contentPreview}
                        </span>
                      </div>
                      <a
                        href={acc.latestSuccessPost.postUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "3px",
                          color: "#60a5fa",
                          fontSize: "0.74rem",
                          fontWeight: "600",
                          textDecoration: "none",
                          whiteSpace: "nowrap",
                          flexShrink: 0,
                        }}
                      >
                        <span>Xで見る</span>
                        <ExternalLink style={{ width: "11px", height: "11px" }} />
                      </a>
                    </>
                  ) : (
                    <span style={{ color: "#71717a", fontSize: "0.75rem" }}>投稿履歴なし</span>
                  )}
                </div>

                {/* Row-scoped error feedback if toggle failed */}
                {rowErr && (
                  <div style={{ fontSize: "0.74rem", color: "#fca5a5" }}>
                    ⚠️ {rowErr}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
