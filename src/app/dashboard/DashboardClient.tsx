"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import Link from "next/link";
import {
  Settings,
  FileText,
  Clock,
  CalendarClock,
  ScrollText,
  ChevronDown,
  CheckCircle2,
  MessageSquare,
  SlidersHorizontal,
  Activity,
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
  const [isStockSectionOpen, setIsStockSectionOpen] = useState(false);
  const [isApiSectionOpen, setIsApiSectionOpen] = useState(false);
  const [isScheduleLinksOpen, setIsScheduleLinksOpen] = useState(false);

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

  // Format next job scheduled time (no developer jargon like "同期またはCron待機")
  const nextJob = currentSummary?.stats?.nextJob;
  let nextJobDisplay = isAutoPostEnabled ? "次回予定を準備中" : "停止中";
  if (nextJob) {
    const scheduledDate = new Date(nextJob.scheduledAt);
    const now = new Date();
    const diffMin = Math.round((scheduledDate.getTime() - now.getTime()) / 60000);
    const timeStr = scheduledDate.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
    const dateStr = scheduledDate.toLocaleDateString("ja-JP", { month: "numeric", day: "numeric" });
    nextJobDisplay = `${dateStr} ${timeStr}${diffMin > 0 ? ` (あと${diffMin}分)` : " (まもなく)"}`;
  }

  // Compute operational stats
  const unpostedStockCount = currentSummary?.stats?.unpostedStockCount ?? 0;
  const postedStockCount = currentSummary?.stats?.postedStockCount ?? 0;
  const totalStockCount = currentSummary?.stats?.totalStockCount ?? 0;
  const successCount = currentSummary?.monthlyStats?.successCount ?? 0;
  const failedCount = currentSummary?.monthlyStats?.failedCount ?? 0;
  const providerLabel = currentSummary?.postingApiProvider === "TWITTER_APIS" ? "TwitterAPIs" : currentSummary?.postingApiProvider === "TWITTERAPI_IO" ? "TwitterAPI.io" : "X公式API";

  return (
    <main className="dashboard-main-container">
      {/* Page Title (Auto-Threads dashboard/page.tsx parity) */}
      <div style={{ marginBottom: "12px" }}>
        <h1 style={{ fontSize: "1.2rem", fontWeight: 700, color: "#f8fafc", margin: 0, lineHeight: 1.3 }}>
          アカウント＆ストック
        </h1>
        <p style={{ fontSize: "0.75rem", color: "var(--text-muted)", margin: "2px 0 0 0" }}>
          アカウント設定・投稿ストックを一元管理
        </p>
      </div>

      {/* Top Switcher + Basic Settings Button (Auto-Threads AccountSwitcherBar parity, zero duplicate @handle) */}
      <div style={{ marginBottom: "10px" }}>
        <AccountSwitcherBar
          accounts={accounts}
          selectedAccountId={activeAccountId}
          onSelectAccount={handleAccountSelect}
          label="アカウント"
          rightSlot={
            <Link
              href={`/dashboard/settings/${activeAccount.id}`}
              className="btn"
              title="基本設定"
              aria-label="基本設定"
              style={{
                height: "44px",
                padding: "0 12px",
                borderRadius: "12px",
                background: "rgba(59, 130, 246, 0.15)",
                border: "1px solid rgba(59, 130, 246, 0.35)",
                color: "#93c5fd",
                fontSize: "0.8rem",
                fontWeight: 600,
                whiteSpace: "nowrap",
                flexShrink: 0,
              }}
            >
              <Settings size={15} />
              <span>基本設定</span>
            </Link>
          }
        />
      </div>

      {/* Compact Single-Row Summary Bar (Auto-Threads exact bar density) */}
      <div className="at-summary-bar" style={{ marginBottom: "12px" }}>
        <div className="at-summary-row">
          <span className="at-summary-item">
            未投稿 <strong style={{ color: "#60a5fa" }}>{loadingSummary && !currentSummary ? "…" : unpostedStockCount}</strong>
          </span>
          <span className="at-summary-sep">/</span>
          <span className="at-summary-item">
            投稿済 <strong style={{ color: "#f8fafc" }}>{loadingSummary && !currentSummary ? "…" : postedStockCount}</strong>
          </span>
          <span className="at-summary-sep">/</span>
          <span className="at-summary-item">
            合計 <strong style={{ color: "#cbd5e1" }}>{loadingSummary && !currentSummary ? "…" : totalStockCount}</strong>
          </span>
        </div>
        <div className="at-summary-next" style={{ color: nextJob ? "#fcd34d" : "#94a3b8" }}>
          <CalendarClock size={12} style={{ flexShrink: 0 }} />
          <span>次回: {loadingSummary && !currentSummary ? "確認中…" : nextJobDisplay}</span>
        </div>
      </div>

      {/* OAuth Success Notification */}
      {oauthNotification && (
        <div
          style={{
            marginBottom: "12px",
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
          <CheckCircle2 size={16} style={{ flexShrink: 0 }} />
          <div>
            <div style={{ fontWeight: 700, fontSize: "0.84rem" }}>Xアカウント連携が完了しました</div>
            <div style={{ fontSize: "0.76rem", opacity: 0.9 }}>
              {oauthNotification.message || `${oauthNotification.handle || ""} の認証に成功しました。`}
            </div>
          </div>
        </div>
      )}

      {/* Auto-Threads AccountSettingsCard Structure: Auto-Post Settings Card */}
      <section className="glass-panel-dashboard" style={{ marginBottom: "12px" }}>
        {/* Header Row: Title + Icon + Pill Switch */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", minHeight: "32px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0 }}>
            <Clock size={18} color="#fbbf24" style={{ flexShrink: 0 }} />
            <h2 style={{ fontSize: "1rem", fontWeight: 700, color: "#fcd34d", margin: 0, whiteSpace: "nowrap" }}>
              自動投稿設定
            </h2>
            <span
              style={{
                fontSize: "0.72rem",
                fontWeight: 600,
                color: toggleFeedback
                  ? toggleFeedback.type === "success"
                    ? "#34d399"
                    : "#f87171"
                  : togglingPost
                    ? "#fbbf24"
                    : isAutoPostEnabled
                      ? "#34d399"
                      : "#94a3b8",
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {toggleFeedback
                ? toggleFeedback.text
                : togglingPost
                  ? "保存中…"
                  : isAutoPostEnabled
                    ? "稼働中"
                    : "停止中"}
            </span>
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

        {/* Collapsible Schedule & Operation Settings (Auto-Threads AccountSettingsCard accordion pattern) */}
        <div className="at-accordion" style={{ marginTop: "10px" }}>
          <button
            type="button"
            onClick={() => setIsScheduleLinksOpen((prev) => !prev)}
            aria-expanded={isScheduleLinksOpen}
            className="at-accordion-trigger"
          >
            <span style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "0.8rem", fontWeight: 700, color: "#e2e8f0" }}>
              <SlidersHorizontal size={14} color="#60a5fa" />
              投稿時間・順序・予約設定
            </span>
            <ChevronDown
              size={16}
              color="#94a3b8"
              style={{
                transform: isScheduleLinksOpen ? "rotate(180deg)" : "rotate(0deg)",
                transition: "transform 0.2s ease",
                flexShrink: 0,
              }}
            />
          </button>
          {isScheduleLinksOpen && (
            <div className="at-accordion-body">
              <div className="at-inline-link-list">
                <Link href={`/dashboard/settings/${activeAccount.id}`} className="at-inline-link-row">
                  <span style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <Clock size={14} color="#60a5fa" />
                    <span>投稿時間設定（24時間グリッド・投稿順序・ゆらぎ）</span>
                  </span>
                  <span className="at-inline-link-arrow">開く →</span>
                </Link>
                <Link href={`/dashboard/accounts/${activeAccount.id}/queue`} className="at-inline-link-row">
                  <span style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <CalendarClock size={14} color="#fbbf24" />
                    <span>予約キュー</span>
                  </span>
                  <span className="at-inline-link-arrow">確認 →</span>
                </Link>
                <Link href={`/dashboard/accounts/${activeAccount.id}/logs`} className="at-inline-link-row">
                  <span style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <ScrollText size={14} color="#93c5fd" />
                    <span>投稿履歴・ログ</span>
                  </span>
                  <span className="at-inline-link-arrow">確認 →</span>
                </Link>
              </div>
            </div>
          )}
        </div>

        {/* Collapsible API & Monthly Stats Row (Hidden by default to reduce clutter) */}
        <div className="at-accordion" style={{ marginTop: "8px" }}>
          <button
            type="button"
            onClick={() => setIsApiSectionOpen((prev) => !prev)}
            aria-expanded={isApiSectionOpen}
            className="at-accordion-trigger"
          >
            <span style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "0.78rem", fontWeight: 600, color: "#cbd5e1" }}>
              <Activity size={13} color="#60a5fa" />
              <span>{providerLabel}</span>
              <span style={{ color: "rgba(255,255,255,0.22)" }}>|</span>
              <span style={{ color: "#34d399" }}>成功 {successCount}</span>
              <span style={{ color: "rgba(255,255,255,0.22)" }}>|</span>
              <span style={{ color: failedCount > 0 ? "#f87171" : "#94a3b8" }}>失敗 {failedCount}</span>
            </span>
            <ChevronDown
              size={15}
              color="#94a3b8"
              style={{
                transform: isApiSectionOpen ? "rotate(180deg)" : "rotate(0deg)",
                transition: "transform 0.2s ease",
                flexShrink: 0,
              }}
            />
          </button>
          {isApiSectionOpen && (
            <div className="at-accordion-body" style={{ fontSize: "0.76rem", color: "var(--text-muted)", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
              <span>概算料金: <strong style={{ color: "#f8fafc" }}>{currentSummary?.monthlyStats?.estimatedCost || "公式BYOK（X社直接請求）"}</strong></span>
              <Link href={`/dashboard/settings/${activeAccount.id}`} style={{ color: "#60a5fa", textDecoration: "none", fontWeight: 600 }}>
                API設定を開く →
              </Link>
            </div>
          )}
        </div>
      </section>

      {/* Auto-Threads Collapsible Stock Section (Default collapsed like Auto-Threads) */}
      <section className="at-accordion-card">
        <button
          type="button"
          onClick={() => setIsStockSectionOpen((prev) => !prev)}
          aria-expanded={isStockSectionOpen}
          className="at-accordion-card-trigger"
        >
          <span style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "0.95rem", fontWeight: 700, color: "#f8fafc", minWidth: 0 }}>
            <MessageSquare size={17} color="#60a5fa" style={{ flexShrink: 0 }} />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              投稿ストック一覧 (未投稿 {unpostedStockCount}件)
            </span>
          </span>
          <ChevronDown
            size={18}
            color="#94a3b8"
            style={{
              transform: isStockSectionOpen ? "rotate(180deg)" : "rotate(0deg)",
              transition: "transform 0.2s ease",
              flexShrink: 0,
            }}
          />
        </button>
        {isStockSectionOpen && (
          <div className="at-accordion-card-body">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "8px", marginBottom: "10px", fontSize: "0.78rem", color: "var(--text-muted)" }}>
              <span>未投稿: <strong style={{ color: "#60a5fa" }}>{unpostedStockCount}件</strong> / 投稿済: <strong style={{ color: "#f8fafc" }}>{postedStockCount}件</strong> / 合計: <strong style={{ color: "#cbd5e1" }}>{totalStockCount}件</strong></span>
            </div>
            <div className="at-inline-link-list">
              <Link href={`/dashboard/accounts/${activeAccount.id}/stock`} className="at-inline-link-row">
                <span style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <FileText size={15} color="#34d399" />
                  <span>ストック管理・CSVインポート・編集・全件お掃除</span>
                </span>
                <span className="at-inline-link-arrow">開く →</span>
              </Link>
              <Link href={`/dashboard/accounts/${activeAccount.id}/timeline`} className="at-inline-link-row">
                <span style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <ScrollText size={15} color="#60a5fa" />
                  <span>マイタイムライン</span>
                </span>
                <span className="at-inline-link-arrow">開く →</span>
              </Link>
            </div>
          </div>
        )}
      </section>
    </main>
  );
}
