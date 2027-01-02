"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import Link from "next/link";
import {
  BookOpen,
  Plus,
  Trash2,
  FileUp,
  Settings,
  CheckCircle2,
  ExternalLink,
  Activity,
} from "lucide-react";
import { useAccount, XAccountSummary } from "@/components/AccountContext";
import { AccountSwitcherBar } from "@/components/AccountSwitcherBar";
import { DashboardStockAccordion } from "@/components/stock/DashboardStockAccordion";
import { DashboardAutoPostSection } from "@/components/settings/DashboardAutoPostSection";
import { DashboardReplyAndLineSections } from "@/components/settings/DashboardReplyAndLineSections";
import { formatAccountShortLabel } from "@/lib/accountLabel";

export type AccountStats = {
  unpostedStockCount: number;
  postedStockCount: number;
  totalStockCount: number;
  textStockCount?: number;
  textAStockCount?: number;
  textBStockCount?: number;
  mediaStockCount?: number;
  allAccountsTotalStockCount?: number;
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
  const [isApiSectionOpen, setIsApiSectionOpen] = useState(false);
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  const [displayNameInput, setDisplayNameInput] = useState<string>(() => activeAccount?.displayName || "");
  const [savingDisplayName, setSavingDisplayName] = useState(false);
  const [displayNameMsg, setDisplayNameMsg] = useState<{ text: string; type: "success" | "error" } | null>(null);
  const accountsRef = useRef(accounts);
  accountsRef.current = accounts;
  const activeDisplayNameAccountIdRef = useRef<string>(activeAccountId);
  const displayNameInputRef = useRef<string>(activeAccount?.displayName || "");
  const displayNameSavedRef = useRef<{ accountId: string; value: string }>({
    accountId: activeAccountId,
    value: (activeAccount?.displayName || "").trim(),
  });
  const displayNameTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const displayNameMsgTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const displayNameInFlightRef = useRef<{ accountId: string; value: string } | null>(null);

  const saveDisplayName = useCallback(async (targetAccountId: string, rawValue: string) => {
    if (!targetAccountId) return;
    if (displayNameTimerRef.current) {
      clearTimeout(displayNameTimerRef.current);
      displayNameTimerRef.current = null;
    }
    const trimmed = rawValue.trim();
    const knownSaved =
      displayNameSavedRef.current.accountId === targetAccountId
        ? displayNameSavedRef.current.value
        : (accountsRef.current.find((a) => a.id === targetAccountId)?.displayName || "").trim();

    if (trimmed === knownSaved) {
      if (activeDisplayNameAccountIdRef.current === targetAccountId) {
        setDisplayNameMsg((prev) => (prev?.type === "error" ? null : prev));
      }
      return;
    }
    if (
      displayNameInFlightRef.current &&
      displayNameInFlightRef.current.accountId === targetAccountId &&
      displayNameInFlightRef.current.value === trimmed
    ) {
      return;
    }

    displayNameInFlightRef.current = { accountId: targetAccountId, value: trimmed };
    if (activeDisplayNameAccountIdRef.current === targetAccountId) {
      setSavingDisplayName(true);
      setDisplayNameMsg(null);
    }

    try {
      const res = await fetch(`/api/accounts/${targetAccountId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayName: trimmed }),
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        const confirmed: string | null =
          data && "displayName" in data ? (data.displayName ?? null) : (trimmed || null);
        const confirmedStr = (confirmed || "").trim();
        updateAccountState(targetAccountId, { displayName: confirmed });
        if (displayNameSavedRef.current.accountId === targetAccountId) {
          displayNameSavedRef.current.value = confirmedStr;
        }
        if (activeDisplayNameAccountIdRef.current === targetAccountId) {
          if (displayNameInputRef.current.trim() === trimmed) {
            displayNameInputRef.current = confirmed || "";
            setDisplayNameInput(confirmed || "");
          }
          if (displayNameMsgTimerRef.current) clearTimeout(displayNameMsgTimerRef.current);
          setDisplayNameMsg({ text: "保存しました", type: "success" });
          displayNameMsgTimerRef.current = setTimeout(() => {
            setDisplayNameMsg((prev) => (prev?.type === "success" ? null : prev));
          }, 2000);
        }
      } else {
        const errData = await res.json().catch(() => null);
        if (activeDisplayNameAccountIdRef.current === targetAccountId) {
          setDisplayNameMsg({ text: errData?.error || "保存に失敗しました", type: "error" });
        }
      }
    } catch {
      if (activeDisplayNameAccountIdRef.current === targetAccountId) {
        setDisplayNameMsg({ text: "通信エラーが発生しました", type: "error" });
      }
    } finally {
      if (
        displayNameInFlightRef.current &&
        displayNameInFlightRef.current.accountId === targetAccountId &&
        displayNameInFlightRef.current.value === trimmed
      ) {
        displayNameInFlightRef.current = null;
      }
      if (activeDisplayNameAccountIdRef.current === targetAccountId) {
        setSavingDisplayName(false);
      }
    }
  }, [updateAccountState]);

  useEffect(() => {
    const prevAccountId = activeDisplayNameAccountIdRef.current;
    if (prevAccountId && prevAccountId !== activeAccountId) {
      if (displayNameTimerRef.current) {
        clearTimeout(displayNameTimerRef.current);
        displayNameTimerRef.current = null;
      }
      const prevRaw = displayNameInputRef.current;
      const prevSaved = displayNameSavedRef.current.accountId === prevAccountId ? displayNameSavedRef.current.value : "";
      if (prevRaw.trim() !== prevSaved) {
        void saveDisplayName(prevAccountId, prevRaw);
      }
    }
    activeDisplayNameAccountIdRef.current = activeAccountId;
    const nextAcc = accountsRef.current.find((a) => a.id === activeAccountId);
    const nextVal = nextAcc?.displayName || "";
    displayNameSavedRef.current = { accountId: activeAccountId, value: nextVal.trim() };
    displayNameInputRef.current = nextVal;
    setDisplayNameInput(nextVal);
    setSavingDisplayName(false);
    setDisplayNameMsg(null);
    if (displayNameMsgTimerRef.current) {
      clearTimeout(displayNameMsgTimerRef.current);
      displayNameMsgTimerRef.current = null;
    }
  }, [activeAccountId, saveDisplayName]);

  useEffect(() => {
    const externalVal = (activeAccount?.displayName || "").trim();
    if (displayNameSavedRef.current.accountId !== activeAccountId) return;
    if (externalVal === displayNameSavedRef.current.value) return;
    // Sync only if user has no pending unsaved edit for this account
    if (
      !displayNameTimerRef.current &&
      !displayNameInFlightRef.current &&
      displayNameInputRef.current.trim() === displayNameSavedRef.current.value
    ) {
      const rawExternal = activeAccount?.displayName || "";
      displayNameSavedRef.current.value = externalVal;
      displayNameInputRef.current = rawExternal;
      setDisplayNameInput(rawExternal);
    }
  }, [activeAccountId, activeAccount?.displayName]);

  useEffect(() => {
    return () => {
      if (displayNameMsgTimerRef.current) clearTimeout(displayNameMsgTimerRef.current);
      const pendingId = activeDisplayNameAccountIdRef.current;
      if (displayNameTimerRef.current && pendingId) {
        clearTimeout(displayNameTimerRef.current);
        displayNameTimerRef.current = null;
        void saveDisplayName(pendingId, displayNameInputRef.current);
      }
    };
  }, [saveDisplayName]);

  const handleDisplayNameChange = (nextVal: string) => {
    displayNameInputRef.current = nextVal;
    setDisplayNameInput(nextVal);
    if (displayNameMsg) setDisplayNameMsg(null);
    if (displayNameTimerRef.current) {
      clearTimeout(displayNameTimerRef.current);
      displayNameTimerRef.current = null;
    }
    const targetId = activeAccount?.id;
    if (!targetId) return;
    if (nextVal.trim() === displayNameSavedRef.current.value) return;
    displayNameTimerRef.current = setTimeout(() => {
      displayNameTimerRef.current = null;
      void saveDisplayName(targetId, displayNameInputRef.current);
    }, 650);
  };

  const handleDisplayNameBlur = () => {
    if (displayNameTimerRef.current) {
      clearTimeout(displayNameTimerRef.current);
      displayNameTimerRef.current = null;
    }
    const targetId = activeAccount?.id;
    if (!targetId) return;
    void saveDisplayName(targetId, displayNameInputRef.current);
  };

  const handleDeleteAccount = async () => {
    if (!activeAccount || isDeletingAccount) return;
    const cleanHandle = activeAccount.handle ? `@${activeAccount.handle.replace(/^@/, "")}` : "このアカウント";
    if (!confirm(`アカウント「${cleanHandle}」を接続解除（削除）しますか？\n登録済みのストックや予約も削除されます。X本体のアカウントは削除されません。`)) return;
    setIsDeletingAccount(true);
    try {
      const res = await fetch(`/api/accounts/${activeAccount.id}`, { method: "DELETE" });
      if (res.ok) {
        alert("アカウントを接続解除しました。");
        window.location.reload();
      } else {
        alert("解除に失敗しました。");
      }
    } catch {
      alert("通信エラーが発生しました。");
    } finally {
      setIsDeletingAccount(false);
    }
  };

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

  // Format next job scheduled time (never mislead user when auto-post is OFF)
  const nextJob = currentSummary?.stats?.nextJob;
  let nextJobDisplay = isAutoPostEnabled ? "準備中" : "停止中";
  if (isAutoPostEnabled && nextJob) {
    const scheduledDate = new Date(nextJob.scheduledAt);
    const timeStr = scheduledDate.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
    const dateStr = scheduledDate.toLocaleDateString("ja-JP", { month: "numeric", day: "numeric" });
    nextJobDisplay = `${dateStr} ${timeStr}`;
  } else if (!isAutoPostEnabled && nextJob) {
    nextJobDisplay = "停止中（自動投稿OFF）";
  }

  // Compute operational stats (strictly real DB counts via SQL conditional aggregation)
  const unpostedStockCount = currentSummary?.stats?.unpostedStockCount ?? 0;
  const postedStockCount = currentSummary?.stats?.postedStockCount ?? 0;
  const totalStockCount = currentSummary?.stats?.totalStockCount ?? 0;
  const textAStockCount = currentSummary?.stats?.textAStockCount;
  const textBStockCount = currentSummary?.stats?.textBStockCount;
  const mediaStockCount = currentSummary?.stats?.mediaStockCount;
  const allAccountsTotalStockCount = currentSummary?.stats?.allAccountsTotalStockCount;
  const successCount = currentSummary?.monthlyStats?.successCount ?? 0;
  const failedCount = currentSummary?.monthlyStats?.failedCount ?? 0;
  const cleanHandle = activeAccount.handle ? activeAccount.handle.replace(/^@/, "") : "";
  const providerLabel =
    currentSummary?.postingApiProvider === "TWITTER_APIS"
      ? "TwitterAPIs"
      : currentSummary?.postingApiProvider === "TWITTERAPI_IO"
        ? "TwitterAPI.io"
        : "X公式API";

  return (
    <main className="dashboard-main-container">
      {/* ① Page Title & Subtitle (Direct transplant of Auto-Threads dashboard/page.tsx) */}
      <header style={{ marginBottom: "12px", display: "flex", flexDirection: "column", gap: "8px" }}>
        <div style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: "8px" }}>
          <div>
            <h1 style={{ fontSize: "1.25rem", fontWeight: 700, margin: "0 0 2px 0", display: "flex", alignItems: "center", gap: "8px", color: "#f8fafc" }}>
              <BookOpen size={20} color="#60a5fa" style={{ flexShrink: 0 }} />
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                アカウント＆ストック管理
              </span>
            </h1>
            <p style={{ fontSize: "0.75rem", color: "var(--text-muted)", margin: 0, lineHeight: 1.35, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              アカウント設定・投稿ストックを一元管理
            </p>
          </div>

          {/* ② Account Switcher + Delete Button (Auto-Threads exact structure, no standalone Basic Settings button) */}
          <AccountSwitcherBar
            accounts={accounts}
            selectedAccountId={activeAccountId}
            onSelectAccount={handleAccountSelect}
            label="アカウント切り替え"
            rightSlot={
              <button
                type="button"
                onClick={handleDeleteAccount}
                disabled={isDeletingAccount}
                className="at-delete-icon-btn"
                title="アカウントを削除"
                aria-label="アカウントを削除"
              >
                <Trash2 size={16} />
              </button>
            }
          />

          {/* ③ & ④ Two-Tier Stock Count Summary (Auto-Threads exact 2-row box: Upper 3 items / Lower 2 cols) */}
          <div className="at-stats-box">
            <div className="at-stats-upper">
              <span>
                登録数 <strong style={{ color: "#60a5fa" }}>{accounts.length}件</strong>
              </span>
              <span>
                全ストック{" "}
                <strong style={{ color: "#f8fafc" }}>
                  {typeof allAccountsTotalStockCount === "number" ? `${allAccountsTotalStockCount}件` : "…"}
                </strong>
              </span>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", minWidth: 0, textAlign: "right", color: "#cbd5e1" }}>
                {formatAccountShortLabel(activeAccount)}{" "}
                <strong style={{ color: "#f8fafc" }}>
                  {loadingSummary && !currentSummary ? "…" : `${totalStockCount}件`}
                </strong>
              </span>
            </div>
            <div className="at-stats-lower" style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
              <span
                className="at-stat-pill"
                style={{
                  background: "rgba(59, 130, 246, 0.15)",
                  border: "1px solid rgba(59, 130, 246, 0.3)",
                  color: "#93c5fd",
                }}
              >
                テキストA {typeof textAStockCount === "number" ? `${textAStockCount}件` : "…"}
              </span>
              <span
                className="at-stat-pill"
                style={{
                  background: "rgba(16, 185, 129, 0.15)",
                  border: "1px solid rgba(16, 185, 129, 0.3)",
                  color: "#6ee7b7",
                }}
              >
                テキストB {typeof textBStockCount === "number" ? `${textBStockCount}件` : "…"}
              </span>
              <span
                className="at-stat-pill"
                style={{
                  background: "rgba(245, 158, 11, 0.15)",
                  border: "1px solid rgba(245, 158, 11, 0.3)",
                  color: "#fcd34d",
                }}
              >
                メディア {typeof mediaStockCount === "number" ? `${mediaStockCount}件` : "…"}
              </span>
            </div>
          </div>
        </div>

        {/* ⑤ Three-Column Action Buttons (Auto-Threads exact h-11 3-col grid) */}
        <div className="at-action-row-3">
          <Link href="/dashboard/add-account" className="at-action-btn at-action-btn-blue">
            <Plus size={14} style={{ flexShrink: 0 }} />
            <span>アカ追加</span>
          </Link>
          <Link href={`/dashboard/accounts/${activeAccount.id}/stock`} className="at-action-btn at-action-btn-primary">
            <Plus size={14} style={{ flexShrink: 0 }} />
            <span>ストック追加</span>
          </Link>
          <Link href={`/dashboard/accounts/${activeAccount.id}/stock`} className="at-action-btn at-action-btn-ghost">
            <FileUp size={14} style={{ flexShrink: 0 }} />
            <span>CSV登録</span>
          </Link>
        </div>
      </header>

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

      {/* ⑥ Account Basic Settings Card (Direct transplant of Auto-Threads AccountSettingsCard.tsx) */}
      <section className="glass-panel-dashboard" style={{ marginBottom: "12px", display: "flex", flexDirection: "column", gap: "12px" }}>
        {/* Card Header + Linked Account + Profile Link */}
        <div>
          <h2 className="at-section-title" style={{ color: "#f8fafc", marginBottom: "10px" }}>
            <Settings size={20} color="#60a5fa" style={{ flexShrink: 0 }} />
            <span>アカウント基本設定</span>
          </h2>
          <div style={{ display: "flex", flexDirection: "column", gap: "6px", marginBottom: "10px" }}>
            <input
              type="text"
              maxLength={100}
              value={displayNameInput}
              onChange={(e) => handleDisplayNameChange(e.target.value)}
              onBlur={handleDisplayNameBlur}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.currentTarget.blur();
                }
              }}
              placeholder="管理用表示名（任意）"
              aria-label="アカウント表示名"
              style={{
                width: "100%",
                height: "34px",
                padding: "0 10px",
                borderRadius: "8px",
                background: "rgba(15, 23, 42, 0.7)",
                border: "1px solid rgba(255, 255, 255, 0.14)",
                color: "#f8fafc",
                fontSize: "0.84rem",
                outline: "none",
                boxSizing: "border-box",
              }}
            />
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "nowrap" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0 }}>
                <span style={{ fontSize: "0.76rem", color: "#94a3b8", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {cleanHandle ? `@${cleanHandle}` : activeAccount.handle}
                </span>
                {savingDisplayName ? (
                  <span style={{ fontSize: "0.72rem", color: "#94a3b8", whiteSpace: "nowrap", flexShrink: 0 }}>
                    保存中…
                  </span>
                ) : displayNameMsg ? (
                  <span
                    style={{
                      fontSize: "0.72rem",
                      fontWeight: 600,
                      color: displayNameMsg.type === "success" ? "#34d399" : "#f87171",
                      whiteSpace: "nowrap",
                      flexShrink: 0,
                    }}
                  >
                    {displayNameMsg.text}
                  </span>
                ) : null}
              </div>
              {cleanHandle && (
                <a
                  href={`https://x.com/${cleanHandle}`}
                  target="_blank"
                  rel="noreferrer"
                  style={{
                    fontSize: "0.76rem",
                    color: "#60a5fa",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "4px",
                    textDecoration: "none",
                    fontWeight: 600,
                    whiteSpace: "nowrap",
                    flexShrink: 0,
                  }}
                >
                  プロフィール <ExternalLink size={13} />
                </a>
              )}
            </div>
          </div>

          {/* API Connection Status & Actions Box (Auto-Threads exact structure) */}
          <div
            style={{
              background: "rgba(0, 0, 0, 0.3)",
              border: "1px solid rgba(255, 255, 255, 0.1)",
              borderRadius: "12px",
              padding: "10px 12px",
              display: "flex",
              flexDirection: "column",
              gap: "8px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
              <span style={{ fontSize: "0.75rem", fontWeight: 700, color: "#94a3b8" }}>API連携状態</span>
              {activeAccount.hasCredentials ? (
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "4px",
                    fontSize: "0.72rem",
                    fontWeight: 700,
                    color: "#34d399",
                    background: "rgba(16, 185, 129, 0.1)",
                    border: "1px solid rgba(16, 185, 129, 0.3)",
                    padding: "2px 10px",
                    borderRadius: "9999px",
                  }}
                >
                  <CheckCircle2 size={13} /> {providerLabel} 連携済
                </span>
              ) : (
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "4px",
                    fontSize: "0.72rem",
                    fontWeight: 700,
                    color: "#f87171",
                    background: "rgba(239, 68, 68, 0.1)",
                    border: "1px solid rgba(239, 68, 68, 0.3)",
                    padding: "2px 10px",
                    borderRadius: "9999px",
                  }}
                >
                  未連携
                </span>
              )}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" }}>
              <Link href={`/dashboard/settings/${activeAccount.id}`} className="at-action-btn at-action-btn-primary">
                API設定・変更
              </Link>
              <button
                type="button"
                onClick={() => setIsApiSectionOpen((prev) => !prev)}
                aria-expanded={isApiSectionOpen}
                className="at-action-btn at-action-btn-ghost"
              >
                <Activity size={13} color="#60a5fa" />
                実績 ({successCount})
              </button>
            </div>
            {isApiSectionOpen && (
              <div style={{ fontSize: "0.74rem", color: "#94a3b8", paddingTop: "6px", borderTop: "1px solid rgba(255,255,255,0.06)", display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: "6px" }}>
                <span>今月成功: <strong style={{ color: "#34d399" }}>{successCount}件</strong> / 失敗: <strong style={{ color: failedCount > 0 ? "#f87171" : "#94a3b8" }}>{failedCount}件</strong></span>
                <span>概算: <strong style={{ color: "#f8fafc" }}>{currentSummary?.monthlyStats?.estimatedCost || "公式BYOK"}</strong></span>
              </div>
            )}
          </div>
        </div>

        {/* Auto Posting Settings Section (Strict OFF = 1 row only / ON = inline details + weekly B-line) */}
        <DashboardAutoPostSection
          accountId={activeAccount.id}
          isAutoPostEnabled={isAutoPostEnabled}
          togglingPost={togglingPost}
          toggleFeedback={toggleFeedback}
          onToggleAutoPost={handleToggleAutoPost}
          onSaved={() => {
            delete summaryCache.current[activeAccount.id];
            fetchSummary(activeAccount.id);
          }}
        />

        {/* 3. 自動自己リプ設定 / 4. LINE通知設定（折りたたみ・展開時のみ読込） */}
        <DashboardReplyAndLineSections
          accountId={activeAccount.id}
          onSaved={() => {
            delete summaryCache.current[activeAccount.id];
            fetchSummary(activeAccount.id);
          }}
        />
      </section>

      {/* ⑦ Collapsible Inline Stock List (Direct Auto-Threads parity, bulk actions, A/B/Media lines) */}
      <DashboardStockAccordion
        accountId={activeAccount.id}
        accounts={accounts}
        totalStockCount={totalStockCount}
        onCountsChanged={() => {
          delete summaryCache.current[activeAccount.id];
          fetchSummary(activeAccount.id);
        }}
      />
    </main>
  );
}
