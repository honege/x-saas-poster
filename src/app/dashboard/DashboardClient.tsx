"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import Link from "next/link";
import { useAccount, XAccountSummary } from "@/components/AccountContext";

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
        {/* Accent Bar on Left (Auto-Threads style) */}
        <div
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            width: "6px",
            height: "100%",
            backgroundColor: activeAccount.isActive
              ? isAutoPostEnabled
                ? "#10b981"
                : "#60a5fa"
              : "#64748b",
            transition: "background-color 0.2s ease",
          }}
        />

        {/* OAuth Success Notification */}
        {oauthNotification && (
          <div
            style={{
              marginBottom: "20px",
              padding: "12px 16px",
              borderRadius: "10px",
              background: "rgba(16, 185, 129, 0.15)",
              border: "1px solid rgba(16, 185, 129, 0.3)",
              color: "#10b981",
              display: "flex",
              alignItems: "center",
              gap: "12px",
              wordBreak: "break-word",
            }}
          >
            <span style={{ fontSize: "1.2rem", fontWeight: "bold" }}>✓</span>
            <div>
              <div style={{ fontWeight: "bold" }}>Xアカウント連携が完了しました</div>
              <div style={{ fontSize: "0.85rem", opacity: 0.9 }}>
                {oauthNotification.message || `${oauthNotification.handle || ""} の認証に成功しました。`}
              </div>
            </div>
          </div>
        )}

        {/* Account Switcher Bar (Instantaneous 0ms Response) */}
        {accounts.length > 1 && (
          <div
            style={{
              marginBottom: "18px",
              paddingBottom: "14px",
              borderBottom: "1px solid rgba(255,255,255,0.08)",
            }}
          >
            <div
              style={{
                fontSize: "0.8rem",
                color: "var(--text-muted)",
                marginBottom: "8px",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <span>👤 操作対象アカウントの切り替え</span>
              <span style={{ fontSize: "0.75rem", color: "rgba(255,255,255,0.4)" }}>タップで即時切り替え</span>
            </div>
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              {accounts.map((acc) => {
                const isSelected = acc.id === activeAccountId;
                return (
                  <button
                    key={acc.id}
                    type="button"
                    onClick={() => handleAccountSelect(acc.id)}
                    style={{
                      padding: "8px 16px",
                      borderRadius: "8px",
                      fontSize: "0.85rem",
                      fontWeight: isSelected ? "bold" : "normal",
                      backgroundColor: isSelected ? "#2563eb" : "rgba(255,255,255,0.06)",
                      color: isSelected ? "#fff" : "rgba(255,255,255,0.8)",
                      border: "1px solid",
                      borderColor: isSelected ? "#3b82f6" : "rgba(255,255,255,0.1)",
                      display: "flex",
                      alignItems: "center",
                      gap: "6px",
                      cursor: "pointer",
                      transition: "background-color 0.1s ease, border-color 0.1s ease",
                      outline: "none",
                    }}
                  >
                    <span>{acc.handle ? `@${acc.handle.replace(/^@/, "")}` : "アカウント"}</span>
                    {isSelected && <span style={{ fontSize: "0.7rem", color: "#60a5fa" }}>●</span>}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Account Card Header */}
        <div className="account-card-header">
          <div className="account-header-info">
            <div className="account-title-row">
              <h2
                style={{
                  fontSize: "1.6rem",
                  fontWeight: "bold",
                  color: "#fff",
                  margin: 0,
                  wordBreak: "break-word",
                }}
              >
                {activeAccount.handle ? `@${activeAccount.handle.replace(/^@/, "")}` : "アカウント"}
              </h2>
            </div>
            <p style={{ color: "var(--text-muted)", fontSize: "0.85rem", margin: 0 }}>
              X-Driver 自動投稿アカウントダッシュボード
            </p>
          </div>

          {/* Test Post & Settings Action Buttons (Never vertical) */}
          <div className="account-header-actions">
            <Link
              href={`/dashboard/settings/${activeAccount.id}#test-post`}
              className="btn"
              style={{
                background: "rgba(59, 130, 246, 0.15)",
                color: "#60a5fa",
                border: "1px solid rgba(59, 130, 246, 0.3)",
                padding: "8px 16px",
                borderRadius: "8px",
                fontWeight: "bold",
                whiteSpace: "nowrap",
              }}
            >
              🧪 テスト投稿
            </Link>
            <Link
              href={`/dashboard/settings/${activeAccount.id}`}
              className="btn"
              style={{
                background: "rgba(255,255,255,0.08)",
                border: "1px solid rgba(255,255,255,0.15)",
                color: "#fff",
                padding: "8px 18px",
                borderRadius: "8px",
                whiteSpace: "nowrap",
              }}
            >
              ⚙️ 基本設定
            </Link>
          </div>
        </div>

        {/* Operational Status Summary Grid (Auto-Posting Focus) */}
        <div className="dashboard-stats-grid">
          {/* Status 1: Auto-Post ON/OFF (Interactive 1-Tap Toggle Button) */}
          <div
            className="dashboard-stat-card"
            style={{
              borderLeft: `4px solid ${isAutoPostEnabled ? "#10b981" : "#64748b"}`,
              display: "flex",
              flexDirection: "column",
              justifyContent: "space-between",
            }}
          >
            <div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "4px" }}>
                <span style={{ fontSize: "0.8rem", color: "var(--text-muted)" }}>⚡ 自動ポスト稼働</span>
                <span style={{ fontSize: "0.72rem", color: isAutoPostEnabled ? "#34d399" : "#a1a1aa" }}>タップで即時切替</span>
              </div>
              
              <button
                type="button"
                onClick={handleToggleAutoPost}
                disabled={togglingPost}
                style={{
                  width: "100%",
                  marginTop: "4px",
                  marginBottom: "4px",
                  padding: "8px 12px",
                  borderRadius: "8px",
                  border: isAutoPostEnabled ? "1px solid rgba(16, 185, 129, 0.4)" : "1px solid rgba(255, 255, 255, 0.15)",
                  background: isAutoPostEnabled ? "rgba(16, 185, 129, 0.2)" : "rgba(255, 255, 255, 0.05)",
                  color: isAutoPostEnabled ? "#34d399" : "#d4d4d8",
                  fontWeight: "bold",
                  fontSize: "1.1rem",
                  cursor: togglingPost ? "wait" : "pointer",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: "8px",
                  transition: "all 0.15s ease",
                  outline: "none",
                  whiteSpace: "nowrap",
                }}
              >
                {togglingPost ? (
                  <span style={{ fontSize: "0.95rem", color: "#fbbf24" }}>⏳ 保存中…</span>
                ) : isAutoPostEnabled ? (
                  <span>● 自動投稿 ON</span>
                ) : (
                  <span>○ 自動投稿 OFF</span>
                )}
              </button>

              {/* Feedback Alert if any */}
              {toggleFeedback && (
                <div
                  style={{
                    fontSize: "0.73rem",
                    fontWeight: "bold",
                    color: toggleFeedback.type === "success" ? "#34d399" : "#f87171",
                    marginTop: "2px",
                    wordBreak: "break-word",
                  }}
                >
                  {toggleFeedback.text}
                </div>
              )}
            </div>

            <div style={{ fontSize: "0.73rem", color: "var(--text-muted)", marginTop: "4px", lineHeight: 1.3 }}>
              {isAutoPostEnabled ? (
                <span style={{ color: "#a7f3d0" }}>
                  自動投稿 ON
                </span>
              ) : (
                <span>自動投稿 OFF</span>
              )}
            </div>
          </div>

          {/* Status 2: Unposted Stock Count */}
          <div className="dashboard-stat-card" style={{ borderLeft: "4px solid #3b82f6" }}>
            <div style={{ fontSize: "0.8rem", color: "var(--text-muted)", marginBottom: "4px" }}>📝 未投稿ストック</div>
            <div style={{ fontWeight: "bold", fontSize: "1.4rem", color: "#60a5fa" }}>
              {loadingSummary && !currentSummary ? (
                <span style={{ fontSize: "1rem", color: "var(--text-muted)" }}>集計中...</span>
              ) : (
                <>
                  {unpostedStockCount}{" "}
                  <span style={{ fontSize: "0.85rem", color: "var(--text-muted)" }}>
                    件 (済 {postedStockCount}件)
                  </span>
                </>
              )}
            </div>
            <div style={{ fontSize: "0.75rem", color: "var(--text-muted)", marginTop: "4px" }}>
              合計 {totalStockCount}件 登録済み
            </div>
          </div>

          {/* Status 3: Next Post Schedule */}
          <div className="dashboard-stat-card" style={{ borderLeft: "4px solid #f59e0b" }}>
            <div style={{ fontSize: "0.8rem", color: "var(--text-muted)", marginBottom: "4px" }}>📅 次回投稿予定</div>
            <div
              style={{
                fontWeight: "bold",
                fontSize: "1.05rem",
                color: nextJob ? "#fcd34d" : "#a1a1aa",
                marginTop: "2px",
              }}
            >
              {loadingSummary && !currentSummary ? (
                <span style={{ fontSize: "0.9rem", color: "var(--text-muted)" }}>照合中...</span>
              ) : (
                nextJobDisplay
              )}
            </div>
            <div style={{ fontSize: "0.75rem", color: "var(--text-muted)", marginTop: "4px" }}>
              {nextJob ? "予約キューで待機中" : "投稿時間設定からJobを生成可能"}
            </div>
          </div>
        </div>

        {/* 今月のAPI利用実績（3項目のみ表示） */}
        <div
          style={{
            marginTop: "16px",
            marginBottom: "24px",
            padding: "12px 16px",
            borderRadius: "10px",
            background: "rgba(0,0,0,0.25)",
            border: "1px solid rgba(255,255,255,0.08)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "12px",
            fontSize: "0.85rem",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
            <span style={{ color: "#60a5fa", fontWeight: "bold" }}>
              投稿API: {currentSummary?.postingApiProvider === "TWITTER_APIS" ? "TwitterAPIs" : "X公式API"}
            </span>
            <span style={{ color: "rgba(255,255,255,0.2)" }}>|</span>
            <span>
              今月の投稿成功: <strong style={{ color: "#34d399" }}>{currentSummary?.monthlyStats?.successCount ?? 0}件</strong>
            </span>
            <span style={{ color: "rgba(255,255,255,0.2)" }}>|</span>
            <span>
              今月の失敗: <strong style={{ color: (currentSummary?.monthlyStats?.failedCount ?? 0) > 0 ? "#f87171" : "var(--text-muted)" }}>{currentSummary?.monthlyStats?.failedCount ?? 0}件</strong>
            </span>
          </div>

          <div style={{ color: "var(--text-muted)", fontSize: "0.8rem" }}>
            API概算料金: <strong style={{ color: "#f8fafc" }}>{currentSummary?.monthlyStats?.estimatedCost || "公式BYOK（X社直接請求）"}</strong>
          </div>
        </div>

        {/* Core Operation Action Grid (Auto-Threads style 2-column on PC, 1-column on mobile) */}
        <div style={{ marginBottom: "12px" }}>
          <h3
            style={{
              fontSize: "1rem",
              fontWeight: "bold",
              color: "#fff",
              marginBottom: "10px",
              display: "flex",
              alignItems: "center",
              gap: "6px",
            }}
          >
            <span>🚀 メイン操作メニュー</span>
          </h3>
          <div className="dashboard-action-grid">
            {/* Action 1: Stock Management (CSV) */}
            <Link
              href={`/dashboard/accounts/${activeAccount.id}/stock`}
              className="dashboard-action-card"
              style={{
                background: "rgba(16, 185, 129, 0.12)",
                border: "1px solid rgba(16, 185, 129, 0.3)",
                color: "#34d399",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <span style={{ fontSize: "1.3rem" }}>📝</span>
                <span style={{ fontSize: "1.05rem", fontWeight: "bold", color: "#fff" }}>自動ポスト・CSVストック</span>
              </div>
              <span style={{ fontSize: "0.82rem", color: "rgba(255,255,255,0.7)", lineHeight: 1.4 }}>
                CSV一括取り込み、ストック一覧・編集・削除、投稿順序・ゆらぎ・自動投稿ON/OFFを設定します。
              </span>
            </Link>

            {/* Action 2: Schedule Settings */}
            <Link
              href={`/dashboard/settings/${activeAccount.id}`}
              className="dashboard-action-card"
              style={{
                background: "rgba(59, 130, 246, 0.12)",
                border: "1px solid rgba(59, 130, 246, 0.3)",
                color: "#60a5fa",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <span style={{ fontSize: "1.3rem" }}>⏰</span>
                <span style={{ fontSize: "1.05rem", fontWeight: "bold", color: "#fff" }}>投稿時間設定 (24hグリッド)</span>
              </div>
              <span style={{ fontSize: "0.82rem", color: "rgba(255,255,255,0.7)", lineHeight: 1.4 }}>
                1日24時間の投稿スロットをワンタップで設定。希望の時間帯に自動投稿を予約します。
              </span>
            </Link>

            {/* Action 3: Job Queue */}
            <Link
              href={`/dashboard/accounts/${activeAccount.id}/queue`}
              className="dashboard-action-card"
              style={{
                background: "rgba(245, 158, 11, 0.12)",
                border: "1px solid rgba(245, 158, 11, 0.3)",
                color: "#f59e0b",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <span style={{ fontSize: "1.3rem" }}>📅</span>
                <span style={{ fontSize: "1.05rem", fontWeight: "bold", color: "#fff" }}>予約キュー & 運行管理</span>
              </div>
              <span style={{ fontSize: "0.82rem", color: "rgba(255,255,255,0.7)", lineHeight: 1.4 }}>
                生成された予約Jobの実行待機状況、スケジュール時刻、運行状態を確認します。
              </span>
            </Link>

            {/* Action 4: Logs */}
            <Link
              href={`/dashboard/accounts/${activeAccount.id}/logs`}
              className="dashboard-action-card"
              style={{
                background: "rgba(139, 92, 246, 0.12)",
                border: "1px solid rgba(139, 92, 246, 0.3)",
                color: "#a78bfa",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <span style={{ fontSize: "1.3rem" }}>📜</span>
                <span style={{ fontSize: "1.05rem", fontWeight: "bold", color: "#fff" }}>投稿・稼働履歴ログ</span>
              </div>
              <span style={{ fontSize: "0.82rem", color: "rgba(255,255,255,0.7)", lineHeight: 1.4 }}>
                実投稿の成功・失敗履歴、投稿ツイートID、自動削除（お掃除）の実行結果を確認します。
              </span>
            </Link>
          </div>
        </div>

        {/* Extended / Suspended Features Accordion (Clean & Non-Cluttered) */}
        <details
          style={{
            marginTop: "16px",
            background: "rgba(0,0,0,0.2)",
            borderRadius: "10px",
            border: "1px solid rgba(255,255,255,0.06)",
            padding: "12px 16px",
          }}
        >
          <summary
            style={{
              cursor: "pointer",
              fontWeight: "bold",
              color: "var(--text-muted)",
              fontSize: "0.85rem",
            }}
          >
            🎯 追撃ターゲット・リプライ監視機能（※現在保留中）を展開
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
