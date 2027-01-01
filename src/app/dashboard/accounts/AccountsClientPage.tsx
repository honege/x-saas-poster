"use client";

import React, { useState, useCallback } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAccount } from "@/components/AccountContext";
import { AccountSwitcherBar } from "@/components/AccountSwitcherBar";
import type {
  AccountOverviewItem,
  AccountsOverviewResponse,
} from "@/types/accountsOverview";
import {
  Users,
  Settings,
  Plus,
  ChevronLeft,
  ChevronRight,
  History,
  ArrowRight,
  Calendar,
  Eye,
  HardDrive,
  RefreshCw,
} from "lucide-react";

const ACCOUNTS_PER_PAGE = 10;

interface MediaUsageSummary {
  available: boolean;
  totalBytes: number;
  imageCount: number;
  videoCount: number;
  totalFileCount: number;
  errorMessage?: string;
}

function formatShortDate(iso?: string | null): string {
  if (!iso) return "登録日不明";
  try {
    const d = new Date(iso);
    const nowYear = new Date().getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    const hh = String(d.getHours()).padStart(2, "0");
    const mi = String(d.getMinutes()).padStart(2, "0");
    return d.getFullYear() === nowYear
      ? `${mm}/${dd} ${hh}:${mi}`
      : `${d.getFullYear()}/${mm}/${dd} ${hh}:${mi}`;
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

export default function AccountsClientPage({
  initialData,
}: {
  initialData: AccountsOverviewResponse;
}) {
  const router = useRouter();
  const { setSelectedAccountId, updateAccountState } = useAccount();

  const [accounts, setAccounts] = useState<AccountOverviewItem[]>(initialData.accounts || []);
  const [totalStocksServer, setTotalStocksServer] = useState<number | null>(
    typeof initialData.summary?.totalStocks === "number" ? initialData.summary.totalStocks : null
  );
  const [currentPage, setCurrentPage] = useState(0);

  // Per-account toggle lock & error state (isolated per accountId)
  const [togglingMap, setTogglingMap] = useState<Record<string, boolean>>({});
  const [rowErrorMap, setRowErrorMap] = useState<Record<string, string>>({});

  // Media storage summary moved into default-closed collapsible section (zero initial fetch!)
  const [mediaUsage, setMediaUsage] = useState<MediaUsageSummary | null>(null);
  const [mediaUsageLoading, setMediaUsageLoading] = useState(false);

  const loadMediaUsage = useCallback(async (forceRefresh = false) => {
    setMediaUsageLoading(true);
    try {
      const qs = forceRefresh ? "?refresh=1" : "";
      const res = await fetch(`/api/media/usage${qs}`);
      if (res.ok) {
        const json: MediaUsageSummary = await res.json();
        setMediaUsage(json);
      } else {
        setMediaUsage({
          available: false,
          totalBytes: 0,
          imageCount: 0,
          videoCount: 0,
          totalFileCount: 0,
          errorMessage: "容量集計を取得できませんでした",
        });
      }
    } catch {
      setMediaUsage({
        available: false,
        totalBytes: 0,
        imageCount: 0,
        videoCount: 0,
        totalFileCount: 0,
        errorMessage: "通信エラー",
      });
    } finally {
      setMediaUsageLoading(false);
    }
  }, []);

  // Individual normalPostEnabled toggle (NEVER mutates isActive; reverts on error; locks only target row)
  const handleToggleAutoPost = async (account: AccountOverviewItem) => {
    if (togglingMap[account.id]) return;
    const prevEnabled = account.normalPostEnabled;
    const nextEnabled = !prevEnabled;

    setTogglingMap((m) => ({ ...m, [account.id]: true }));
    setRowErrorMap((m) => {
      const next = { ...m };
      delete next[account.id];
      return next;
    });

    try {
      const res = await fetch(`/api/accounts/${encodeURIComponent(account.id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ normalPostEnabled: nextEnabled }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData?.error || "保存に失敗しました");
      }

      const data = await res.json();
      const confirmed = Boolean(data.normalPostEnabled);
      setAccounts((prev) =>
        prev.map((a) =>
          a.id === account.id
            ? {
                ...a,
                normalPostEnabled: confirmed,
              }
            : a
        )
      );
      updateAccountState(account.id, { normalPostEnabled: confirmed });
      if (typeof totalStocksServer === "number") {
        setTotalStocksServer(totalStocksServer);
      }
    } catch (err: any) {
      setRowErrorMap((m) => ({
        ...m,
        [account.id]: err?.message || "更新に失敗しました",
      }));
    } finally {
      setTogglingMap((m) => ({ ...m, [account.id]: false }));
    }
  };

  const activeAutoPostCount = accounts.filter((a) => a.normalPostEnabled).length;
  const totalStocksCount =
    totalStocksServer !== null
      ? totalStocksServer
      : accounts.reduce((sum, a) => sum + (a.totalStockCount ?? a.pendingStockCount ?? 0), 0);

  const totalPages = Math.max(1, Math.ceil(accounts.length / ACCOUNTS_PER_PAGE));
  const safeCurrentPage = Math.min(currentPage, totalPages - 1);
  const pageAccounts = accounts.slice(
    safeCurrentPage * ACCOUNTS_PER_PAGE,
    (safeCurrentPage + 1) * ACCOUNTS_PER_PAGE
  );

  const handleOpenDashboard = (accountId: string) => {
    setSelectedAccountId(accountId);
    router.push(`/dashboard?accountId=${encodeURIComponent(accountId)}`);
  };

  const handleOpenTimeline = (accountId: string) => {
    setSelectedAccountId(accountId);
    router.push(`/dashboard/accounts/${encodeURIComponent(accountId)}/timeline`);
  };

  return (
    <div style={{ maxWidth: "960px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "10px", width: "100%", boxSizing: "border-box" }}>
      {/* ① Title & Subtitle + ② Account Switcher + ③ 2-Column Action Buttons */}
      <header style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
        <div style={{ minWidth: 0 }}>
          <h1 style={{ fontSize: "1.25rem", fontWeight: 700, margin: "0 0 2px 0", display: "flex", alignItems: "center", gap: "8px", color: "#f8fafc" }}>
            <Users size={20} color="#60a5fa" style={{ flexShrink: 0 }} />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>アカウント一覧</span>
          </h1>
          <p style={{ color: "var(--text-muted)", fontSize: "0.75rem", margin: 0, lineHeight: 1.35 }}>
            登録アカウントの稼働状況・投稿・ストックを一元管理
          </p>
        </div>

        <AccountSwitcherBar
          label="アカウント切り替え"
          onSelectAccount={(id) => {
            setSelectedAccountId(id);
            router.push(`/dashboard?accountId=${encodeURIComponent(id)}`);
          }}
        />

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px", width: "100%" }}>
          <Link
            href="/dashboard/global-settings"
            className="at-action-btn"
            style={{
              background: "rgba(59, 130, 246, 0.18)",
              border: "1px solid rgba(59, 130, 246, 0.4)",
              color: "#93c5fd",
              fontWeight: 700,
            }}
          >
            <Settings size={15} color="#60a5fa" style={{ flexShrink: 0 }} />
            <span>全アカウント一括設定</span>
          </Link>
          <Link
            href="/dashboard/add-account"
            className="at-action-btn at-action-btn-primary"
            style={{ fontWeight: 700 }}
          >
            <Plus size={15} style={{ flexShrink: 0 }} />
            <span>新規アカウント追加</span>
          </Link>
        </div>
      </header>

      {/* ④ Three-Column Stats Overview (Direct Auto-Threads parity, X-Driver navy/blue palette) */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "6px" }}>
        <div
          className="glass-panel"
          style={{
            padding: "8px 10px",
            borderRadius: "12px",
            borderLeft: "3px solid #3b82f6",
            minWidth: 0,
          }}
        >
          <p style={{ margin: 0, fontSize: "0.68rem", fontWeight: 600, color: "#94a3b8", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            連携アカウント
          </p>
          <p style={{ margin: "2px 0 0 0", fontSize: "1.25rem", fontWeight: 700, color: "#f8fafc", lineHeight: 1.15, whiteSpace: "nowrap" }}>
            {accounts.length}
            <span style={{ fontSize: "0.68rem", fontWeight: 400, color: "#94a3b8", marginLeft: "2px" }}>件</span>
          </p>
        </div>

        <div
          className="glass-panel"
          style={{
            padding: "8px 10px",
            borderRadius: "12px",
            borderLeft: "3px solid #10b981",
            minWidth: 0,
          }}
        >
          <p style={{ margin: 0, fontSize: "0.68rem", fontWeight: 600, color: "#94a3b8", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            自動投稿稼働中
          </p>
          <p style={{ margin: "2px 0 0 0", fontSize: "1.25rem", fontWeight: 700, color: "#34d399", lineHeight: 1.15, whiteSpace: "nowrap" }}>
            {activeAutoPostCount}
            <span style={{ fontSize: "0.68rem", fontWeight: 400, color: "#94a3b8", marginLeft: "2px" }}>/{accounts.length}</span>
          </p>
        </div>

        <div
          className="glass-panel"
          style={{
            padding: "8px 10px",
            borderRadius: "12px",
            borderLeft: "3px solid #f59e0b",
            minWidth: 0,
          }}
        >
          <p style={{ margin: 0, fontSize: "0.68rem", fontWeight: 600, color: "#94a3b8", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            合計ストック
          </p>
          <p style={{ margin: "2px 0 0 0", fontSize: "1.25rem", fontWeight: 700, color: "#fcd34d", lineHeight: 1.15, whiteSpace: "nowrap" }}>
            {totalStocksCount}
            <span style={{ fontSize: "0.68rem", fontWeight: 400, color: "#94a3b8", marginLeft: "2px" }}>件</span>
          </p>
        </div>
      </div>

      {/* ⑤ List Header + Pagination Row */}
      {accounts.length === 0 ? (
        <div className="glass-panel" style={{ padding: "32px 16px", textAlign: "center", color: "#94a3b8", fontSize: "0.88rem" }}>
          アカウントがまだ連携されていません。
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", padding: "0 2px" }}>
            <h2 style={{ margin: 0, fontSize: "0.9rem", fontWeight: 700, color: "#f8fafc", display: "flex", alignItems: "center", gap: "6px", minWidth: 0 }}>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>登録アカウント一覧</span>
              <span style={{ fontSize: "0.7rem", background: "rgba(255,255,255,0.1)", padding: "1px 7px", borderRadius: "9999px", color: "#cbd5e1", fontWeight: 500, flexShrink: 0 }}>
                {accounts.length}件
              </span>
            </h2>
            <div style={{ display: "flex", alignItems: "center", gap: "4px", flexShrink: 0 }}>
              <button
                type="button"
                onClick={() => setCurrentPage((p) => Math.max(0, p - 1))}
                disabled={safeCurrentPage === 0}
                aria-label="前のページ"
                style={{
                  padding: "4px",
                  borderRadius: "8px",
                  background: "rgba(255,255,255,0.05)",
                  border: "1px solid rgba(255,255,255,0.1)",
                  color: safeCurrentPage === 0 ? "#475569" : "#e2e8f0",
                  cursor: safeCurrentPage === 0 ? "not-allowed" : "pointer",
                  display: "inline-flex",
                }}
              >
                <ChevronLeft size={16} />
              </button>
              <span style={{ fontSize: "0.75rem", fontFamily: "monospace", fontWeight: 700, color: "#cbd5e1", minWidth: "32px", textAlign: "center" }}>
                {safeCurrentPage + 1}/{totalPages}
              </span>
              <button
                type="button"
                onClick={() => setCurrentPage((p) => Math.min(totalPages - 1, p + 1))}
                disabled={safeCurrentPage >= totalPages - 1}
                aria-label="次のページ"
                style={{
                  padding: "4px",
                  borderRadius: "8px",
                  background: "rgba(255,255,255,0.05)",
                  border: "1px solid rgba(255,255,255,0.1)",
                  color: safeCurrentPage >= totalPages - 1 ? "#475569" : "#e2e8f0",
                  cursor: safeCurrentPage >= totalPages - 1 ? "not-allowed" : "pointer",
                  display: "inline-flex",
                }}
              >
                <ChevronRight size={16} />
              </button>
            </div>
          </div>

          {/* ⑥ Compact 3-Row Account Cards (Direct Auto-Threads parity) */}
          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            {pageAccounts.map((acc) => {
              const isToggling = Boolean(togglingMap[acc.id]);
              const cleanHandle = acc.handle.replace(/^@/, "");
              const displayName = typeof acc.displayName === "string" ? acc.displayName.trim() : "";
              const primaryLabel = displayName !== "" ? displayName : `@${cleanHandle}`;
              const handleLabel = `@${cleanHandle}`;
              const rowError = rowErrorMap[acc.id];

              return (
                <div
                  key={acc.id}
                  onClick={() => handleOpenDashboard(acc.id)}
                  className="glass-panel"
                  style={{
                    position: "relative",
                    overflow: "hidden",
                    padding: "10px 12px 10px 14px",
                    borderRadius: "14px",
                    cursor: "pointer",
                    display: "flex",
                    flexDirection: "column",
                    gap: "6px",
                    border: "1px solid rgba(255, 255, 255, 0.1)",
                  }}
                >
                  {/* Left Status Accent Bar */}
                  <div
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "4px",
                      height: "100%",
                      background: acc.normalPostEnabled ? "#10b981" : "#475569",
                    }}
                  />

                  {/* Row 1: Display Name (Left) & Auto-Post ON/OFF (Right) */}
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", minWidth: 0 }}>
                    <span
                      style={{
                        fontWeight: 700,
                        fontSize: "1rem",
                        color: "#f8fafc",
                        lineHeight: 1.25,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                        minWidth: 0,
                      }}
                    >
                      {primaryLabel}
                    </span>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={acc.normalPostEnabled}
                      aria-label={`${handleLabel} の自動投稿を切り替え`}
                      disabled={isToggling}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleToggleAutoPost(acc);
                      }}
                      className="at-onoff-pill"
                      data-checked={acc.normalPostEnabled ? "true" : "false"}
                    >
                      {isToggling ? "…" : acc.normalPostEnabled ? "ON" : "OFF"}
                    </button>
                  </div>

                  {/* Row 2: @handle (only when distinct from Row 1 display name) & My Timeline Button (Right) */}
                  <div style={{ display: "flex", alignItems: "center", justifyContent: displayName !== "" ? "space-between" : "flex-end", gap: "8px", minWidth: 0 }}>
                    {displayName !== "" && (
                      <span
                        style={{
                          fontSize: "0.78rem",
                          fontWeight: 500,
                          color: "#60a5fa",
                          fontFamily: "monospace",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          minWidth: 0,
                        }}
                      >
                        {handleLabel}
                      </span>
                    )}

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleOpenTimeline(acc.id);
                      }}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "4px",
                        padding: "4px 9px",
                        borderRadius: "8px",
                        background: "rgba(59, 130, 246, 0.14)",
                        border: "1px solid rgba(59, 130, 246, 0.32)",
                        color: "#93c5fd",
                        fontSize: "0.72rem",
                        fontWeight: 700,
                        cursor: "pointer",
                        whiteSpace: "nowrap",
                        flexShrink: 0,
                      }}
                    >
                      <History size={13} style={{ flexShrink: 0 }} />
                      <span>マイタイムライン</span>
                      <ArrowRight size={12} style={{ flexShrink: 0 }} />
                    </button>
                  </div>

                  {/* Row 3: Registered Date (Left) & Impressions (Right, DB-only, no X API call) */}
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", fontSize: "0.74rem", paddingTop: "2px", minWidth: 0 }}>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: "4px", color: "#cbd5e1", fontFamily: "monospace", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 }}>
                      <Calendar size={13} color="#60a5fa" style={{ flexShrink: 0 }} />
                      <span>{formatShortDate(acc.createdAt)}</span>
                    </span>

                    <span style={{ display: "inline-flex", alignItems: "center", gap: "4px", color: "#94a3b8", whiteSpace: "nowrap", flexShrink: 0 }}>
                      <Eye size={13} color="#34d399" style={{ flexShrink: 0 }} />
                      <span>インプ 不明</span>
                    </span>
                  </div>

                  {rowError && (
                    <div style={{ fontSize: "0.72rem", color: "#f87171", fontWeight: 600 }}>
                      {rowError}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Media Storage Usage (Preserved inside default-closed collapsible at bottom, zero initial fetch!) */}
      <details
        className="at-accordion"
        style={{ marginTop: "6px" }}
        onToggle={(e) => {
          const open = (e.currentTarget as HTMLDetailsElement).open;
          if (open && !mediaUsage && !mediaUsageLoading) {
            loadMediaUsage(false);
          }
        }}
      >
        <summary
          className="at-accordion-trigger"
          style={{ listStyle: "none", fontSize: "0.78rem", fontWeight: 600, color: "#94a3b8" }}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
            <HardDrive size={14} color="#60a5fa" />
            メディア保存容量
          </span>
        </summary>
        <div className="at-accordion-body" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap", fontSize: "0.76rem", color: "#cbd5e1" }}>
          {mediaUsageLoading ? (
            <span>集計中…</span>
          ) : mediaUsage?.available ? (
            <span>
              合計 <strong style={{ color: "#f8fafc" }}>{formatBytesReadable(mediaUsage.totalBytes)}</strong>（画像 {mediaUsage.imageCount}件 / 動画 {mediaUsage.videoCount}件）
            </span>
          ) : (
            <span style={{ color: "#94a3b8" }}>{mediaUsage?.errorMessage || "未取得"}</span>
          )}
          <button
            type="button"
            disabled={mediaUsageLoading}
            onClick={() => loadMediaUsage(true)}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "4px",
              padding: "4px 10px",
              borderRadius: "8px",
              background: "rgba(59, 130, 246, 0.14)",
              border: "1px solid rgba(59, 130, 246, 0.3)",
              color: "#93c5fd",
              fontSize: "0.72rem",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            <RefreshCw size={12} /> 再集計
          </button>
        </div>
      </details>
    </div>
  );
}
