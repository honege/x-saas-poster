"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import Link from "next/link";
import {
  FlaskConical,
  Settings,
  FileText,
  Clock,
  CalendarClock,
  ScrollText,
  Target,
  Zap,
  CheckCircle2,
  Rocket,
  Layers,
} from "lucide-react";
import { useAccount, XAccountSummary } from "@/components/AccountContext";
import { AccountSwitcherBar } from "@/components/AccountSwitcherBar";

export type AccountStats = {
  unpostedStockCount: number;
  postedStockCount: number;
  totalStockCount: number;
  nextJob: {
    id: string;
    scheduledAt: string;
    status: string;
  } | null;
};

export type AccountSummaryData = {
  accountId: string;
  handle: string;
  isActive: boolean;
  normalPostEnabled: boolean;
  hasCredentials: boolean;
  autoReplyEnabled: boolean;
  targetCount: number;
  stats: AccountStats;
  postingApiProvider?: string;
  monthlyStats?: {
    successCount: number;
    failedCount: number;
    estimatedCost: string;
    provider?: string;
  };
};

type Props = {
  initialAccounts: XAccountSummary[];
  initialSelectedAccountId: string;
  initialSummary: AccountSummaryData | null;
  oauthNotification?: {
    success: boolean;
    message?: string;
    handle?: string;
  } | null;
};

export default function DashboardClient({
  initialAccounts,
  initialSelectedAccountId,
  initialSummary,
  oauthNotification,
}: Props) {
  const {
    accounts: contextAccounts,
    selectedAccountId: contextSelectedId,
    setSelectedAccountId,
    updateAccountState,
  } = useAccount();

  const accounts = contextAccounts.length > 0 ? contextAccounts : initialAccounts;

  // Active account ID with fallback
  const activeAccountId = contextSelectedId || initialSelectedAccountId || (accounts.length > 0 ? accounts[0].id : "");

  // Cache for instant account switching (0ms response)
  const summaryCache = useRef<Record<string, AccountSummaryData>>({});
  const inFlightFetchRef = useRef<Record<string, Promise<AccountSummaryData | null> | undefined>>({});
  const abortControllerRef = useRef<AbortController | null>(null);

  // Helper to synthesize instant interim summary from in-memory account data (0ms, 0 data bleed)
  const getInterimSummary = useCallback((acc: XAccountSummary): AccountSummaryData => ({
    accountId: acc.id,
    handle: acc.handle,
    isActive: acc.isActive ?? true,
    normalPostEnabled: Boolean(acc.normalPostEnabled),
    hasCredentials: Boolean(acc.hasCredentials),
    autoReplyEnabled: Boolean(acc.autoReplyEnabled),
    postingApiProvider: "OFFICIAL",
    targetCount: 0,
    monthlyStats: {
      successCount: 0,
      failedCount: 0,
      estimatedCost: "公式BYOK（X社直接請求）",
      provider: "OFFICIAL",
    },
    stats: {
      unpostedStockCount: 0,
      postedStockCount: 0,
      totalStockCount: 0,
      nextJob: null,
    },
  }), []);
  
  // Initialize cache with initial server-rendered summary
  if (initialSummary && !summaryCache.current[initialSummary.accountId]) {
    summaryCache.current[initialSummary.accountId] = initialSummary;
  }

  // Active account metadata from accounts list (always synchronously available)
  const activeAccount = accounts.find((a) => a.id === activeAccountId) || accounts[0];

  const [currentSummary, setCurrentSummary] = useState<AccountSummaryData | null>(() => {
    if (summaryCache.current[activeAccountId]) return summaryCache.current[activeAccountId];
    if (initialSummary && initialSummary.accountId === activeAccountId) return initialSummary;
    if (activeAccount) return getInterimSummary(activeAccount);
    return null;
  });
  const [loadingSummary, setLoadingSummary] = useState(false);
  const [togglingPost, setTogglingPost] = useState(false);
  const [toggleFeedback, setToggleFeedback] = useState<{ text: string; type: "success" | "error" } | null>(null);

  // Effective normalPostEnabled status: strictly scoped to activeAccountId
  const isAutoPostEnabled = (currentSummary && currentSummary.accountId === activeAccountId)
    ? currentSummary.normalPostEnabled
    : Boolean(activeAccount?.normalPostEnabled);

  // Debounce & race condition refs
  const lastToggleTimeRef = useRef(0);
  const toggleTargetAccountRef = useRef<string | null>(null);

  // Instant 1-tap Auto-Post ON/OFF toggle and save
  const handleToggleAutoPost = async () => {
    if (!activeAccountId || togglingPost) return;

    const now = Date.now();
    if (now - lastToggleTimeRef.current < 400) return;
    lastToggleTimeRef.current = now;

    const targetAccountId = activeAccountId;
    toggleTargetAccountRef.current = targetAccountId;
    const nextState = !isAutoPostEnabled;

    // Immediate visual feedback (<20ms): show "保存中…" without falsely confirming ON/OFF
    setTogglingPost(true);
    setToggleFeedback(null);

    try {
      const res = await fetch(`/api/accounts/${targetAccountId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ normalPostEnabled: nextState }),
      });

      if (res.ok) {
        const data = await res.json();
        const confirmedState = Boolean(data.normalPostEnabled);
        const updatedNextJob = data.nextJob || null;

        // Race condition check: verify user is still targeting this account
        if (toggleTargetAccountRef.current === targetAccountId) {
          // Update summary ONLY after DB confirms save
          setCurrentSummary((prev) => {
            if (!prev || prev.accountId !== targetAccountId) return prev;
            return {
              ...prev,
              normalPostEnabled: confirmedState,
              stats: {
                ...prev.stats,
                nextJob: updatedNextJob,
              },
            };
          });

          if (summaryCache.current[targetAccountId]) {
            summaryCache.current[targetAccountId].normalPostEnabled = confirmedState;
            summaryCache.current[targetAccountId].stats.nextJob = updatedNextJob;
          }

          updateAccountState(targetAccountId, { normalPostEnabled: confirmedState });

          setToggleFeedback({
            text: confirmedState ? "✓ 自動投稿をONに設定しました" : "✓ 自動投稿を停止（OFF）しました",
            type: "success",
          });

          setTimeout(() => {
            setToggleFeedback((f) => (f?.type === "success" ? null : f));
          }, 4000);

          // If turned ON, quietly revalidate summary after 1.5s to pick up schedule jobs from background coordinator
          if (confirmedState) {
            setTimeout(() => {
              if (latestRequestedAccountIdRef.current === targetAccountId) {
                fetch(`/api/accounts/${targetAccountId}/summary`)
                  .then((r) => (r.ok ? r.json() : null))
                  .then((fresh) => {
                    if (fresh && latestRequestedAccountIdRef.current === targetAccountId) {
                      summaryCache.current[targetAccountId] = fresh;
                      setCurrentSummary((curr) => (curr?.accountId === targetAccountId ? fresh : curr));
                    }
                  })
                  .catch(() => {});
              }
            }, 1500);
          }
        }
      } else {
        setToggleFeedback({
          text: "保存できませんでした。再試行してください",
          type: "error",
        });
      }
    } catch (err) {
      console.error("[Dashboard] Toggle auto-post failed:", err);
      setToggleFeedback({
        text: "通信エラー: 保存できませんでした。再試行してください",
        type: "error",
      });
    } finally {
      setTogglingPost(false);
    }
  };

  // Request race condition prevention tracker
  const latestRequestedAccountIdRef = useRef<string>(activeAccountId);

  // Fetch summary for account with in-flight deduplication & request cancellation
  const fetchSummary = useCallback(async (accountId: string) => {
    if (!accountId) return null;
    latestRequestedAccountIdRef.current = accountId;

    // 1. If already cached, display immediately (0ms)
    if (summaryCache.current[accountId]) {
      if (latestRequestedAccountIdRef.current === accountId) {
        setCurrentSummary(summaryCache.current[accountId]);
        setLoadingSummary(false);
      }
      return summaryCache.current[accountId];
    }

    // 2. In-flight deduplication: if already fetching for this account, reuse promise
    const existingPromise = inFlightFetchRef.current[accountId];
    if (existingPromise) {
      return existingPromise;
    }

    // 3. Abort previous stale request
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setLoadingSummary(true);

    const promise = (async () => {
      try {
        const res = await fetch(`/api/accounts/${accountId}/summary`, {
          signal: controller.signal,
        });
        if (res.ok) {
          const data: AccountSummaryData = await res.json();
          summaryCache.current[accountId] = data;
          // Strictly guard: ONLY update if user is still on this account
          if (latestRequestedAccountIdRef.current === accountId) {
            setCurrentSummary(data);
          }
          return data;
        }
      } catch (err: any) {
        if (err?.name !== "AbortError") {
          console.error("[Dashboard] Failed to fetch summary:", err);
        }
      } finally {
        delete inFlightFetchRef.current[accountId];
        if (latestRequestedAccountIdRef.current === accountId) {
          setLoadingSummary(false);
        }
      }
      return null;
    })();

    inFlightFetchRef.current[accountId] = promise;
    return promise;
  }, []);

  // When activeAccountId changes, fetch or update summary (single driver of network fetch)
  useEffect(() => {
    if (!activeAccountId) return;
    latestRequestedAccountIdRef.current = activeAccountId;

    // Check cache first
    if (summaryCache.current[activeAccountId]) {
      setCurrentSummary(summaryCache.current[activeAccountId]);
      setLoadingSummary(false);
    } else {
      // Show interim summary immediately so UI updates in <10ms with zero stale data
      const targetAcc = accounts.find((a) => a.id === activeAccountId);
      if (targetAcc) {
        setCurrentSummary(getInterimSummary(targetAcc));
      }
      fetchSummary(activeAccountId);
    }
  }, [activeAccountId, fetchSummary, accounts, getInterimSummary]);

  // Handle instant account switch on tap
  const handleAccountSelect = (accountId: string) => {
    if (accountId === activeAccountId) return;

    // 1. Instantly update context (synchronous state update -> 0ms UI response)
    setSelectedAccountId(accountId);

    // 2. Instantly update URL shallowly without full page reload
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("accountId", accountId);
      window.history.replaceState(null, "", url.pathname + url.search);
    } catch (e) {}

    // 3. Immediately display cached or interim summary (0ms) without firing duplicate network fetch
    if (summaryCache.current[accountId]) {
      setCurrentSummary(summaryCache.current[accountId]);
      setLoadingSummary(false);
    } else {
      const targetAcc = accounts.find((a) => a.id === accountId);
      if (targetAcc) {
        setCurrentSummary(getInterimSummary(targetAcc));
        setLoadingSummary(true);
      }
    }
  };

  if (!activeAccount) {
    return (
      <main className="dashboard-main-container">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "24px" }}>
          <h1 style={{ fontSize: "1.75rem", fontWeight: "bold", color: "#fff" }}>ダッシュボード</h1>
        </div>
        <div className="glass-panel-dashboard" style={{ textAlign: "center", padding: "60px 20px" }}>
          <p style={{ color: "var(--text-muted)", marginBottom: "24px", fontSize: "1.1rem" }}>
            まだXアカウントが登録されていません。
          </p>
          <Link
            href="/dashboard/add-account"
            className="btn btn-primary"
            style={{ padding: "12px 32px", fontSize: "1.1rem", borderRadius: "30px" }}
          >
            + 最初のアカウントを追加する
          </Link>
        </div>
      </main>
    );
  }

  // Format next job scheduled time
  const nextJob = currentSummary?.stats?.nextJob;
  let nextJobDisplay = "予約なし (同期またはCron待機)";
  if (nextJob) {
    const scheduledDate = new Date(nextJob.scheduledAt);
    const now = new Date();
    const diffMin = Math.round((scheduledDate.getTime() - now.getTime()) / 60000);
    const timeStr = scheduledDate.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
    const dateStr = scheduledDate.toLocaleDateString("ja-JP", { month: "numeric", day: "numeric" });
    nextJobDisplay = `${dateStr} ${timeStr} ${diffMin > 0 ? `(あと${diffMin}分)` : "(間もなく実行)"}`;
  }

  // Compute operational stats
  const unpostedStockCount = currentSummary?.stats?.unpostedStockCount ?? 0;
  const postedStockCount = currentSummary?.stats?.postedStockCount ?? 0;
  const totalStockCount = currentSummary?.stats?.totalStockCount ?? 0;

  return (
    <main className="dashboard-main-container">
      {/* Main Dashboard Panel */}
      <div className="glass-panel-dashboard" style={{ position: "relative", overflow: "hidden" }}>
        {/* Left Status Accent Bar (Auto-Threads style) */}
        <div
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            width: "4px",
            height: "100%",
            background: activeAccount.isActive
              ? isAutoPostEnabled
                ? "linear-gradient(to bottom, #10b981, #34d399)"
                : "linear-gradient(to bottom, #8b5cf6, #22d3ee)"
              : "#64748b",
            transition: "background 0.2s ease",
          }}
        />

        {/* OAuth Success Notification */}
        {oauthNotification && (
          <div
            style={{
              marginBottom: "14px",
              padding: "10px 14px",
              borderRadius: "12px",
              background: "rgba(16, 185, 129, 0.14)",
              border: "1px solid rgba(16, 185, 129, 0.35)",
              color: "#34d399",
              display: "flex",
              alignItems: "center",
              gap: "10px",
              wordBreak: "break-word",
            }}
          >
            <CheckCircle2 size={18} style={{ flexShrink: 0 }} />
            <div>
              <div style={{ fontWeight: 700, fontSize: "0.875rem" }}>Xアカウント連携が完了しました</div>
              <div style={{ fontSize: "0.8rem", opacity: 0.9 }}>
                {oauthNotification.message || `${oauthNotification.handle || ""} の認証に成功しました。`}
              </div>
            </div>
          </div>
        )}

        {/* Compact Dropdown Account Switcher (Auto-Threads AccountSwitcherBar parity) */}
        {accounts.length > 0 && (
          <div
            style={{
              marginBottom: "14px",
              paddingBottom: "12px",
              borderBottom: "1px solid rgba(255,255,255,0.08)",
            }}
          >
            <AccountSwitcherBar
              accounts={accounts}
              selectedAccountId={activeAccountId}
              onSelectAccount={handleAccountSelect}
              label="アカウント"
            />
          </div>
        )}

        {/* Compact Account Header */}
        <div className="account-card-header">
          <div className="account-header-info">
            <div className="account-title-row">
              <h2
                style={{
                  fontSize: "1.25rem",
                  fontWeight: 700,
                  color: "#fff",
                  margin: 0,
                  wordBreak: "break-word",
                }}
              >
                {activeAccount.handle ? `@${activeAccount.handle.replace(/^@/, "")}` : "アカウント"}
              </h2>
            </div>
          </div>

          {/* Test Post & Basic Settings Action Buttons */}
          <div className="account-header-actions">
            <Link
              href={`/dashboard/settings/${activeAccount.id}#test-post`}
              className="btn"
              style={{
                background: "rgba(124, 58, 237, 0.18)",
                color: "#c4b5fd",
                border: "1px solid rgba(139, 92, 246, 0.35)",
                padding: "7px 12px",
                borderRadius: "10px",
                fontSize: "0.8rem",
                fontWeight: 600,
                whiteSpace: "nowrap",
              }}
            >
              <FlaskConical size={14} />
              テスト投稿
            </Link>
            <Link
              href={`/dashboard/settings/${activeAccount.id}`}
              className="btn"
              style={{
                background: "rgba(255,255,255,0.06)",
                border: "1px solid rgba(255,255,255,0.12)",
                color: "#e5e7eb",
                padding: "7px 12px",
                borderRadius: "10px",
                fontSize: "0.8rem",
                fontWeight: 600,
                whiteSpace: "nowrap",
              }}
            >
              <Settings size={14} />
              基本設定
            </Link>
          </div>
        </div>

        {/* Auto-Post Setting Card (Auto-Threads exact pill toggle switch) */}
        <div
          className="autopost-toggle-card"
          data-enabled={isAutoPostEnabled ? "true" : "false"}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "10px", minWidth: 0 }}>
            <div
              style={{
                width: "34px",
                height: "34px",
                borderRadius: "10px",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                background: isAutoPostEnabled ? "rgba(16, 185, 129, 0.18)" : "rgba(255,255,255,0.06)",
                color: isAutoPostEnabled ? "#34d399" : "#9ca3af",
                border: `1px solid ${isAutoPostEnabled ? "rgba(16, 185, 129, 0.35)" : "rgba(255,255,255,0.1)"}`,
                flexShrink: 0,
              }}
            >
              <Zap size={16} />
            </div>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: "0.88rem", fontWeight: 700, color: "#fff", lineHeight: 1.25 }}>
                自動投稿設定
              </div>
              <div
                style={{
                  fontSize: "0.75rem",
                  color: toggleFeedback
                    ? toggleFeedback.type === "success"
                      ? "#34d399"
                      : "#f87171"
                    : togglingPost
                      ? "#fbbf24"
                      : isAutoPostEnabled
                        ? "#6ee7b7"
                        : "#9ca3af",
                  marginTop: "2px",
                  wordBreak: "break-word",
                }}
              >
                {toggleFeedback
                  ? toggleFeedback.text
                  : togglingPost
                    ? "保存中…"
                    : isAutoPostEnabled
                      ? "稼働中（ON）"
                      : "停止中（OFF）"}
              </div>
            </div>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={isAutoPostEnabled}
            aria-label="自動投稿を切り替え"
            onClick={handleToggleAutoPost}
            disabled={togglingPost}
            className="at-switch"
            data-checked={isAutoPostEnabled ? "true" : "false"}
          >
            <span className="at-switch-thumb" />
          </button>
        </div>

        {/* Compact 3-Column Stats Strip */}
        <div className="dashboard-stats-grid">
          {/* Stat 1: Unposted Stock */}
          <div className="dashboard-stat-card">
            <div style={{ fontSize: "0.72rem", color: "var(--text-muted)", marginBottom: "3px", display: "flex", alignItems: "center", gap: "5px" }}>
              <FileText size={12} color="#a78bfa" />
              未投稿ストック
            </div>
            <div style={{ fontWeight: 700, fontSize: "1.2rem", color: "#fff", lineHeight: 1.2 }}>
              {loadingSummary && !currentSummary ? (
                <span style={{ fontSize: "0.85rem", color: "var(--text-muted)" }}>集計中…</span>
              ) : (
                <>
                  {unpostedStockCount}
                  <span style={{ fontSize: "0.75rem", color: "var(--text-muted)", fontWeight: 500, marginLeft: "4px" }}>
                    件
                  </span>
                </>
              )}
            </div>
            <div style={{ fontSize: "0.7rem", color: "var(--text-muted)", marginTop: "2px" }}>
              合計 {totalStockCount}件
            </div>
          </div>

          {/* Stat 2: Posted Stock */}
          <div className="dashboard-stat-card">
            <div style={{ fontSize: "0.72rem", color: "var(--text-muted)", marginBottom: "3px", display: "flex", alignItems: "center", gap: "5px" }}>
              <Layers size={12} color="#22d3ee" />
              投稿済み
            </div>
            <div style={{ fontWeight: 700, fontSize: "1.2rem", color: "#fff", lineHeight: 1.2 }}>
              {loadingSummary && !currentSummary ? (
                <span style={{ fontSize: "0.85rem", color: "var(--text-muted)" }}>集計中…</span>
              ) : (
                <>
                  {postedStockCount}
                  <span style={{ fontSize: "0.75rem", color: "var(--text-muted)", fontWeight: 500, marginLeft: "4px" }}>
                    件
                  </span>
                </>
              )}
            </div>
            <div style={{ fontSize: "0.7rem", color: "var(--text-muted)", marginTop: "2px" }}>
              今月成功 {currentSummary?.monthlyStats?.successCount ?? 0}件
            </div>
          </div>

          {/* Stat 3: Next Post Schedule */}
          <div className="dashboard-stat-card dashboard-stat-card-wide">
            <div style={{ fontSize: "0.72rem", color: "var(--text-muted)", marginBottom: "3px", display: "flex", alignItems: "center", gap: "5px" }}>
              <CalendarClock size={12} color="#fbbf24" />
              次回投稿予定
            </div>
            <div
              style={{
                fontWeight: 700,
                fontSize: "0.88rem",
                color: nextJob ? "#fcd34d" : "#9ca3af",
                lineHeight: 1.3,
                wordBreak: "break-word",
              }}
            >
              {loadingSummary && !currentSummary ? "照合中…" : nextJobDisplay}
            </div>
            <div style={{ fontSize: "0.7rem", color: "var(--text-muted)", marginTop: "2px" }}>
              {nextJob ? "予約キュー待機中" : "投稿時間設定で生成"}
            </div>
          </div>
        </div>

        {/* Monthly API Usage Strip (Compact) */}
        <div
          style={{
            marginBottom: "14px",
            padding: "9px 12px",
            borderRadius: "10px",
            background: "rgba(0,0,0,0.22)",
            border: "1px solid rgba(255,255,255,0.06)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "6px 12px",
            fontSize: "0.75rem",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <span style={{ color: "#c4b5fd", fontWeight: 700 }}>
              {currentSummary?.postingApiProvider === "TWITTER_APIS" ? "TwitterAPIs" : "X公式API"}
            </span>
            <span style={{ color: "rgba(255,255,255,0.18)" }}>|</span>
            <span style={{ color: "var(--text-muted)" }}>
              成功 <strong style={{ color: "#34d399" }}>{currentSummary?.monthlyStats?.successCount ?? 0}</strong>
            </span>
            <span style={{ color: "rgba(255,255,255,0.18)" }}>|</span>
            <span style={{ color: "var(--text-muted)" }}>
              失敗{" "}
              <strong style={{ color: (currentSummary?.monthlyStats?.failedCount ?? 0) > 0 ? "#f87171" : "#9ca3af" }}>
                {currentSummary?.monthlyStats?.failedCount ?? 0}
              </strong>
            </span>
          </div>

          <div style={{ color: "var(--text-muted)", fontSize: "0.72rem" }}>
            概算: <strong style={{ color: "#e5e7eb" }}>{currentSummary?.monthlyStats?.estimatedCost || "公式BYOK（X社直接請求）"}</strong>
          </div>
        </div>

        {/* Core Operation Action Grid */}
        <div style={{ marginBottom: "12px" }}>
          <h3
            style={{
              fontSize: "0.85rem",
              fontWeight: 700,
              color: "#d1d5db",
              marginBottom: "8px",
              display: "flex",
              alignItems: "center",
              gap: "6px",
            }}
          >
            <Rocket size={14} color="#a78bfa" />
            メインメニュー
          </h3>
          <div className="dashboard-action-grid">
            {/* Action 1: Stock Management */}
            <Link
              href={`/dashboard/accounts/${activeAccount.id}/stock`}
              className="dashboard-action-card"
              style={{
                background: "rgba(16, 185, 129, 0.08)",
                borderColor: "rgba(16, 185, 129, 0.25)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <FileText size={16} color="#34d399" />
                <span style={{ fontSize: "0.92rem", fontWeight: 700, color: "#fff" }}>投稿ストック</span>
              </div>
              <span style={{ fontSize: "0.76rem", color: "#9ca3af", lineHeight: 1.35 }}>
                CSV取り込み・ストック編集・削除
              </span>
            </Link>

            {/* Action 2: Schedule Settings */}
            <Link
              href={`/dashboard/settings/${activeAccount.id}`}
              className="dashboard-action-card"
              style={{
                background: "rgba(124, 58, 237, 0.1)",
                borderColor: "rgba(139, 92, 246, 0.28)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <Clock size={16} color="#a78bfa" />
                <span style={{ fontSize: "0.92rem", fontWeight: 700, color: "#fff" }}>投稿時間設定</span>
              </div>
              <span style={{ fontSize: "0.76rem", color: "#9ca3af", lineHeight: 1.35 }}>
                24時間グリッド・投稿順序・揺らぎ
              </span>
            </Link>

            {/* Action 3: Job Queue */}
            <Link
              href={`/dashboard/accounts/${activeAccount.id}/queue`}
              className="dashboard-action-card"
              style={{
                background: "rgba(245, 158, 11, 0.08)",
                borderColor: "rgba(245, 158, 11, 0.25)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <CalendarClock size={16} color="#fbbf24" />
                <span style={{ fontSize: "0.92rem", fontWeight: 700, color: "#fff" }}>予約キュー</span>
              </div>
              <span style={{ fontSize: "0.76rem", color: "#9ca3af", lineHeight: 1.35 }}>
                実行待機Job・スケジュール確認
              </span>
            </Link>

            {/* Action 4: Logs */}
            <Link
              href={`/dashboard/accounts/${activeAccount.id}/logs`}
              className="dashboard-action-card"
              style={{
                background: "rgba(34, 211, 238, 0.07)",
                borderColor: "rgba(34, 211, 238, 0.24)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <ScrollText size={16} color="#22d3ee" />
                <span style={{ fontSize: "0.92rem", fontWeight: 700, color: "#fff" }}>履歴ログ</span>
              </div>
              <span style={{ fontSize: "0.76rem", color: "#9ca3af", lineHeight: 1.35 }}>
                成功・失敗ログ・自動削除結果
              </span>
            </Link>
          </div>
        </div>

        {/* Extended / Suspended Features Accordion */}
        <details
          style={{
            marginTop: "12px",
            background: "rgba(0,0,0,0.22)",
            borderRadius: "12px",
            border: "1px solid rgba(255,255,255,0.06)",
            padding: "10px 14px",
          }}
        >
          <summary
            style={{
              cursor: "pointer",
              fontWeight: 600,
              color: "var(--text-muted)",
              fontSize: "0.8rem",
              display: "flex",
              alignItems: "center",
              gap: "6px",
            }}
          >
            <Target size={14} color="#a78bfa" />
            追撃ターゲット・リプライ監視（保留中）
          </summary>
          <div
            style={{
              marginTop: "12px",
              display: "flex",
              flexDirection: "column",
              gap: "10px",
              fontSize: "0.85rem",
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                padding: "8px 0",
                borderBottom: "1px solid rgba(255,255,255,0.04)",
              }}
            >
              <span>追撃監視ターゲット数:</span>
              <strong style={{ color: "#fff" }}>{currentSummary?.targetCount ?? 0} 件</strong>
            </div>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                padding: "8px 0",
                borderBottom: "1px solid rgba(255,255,255,0.04)",
              }}
            >
              <span>自動引用・追撃リプライ:</span>
              <strong style={{ color: activeAccount.autoReplyEnabled ? "var(--accent)" : "var(--text-muted)" }}>
                {activeAccount.autoReplyEnabled ? "ON" : "OFF (Enterprise仕様保留中)"}
              </strong>
            </div>
            <div style={{ marginTop: "6px" }}>
              <Link
                href={`/dashboard/targets/${activeAccount.id}`}
                className="btn"
                style={{
                  fontSize: "0.82rem",
                  background: "rgba(255,255,255,0.05)",
                  padding: "6px 14px",
                  borderRadius: "6px",
                }}
              >
                ターゲット設定を開く →
              </Link>
            </div>
          </div>
        </details>
      </div>
    </main>
  );
}
