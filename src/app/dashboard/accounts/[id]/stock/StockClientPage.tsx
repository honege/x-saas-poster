"use client";

import React, { useState, useEffect, useCallback, useMemo } from "react";
import { useRouter } from "next/navigation";
import { useAccount } from "@/components/AccountContext";
import { CsvImportModal } from "@/components/stock/CsvImportModal";
import { MediaAttachmentEditor } from "@/components/stock/MediaAttachmentEditor";
import { PostImportModal } from "@/components/stock/PostImportModal";
import {
  cleanupUnreferencedUploadedMedia,
  parseStockMediaItems,
  UploadedStockMediaItem,
} from "@/lib/clientMediaUpload";

interface NormalPostStockItem {
  id: string;
  xAccountId: string;
  content: string;
  mediaUrls: string | null;
  replyContent: string | null;
  replyMediaUrls: string | null;
  isPosted: boolean;
  createdAt: string;
}

export default function StockClientPage({
  account: initialAccount,
  initialStocks = [],
}: {
  account: any;
  initialStocks?: any[];
}) {
  const router = useRouter();
  const { selectedAccountId, setSelectedAccountId, accounts, updateAccountState } = useAccount();

  // Active account resolution
  const activeAccountId = selectedAccountId || initialAccount?.id;
  const currentAccount = accounts.find((a) => a.id === activeAccountId) || initialAccount;

  // Debounce & race condition refs for toggle
  const lastToggleTimeRef = React.useRef(0);
  const toggleTargetAccountRef = React.useRef<string | null>(null);

  // In-memory stock page cache for instant pagination
  const stockPageCacheRef = React.useRef<Record<string, any>>({});

  const [stocks, setStocks] = useState<NormalPostStockItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<"all" | "pending" | "posted">("pending");
  const [searchQuery, setSearchQuery] = useState("");

  // Pagination State (Default 5 items per page)
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(5);
  const [totalPages, setTotalPages] = useState<number>(1);
  const [totalItemsCount, setTotalItemsCount] = useState<number>(0);
  const [counts, setCounts] = useState<{ total: number; pending: number; posted: number }>({
    total: 0,
    pending: 0,
    posted: 0,
  });

  // Settings State
  const [enabled, setEnabled] = useState<boolean>(initialAccount?.normalPostEnabled ?? false);
  const [order, setOrder] = useState<string>(initialAccount?.normalPostOrder ?? "SEQUENTIAL");
  const [interval, setIntervalVal] = useState<number>(initialAccount?.normalPostInterval ?? 60);
  const [fluctuation, setFluctuation] = useState<number>(initialAccount?.normalPostFluctuation ?? 15);
  const [autoCleanupHours, setAutoCleanupHours] = useState<number>(initialAccount?.autoCleanupHours ?? 0);
  const [normalPostReplyDelay, setNormalPostReplyDelay] = useState<number>(
    initialAccount?.normalPostReplyDelay ?? 5
  );
  const [isSystemDispatchEnabled, setIsSystemDispatchEnabled] = useState<boolean>(
    Boolean(initialAccount?.isSystemDispatchEnabled)
  );

  // Queue & Next Post Summary State
  const [nextJobTime, setNextJobTime] = useState<string | null>(null);
  const [pendingJobsCount, setPendingJobsCount] = useState<number>(0);
  const [isSyncingSchedule, setIsSyncingSchedule] = useState<boolean>(false);

  const [isSavingSettings, setIsSavingSettings] = useState(false);
  const [isTogglingAutoPost, setIsTogglingAutoPost] = useState(false);
  const [toggleFeedback, setToggleFeedback] = useState<{ text: string; type: "success" | "error" } | null>(null);
  const [isClearingAll, setIsClearingAll] = useState(false);
  const [isCsvModalOpen, setIsCsvModalOpen] = useState(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [mediaUsageSummary, setMediaUsageSummary] = useState<{
    available: boolean;
    totalBytes: number;
    imageCount: number;
    videoCount: number;
    totalFileCount: number;
    cleanupCandidates?: { candidateCount: number; estimatedReclaimableBytes: number; thresholdDays: number };
  } | null>(null);

  // New Stock Registration State (Text + Image/Video)
  const [newContent, setNewContent] = useState("");
  const [newReplyContent, setNewReplyContent] = useState("");
  const [newMediaItems, setNewMediaItems] = useState<UploadedStockMediaItem[]>([]);
  const [isUploadingNewMedia, setIsUploadingNewMedia] = useState(false);
  const [isSubmittingNewStock, setIsSubmittingNewStock] = useState(false);
  const [newStockFeedback, setNewStockFeedback] = useState<{
    text: string;
    type: "success" | "error";
  } | null>(null);

  // Edit Modal State
  const [editingStock, setEditingStock] = useState<NormalPostStockItem | null>(null);
  const [editContent, setEditContent] = useState("");
  const [editReplyContent, setEditReplyContent] = useState("");
  const [editMediaItems, setEditMediaItems] = useState<UploadedStockMediaItem[]>([]);
  const [editReplyMediaUrls, setEditReplyMediaUrls] = useState("");
  const [isUploadingEditMedia, setIsUploadingEditMedia] = useState(false);
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  // Deterministically compute the next stock to be posted under SEQUENTIAL order (oldest unposted stock)
  const nextSequentialStockId = useMemo(() => {
    const unposted = stocks.filter((s) => !s.isPosted);
    if (unposted.length === 0) return null;
    const sorted = [...unposted].sort((a, b) => {
      const timeDiff = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      if (timeDiff !== 0) return timeDiff;
      return a.id.localeCompare(b.id);
    });
    return sorted[0].id;
  }, [stocks]);

  // Fetch queue summary for next post job
  const fetchQueueSummary = useCallback(async (accountId: string) => {
    if (!accountId) return;
    try {
      const res = await fetch(`/api/accounts/${accountId}/queue?status=PENDING`);
      if (res.ok) {
        const data = await res.json();
        const pendingJobs = (data.jobs || []).filter((j: any) => j.status === "PENDING");
        setPendingJobsCount(pendingJobs.length);
        if (pendingJobs.length > 0) {
          // Sort by scheduledAt asc
          const sorted = [...pendingJobs].sort(
            (a, b) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime()
          );
          setNextJobTime(sorted[0].scheduledAt);
        } else {
          setNextJobTime(null);
        }
      }
    } catch (e) {
      console.error("[StockClientPage] fetchQueueSummary error:", e);
    }
  }, []);

  // Request tracker to prevent race condition across account switches
  const latestStocksReqIdRef = React.useRef<string>("");

  // Fetch paginated stocks for the active account
  const fetchStocks = useCallback(
    async (
      accountId: string,
      targetPage: number = page,
      targetPageSize: number = pageSize,
      targetFilter: string = filter,
      targetQuery: string = searchQuery
    ) => {
      if (!accountId) return;
      const reqId = `${accountId}-${Date.now()}-${Math.random()}`;
      latestStocksReqIdRef.current = reqId;

      const cacheKey = `${accountId}_${targetFilter}_${targetQuery.trim()}_${targetPageSize}_${targetPage}`;
      const cached = stockPageCacheRef.current[cacheKey];
      if (cached) {
        // Instant response from cache (<10ms)
        setStocks(cached.stocks);
        setPage(cached.page);
        setPageSize(cached.pageSize);
        setTotalPages(cached.totalPages);
        setTotalItemsCount(cached.totalCount);
        if (cached.counts) setCounts(cached.counts);
      } else {
        setLoading(true);
      }

      try {
        const queryParams = new URLSearchParams({
          page: String(targetPage),
          pageSize: String(targetPageSize),
          filter: targetFilter,
        });
        if (targetQuery.trim()) {
          queryParams.set("q", targetQuery.trim());
        }

        const res = await fetch(`/api/accounts/${accountId}/stock?${queryParams.toString()}`);
        if (res.ok) {
          const data = await res.json();
          // Ensure request is still current
          if (latestStocksReqIdRef.current === reqId) {
            const pageData = {
              stocks: Array.isArray(data.stocks) ? data.stocks : [],
              page: data.page || targetPage,
              pageSize: data.pageSize || targetPageSize,
              totalPages: data.totalPages || 1,
              totalCount: data.totalCount || 0,
              counts: data.counts,
            };
            stockPageCacheRef.current[cacheKey] = pageData;
            setStocks(pageData.stocks);
            setPage(pageData.page);
            setPageSize(pageData.pageSize);
            setTotalPages(pageData.totalPages);
            setTotalItemsCount(pageData.totalCount);
            if (pageData.counts) {
              setCounts(pageData.counts);
            }
          }
        }
      } catch (err) {
        console.error("[StockClientPage] Failed to fetch stocks:", err);
      } finally {
        if (latestStocksReqIdRef.current === reqId) {
          setLoading(false);
        }
      }
    },
    [page, pageSize, filter, searchQuery]
  );

  // Sync settings and reload page 1 when active account changes
  useEffect(() => {
    if (activeAccountId) {
      setPage(1);
      fetchStocks(activeAccountId, 1, pageSize, filter, searchQuery);
      fetchQueueSummary(activeAccountId);
      fetch("/api/media/usage")
        .then((r) => (r.ok ? r.json() : null))
        .then((u) => {
          if (u) setMediaUsageSummary(u);
        })
        .catch(() => {});
      // Fetch latest account settings
      fetch(`/api/accounts/${activeAccountId}`)
        .then((res) => (res.ok ? res.json() : null))
        .then((acc) => {
          if (acc) {
            setEnabled(Boolean(acc.normalPostEnabled));
            setOrder(acc.normalPostOrder || "SEQUENTIAL");
            setIntervalVal(acc.normalPostInterval ?? 60);
            setFluctuation(acc.normalPostFluctuation ?? 15);
            setAutoCleanupHours(acc.autoCleanupHours ?? 0);
            setNormalPostReplyDelay(acc.normalPostReplyDelay ?? 5);
            if (typeof acc.isSystemDispatchEnabled === "boolean") {
              setIsSystemDispatchEnabled(acc.isSystemDispatchEnabled);
            }
          }
        })
        .catch(() => {});
    }
  }, [activeAccountId]);

  // Trigger manual schedule sync/generation for today
  const handleSyncSchedule = async () => {
    if (!activeAccountId) return;
    setIsSyncingSchedule(true);
    try {
      const res = await fetch(`/api/accounts/${activeAccountId}/schedule`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "generate_jobs" }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        alert("✅ スケジュール予約Jobの同期が完了しました。");
        await fetchQueueSummary(activeAccountId);
      } else {
        alert(data.error || "同期に失敗しました。");
      }
    } catch (err) {
      console.error(err);
      alert("同期中にエラーが発生しました。");
    } finally {
      setIsSyncingSchedule(false);
    }
  };

  // Instant 1-tap Auto-Post ON/OFF toggle and save (single-button completion)
  const handleInstantToggleAutoPost = async () => {
    if (!activeAccountId || isTogglingAutoPost) return;

    const now = Date.now();
    if (now - lastToggleTimeRef.current < 400) return;
    lastToggleTimeRef.current = now;

    const targetAccountId = activeAccountId;
    toggleTargetAccountRef.current = targetAccountId;
    const nextState = !enabled;

    // Immediate visual reaction (<20ms): button shows "⏳ 保存中…" without prematurely displaying ON/OFF
    setIsTogglingAutoPost(true);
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

        // Race condition check: verify user hasn't switched accounts
        if (toggleTargetAccountRef.current === targetAccountId) {
          setEnabled(confirmedState);
          if (typeof data.isSystemDispatchEnabled === "boolean") {
            setIsSystemDispatchEnabled(data.isSystemDispatchEnabled);
          }
          if (data.nextJob?.scheduledAt) {
            setNextJobTime(data.nextJob.scheduledAt);
          }
          if (typeof data.pendingJobsCount === "number") {
            setPendingJobsCount(data.pendingJobsCount);
          }
          updateAccountState(targetAccountId, { normalPostEnabled: confirmedState });

          setToggleFeedback({
            text: confirmedState ? "✓ 自動投稿をONに設定しました" : "✓ 自動投稿を停止（OFF）しました",
            type: "success",
          });

          // Quietly refresh queue summary after 1.5s if turned ON to pick up background sync slots
          if (confirmedState) {
            setTimeout(() => {
              if (activeAccountId === targetAccountId) {
                fetchQueueSummary(targetAccountId);
              }
            }, 1500);
          }

          setTimeout(() => {
            setToggleFeedback((f) => (f?.type === "success" ? null : f));
          }, 4000);
        }
      } else {
        setToggleFeedback({
          text: "保存できませんでした。再試行してください",
          type: "error",
        });
      }
    } catch (err) {
      console.error("[StockClientPage] Toggle auto-post failed:", err);
      setToggleFeedback({
        text: "通信エラー: 保存できませんでした。再試行してください",
        type: "error",
      });
    } finally {
      setIsTogglingAutoPost(false);
    }
  };

  // Save Settings
  const saveSettings = async () => {
    if (!activeAccountId) return;
    setIsSavingSettings(true);
    try {
      const res = await fetch(`/api/accounts/${activeAccountId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          normalPostEnabled: enabled,
          normalPostOrder: order,
          normalPostInterval: Number(interval),
          normalPostFluctuation: Number(fluctuation),
          autoCleanupHours: Number(autoCleanupHours),
          normalPostReplyDelay: Number(normalPostReplyDelay),
        }),
      });
      if (res.ok) {
        const updated = await res.json().catch(() => null);
        if (updated && typeof updated.isSystemDispatchEnabled === "boolean") {
          setIsSystemDispatchEnabled(updated.isSystemDispatchEnabled);
        }
        alert("設定を保存しました。");
      } else {
        alert("保存に失敗しました。");
      }
    } catch (err) {
      console.error(err);
      alert("保存中にエラーが発生しました。");
    } finally {
      setIsSavingSettings(false);
    }
  };

  // Create single stock (text + optional image/video attachments)
  const handleCreateStock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeAccountId || isSubmittingNewStock || isUploadingNewMedia) return;

    if (!newContent.trim()) {
      setNewStockFeedback({ text: "投稿本文を入力してください。", type: "error" });
      return;
    }

    setIsSubmittingNewStock(true);
    setNewStockFeedback(null);
    try {
      const mediaUrlsStr =
        newMediaItems.length > 0 ? newMediaItems.map((m) => m.url).join(",") : null;

      const res = await fetch(`/api/accounts/${activeAccountId}/stock`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: newContent.trim(),
          mediaUrls: mediaUrlsStr,
          replyContent: newReplyContent.trim() || null,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        setNewContent("");
        setNewReplyContent("");
        setNewMediaItems([]);
        setNewStockFeedback({
          text:
            newMediaItems.length > 0
              ? `✓ メディア付きストックを登録しました（${newMediaItems[0].kind === "VIDEO" ? "動画1本" : `画像${newMediaItems.length}枚`}）`
              : "✓ ストックを登録しました",
          type: "success",
        });
        stockPageCacheRef.current = {};
        setPage(1);
        await fetchStocks(activeAccountId, 1, pageSize, filter, searchQuery);
        setTimeout(() => {
          setNewStockFeedback((prev) => (prev?.type === "success" ? null : prev));
        }, 4000);
      } else {
        setNewStockFeedback({
          text: data.error || "ストックの登録に失敗しました。",
          type: "error",
        });
      }
    } catch (err) {
      console.error(err);
      setNewStockFeedback({
        text: "通信エラーにより登録できませんでした。入力内容は保持されています。",
        type: "error",
      });
    } finally {
      setIsSubmittingNewStock(false);
    }
  };

  // Delete single stock
  const handleDeleteStock = async (stockId: string) => {
    if (!confirm("このストックを削除しますか？")) return;
    try {
      const res = await fetch(`/api/accounts/${activeAccountId}/stock?stockId=${stockId}`, {
        method: "DELETE",
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        stockPageCacheRef.current = {};
        const remainingOnPage = stocks.filter((s) => s.id !== stockId).length;
        const targetPage = remainingOnPage === 0 && page > 1 ? page - 1 : page;
        await fetchStocks(activeAccountId, targetPage, pageSize, filter, searchQuery);
      } else {
        alert(data.error || "削除に失敗しました。");
      }
    } catch (err) {
      console.error(err);
      alert("削除中にエラーが発生しました。");
    }
  };

  // Open Edit Modal
  const openEditModal = (stock: NormalPostStockItem) => {
    setEditingStock(stock);
    setEditContent(stock.content);
    setEditReplyContent(stock.replyContent || "");
    setEditMediaItems(parseStockMediaItems(stock.mediaUrls));
    setEditReplyMediaUrls(stock.replyMediaUrls || "");
  };

  // Cancel Edit Modal: clean up ONLY newly uploaded unsaved files, NEVER delete original stock attachments
  const closeEditModalWithoutSaving = () => {
    if (activeAccountId) {
      for (const item of editMediaItems) {
        if (item.isNewlyUploaded && item.url) {
          cleanupUnreferencedUploadedMedia(activeAccountId, item.url);
        }
      }
    }
    setEditingStock(null);
  };

  // Save Edit
  const handleSaveEdit = async () => {
    if (!editingStock || !activeAccountId || isUploadingEditMedia) return;
    if (!editContent.trim()) {
      alert("投稿本文を入力してください。");
      return;
    }

    setIsSavingEdit(true);
    try {
      const nextMediaUrls =
        editMediaItems.length > 0 ? editMediaItems.map((m) => m.url).join(",") : null;
      const res = await fetch(`/api/accounts/${activeAccountId}/stock`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          stockId: editingStock.id,
          content: editContent,
          replyContent: editReplyContent || null,
          mediaUrls: nextMediaUrls,
          replyMediaUrls: editReplyMediaUrls || null,
        }),
      });

      const data = await res.json();
      if (res.ok && data.success) {
        stockPageCacheRef.current = {};
        setStocks((prev) =>
          prev.map((s) => (s.id === editingStock.id ? data.stock : s))
        );
        setEditingStock(null);
      } else {
        alert(data.error || "更新に失敗しました。");
      }
    } catch (err) {
      console.error(err);
      alert("更新中にエラーが発生しました。");
    } finally {
      setIsSavingEdit(false);
    }
  };

  // Clear All Deletable Unposted Stocks (Server-authoritative count + confirmation + cache invalidation)
  const clearAllStocks = async () => {
    if (isClearingAll) return;
    setIsClearingAll(true);
    try {
      // 1. Fetch exact deletable/excluded counts from DB before asking for confirmation
      const previewRes = await fetch(`/api/accounts/${activeAccountId}/stock/clear`, {
        method: "GET",
      });
      if (!previewRes.ok) {
        alert("削除対象件数の取得に失敗しました。データは削除されていません。");
        return;
      }
      const preview = await previewRes.json();
      const deletableCount = Number(preview?.deletableCount ?? 0);
      const pendingJobsToCancelCount = Number(preview?.pendingJobsToCancelCount ?? 0);
      const excludedProcessingCount = Number(
        preview?.excludedProcessingCount ?? preview?.excludedActiveJobCount ?? 0
      );
      const excludedPostedCount = Number(preview?.excludedPostedCount ?? 0);

      if (deletableCount <= 0) {
        const notes: string[] = [];
        if (excludedProcessingCount > 0) notes.push(`処理中: ${excludedProcessingCount}件`);
        if (excludedPostedCount > 0) notes.push(`投稿済み: ${excludedPostedCount}件`);
        alert(
          notes.length > 0
            ? `削除可能な未投稿ストックはありません。\n（保護対象：${notes.join(" / ")}）`
            : "削除可能な未投稿ストックはありません。"
        );
        return;
      }

      const detailNotes: string[] = [];
      if (pendingJobsToCancelCount > 0) {
        detailNotes.push(`・同時に取り消される予約（PENDING）: ${pendingJobsToCancelCount}件`);
      }
      if (excludedProcessingCount > 0) {
        detailNotes.push(`・処理中（PROCESSING）のため保護: ${excludedProcessingCount}件`);
      }
      if (excludedPostedCount > 0) {
        detailNotes.push(`・投稿済みのため保持: ${excludedPostedCount}件`);
      }
      const confirmMsg = [
        `このアカウントの未投稿ストック${deletableCount}件を削除します。よろしいですか？`,
        ...(detailNotes.length > 0 ? ["", ...detailNotes] : []),
        "",
        "※投稿履歴・投稿済みストック・自動投稿設定・他アカウント・R2メディアは変更されません。",
      ].join("\n");

      if (!confirm(confirmMsg)) {
        return;
      }

      // 2. Execute server-verified transactional cancel + delete
      const res = await fetch(`/api/accounts/${activeAccountId}/stock/clear`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedDeletableCount: deletableCount,
          expectedPendingJobsToCancelCount: pendingJobsToCancelCount,
        }),
      });
      const data = await res.json().catch(() => ({}));

      if (res.status === 409) {
        stockPageCacheRef.current = {};
        setPage(1);
        await fetchStocks(activeAccountId, 1, pageSize, filter, searchQuery);
        alert(
          data?.message ||
            "削除対象件数が変化しました。最新件数をご確認のうえ、もう一度お試しください。"
        );
        return;
      }

      if (res.ok && data?.success) {
        // 3. Clear ALL cached pages and re-fetch authoritative DB state
        stockPageCacheRef.current = {};
        if (data.counts) {
          setCounts(data.counts);
        } else if (
          typeof data.pendingCount === "number" &&
          typeof data.postedCount === "number" &&
          typeof data.totalCount === "number"
        ) {
          setCounts({
            pending: data.pendingCount,
            posted: data.postedCount,
            total: data.totalCount,
          });
        }
        setPage(1);
        await fetchStocks(activeAccountId, 1, pageSize, filter, searchQuery);

        const msgParts = [`未投稿ストック ${Number(data.deletedCount ?? 0)}件 を削除しました。`];
        if (Number(data.cancelledPendingJobsCount ?? 0) > 0) {
          msgParts.push(`（予約 ${data.cancelledPendingJobsCount}件 を取り消しました）`);
        }
        const remProc = Number(data.excludedProcessingCount ?? data.excludedActiveJobCount ?? 0);
        if (remProc > 0) {
          msgParts.push(`（処理中 ${remProc}件 は保護）`);
        }
        if (Number(data.excludedPostedCount ?? 0) > 0) {
          msgParts.push(`（投稿済み ${data.excludedPostedCount}件 は保持）`);
        }
        alert(msgParts.join("\n"));
      } else {
        alert(data?.message || data?.error || "削除に失敗しました。データは変更されていません。");
      }
    } catch (err) {
      console.error(err);
      alert("削除処理中にエラーが発生しました。");
    } finally {
      setIsClearingAll(false);
    }
  };

  const pendingCount = counts.pending;
  const postedCount = counts.posted;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "16px", maxWidth: "1200px", width: "100%", boxSizing: "border-box" }}>
      {/* Account Info Header & Switcher */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "12px",
          padding: "16px 20px",
          background: "rgba(255, 255, 255, 0.03)",
          border: "1px solid rgba(255, 255, 255, 0.08)",
          borderRadius: "12px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap", flex: 1, minWidth: "260px" }}>
          <span style={{ fontSize: "1.5rem" }}>👤</span>
          <div style={{ flex: 1, minWidth: "200px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
              {/* Account Dropdown Switcher for Mobile & Desktop */}
              {accounts.length > 1 ? (
                <select
                  value={activeAccountId}
                  onChange={(e) => {
                    const newId = e.target.value;
                    setSelectedAccountId(newId);
                    router.push(`/dashboard/accounts/${newId}/stock`);
                  }}
                  style={{
                    padding: "6px 12px",
                    borderRadius: "8px",
                    background: "rgba(0,0,0,0.4)",
                    border: "1px solid rgba(255,255,255,0.2)",
                    color: "#fff",
                    fontWeight: "bold",
                    fontSize: "1rem",
                    cursor: "pointer",
                  }}
                >
                  {accounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      @{acc.handle.replace(/^@/, "")} {acc.id === activeAccountId ? "（選択中）" : ""}
                    </option>
                  ))}
                </select>
              ) : (
                <span style={{ fontSize: "1.1rem", fontWeight: "bold", color: "#fff" }}>
                  {currentAccount?.handle ? `@${currentAccount.handle.replace(/^@/, "")}` : "アカウント"}
                </span>
              )}
            </div>
            <div style={{ fontSize: "0.8rem", color: "var(--text-muted)", marginTop: "4px" }}>
              自動投稿ストック管理（アカウント別完全分離）
            </div>
          </div>
        </div>

        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          <button
            onClick={() => setIsCsvModalOpen(true)}
            style={{
              padding: "9px 16px",
              borderRadius: "8px",
              background: "linear-gradient(135deg, #2563eb, #1d4ed8)",
              color: "#fff",
              border: "none",
              fontWeight: "bold",
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              gap: "6px",
              fontSize: "0.9rem",
            }}
          >
            <span>📁</span> CSV一括取り込み
          </button>
        </div>
      </div>

      {/* Mobile-Friendly Quick Navigation Bar */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))",
          gap: "8px",
          width: "100%",
        }}
      >
        <button
          disabled
          style={{
            padding: "10px 12px",
            borderRadius: "8px",
            background: "rgba(37, 99, 235, 0.25)",
            border: "1px solid #3b82f6",
            color: "#93c5fd",
            fontWeight: "bold",
            fontSize: "0.85rem",
            cursor: "default",
          }}
        >
          📝 ストック一覧
        </button>
        <button
          onClick={() => router.push(`/dashboard/settings/${activeAccountId}`)}
          style={{
            padding: "10px 12px",
            borderRadius: "8px",
            background: "rgba(255, 255, 255, 0.05)",
            border: "1px solid rgba(255, 255, 255, 0.12)",
            color: "#e4e4e7",
            fontSize: "0.85rem",
            cursor: "pointer",
          }}
        >
          ⏰ 投稿時間設定
        </button>
        <button
          onClick={() => router.push(`/dashboard/accounts/${activeAccountId}/queue`)}
          style={{
            padding: "10px 12px",
            borderRadius: "8px",
            background: "rgba(255, 255, 255, 0.05)",
            border: "1px solid rgba(255, 255, 255, 0.12)",
            color: "#e4e4e7",
            fontSize: "0.85rem",
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: "4px",
          }}
        >
          <span>📅 予約キュー</span>
          {pendingJobsCount > 0 && (
            <span
              style={{
                fontSize: "0.7rem",
                padding: "1px 6px",
                borderRadius: "10px",
                background: "#2563eb",
                color: "#fff",
              }}
            >
              {pendingJobsCount}
            </span>
          )}
        </button>
        <button
          onClick={() => router.push(`/dashboard/accounts/${activeAccountId}/logs`)}
          style={{
            padding: "10px 12px",
            borderRadius: "8px",
            background: "rgba(255, 255, 255, 0.05)",
            border: "1px solid rgba(255, 255, 255, 0.12)",
            color: "#e4e4e7",
            fontSize: "0.85rem",
            cursor: "pointer",
          }}
        >
          📜 投稿履歴
        </button>
      </div>

      {/* Operational Status & Next Post Dashboard Card */}
      <div
        className="glass-panel"
        style={{
          padding: "16px 20px",
          borderRadius: "12px",
          background: "rgba(255, 255, 255, 0.02)",
          border: "1px solid rgba(255, 255, 255, 0.08)",
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px", marginBottom: "12px" }}>
          <div style={{ fontWeight: "bold", color: "#fff", fontSize: "0.95rem", display: "flex", alignItems: "center", gap: "8px" }}>
            <span>📊 アカウント運用・予約ステータス</span>
          </div>
          <button
            onClick={handleSyncSchedule}
            disabled={isSyncingSchedule}
            style={{
              padding: "6px 12px",
              borderRadius: "6px",
              background: "rgba(59, 130, 246, 0.15)",
              border: "1px solid rgba(59, 130, 246, 0.3)",
              color: "#93c5fd",
              fontSize: "0.8rem",
              fontWeight: "bold",
              cursor: isSyncingSchedule ? "not-allowed" : "pointer",
              display: "flex",
              alignItems: "center",
              gap: "4px",
            }}
          >
            <span>🔄</span>
            {isSyncingSchedule ? "同期中..." : "予約Jobを即時同期"}
          </button>
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
            gap: "12px",
          }}
        >
          {/* Card 1: Next Scheduled Post */}
          <div style={{ padding: "12px", borderRadius: "8px", background: "rgba(0,0,0,0.2)", border: "1px solid rgba(255,255,255,0.06)" }}>
            <div style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>📅 次回予約Job予定時刻</div>
            <div style={{ fontSize: "0.95rem", fontWeight: "bold", color: nextJobTime ? "#6ee7b7" : "#a1a1aa", marginTop: "4px" }}>
              {nextJobTime
                ? new Date(nextJobTime).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" }) +
                  " (" +
                  new Date(nextJobTime).toLocaleDateString("ja-JP", { month: "numeric", day: "numeric" }) +
                  ")"
                : "予約なし（同期またはCron待機）"}
            </div>
            <div style={{ fontSize: "0.72rem", color: "var(--text-muted)", marginTop: "2px" }}>
              予約待ち: {pendingJobsCount}件
            </div>
          </div>

          {/* Card 2: Stock Balance */}
          <div style={{ padding: "12px", borderRadius: "8px", background: "rgba(0,0,0,0.2)", border: "1px solid rgba(255,255,255,0.06)" }}>
            <div style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>📝 ストック残数</div>
            <div style={{ fontSize: "0.95rem", fontWeight: "bold", color: "#60a5fa", marginTop: "4px" }}>
              未投稿 {pendingCount}件 / 済 {postedCount}件
            </div>
            <div style={{ fontSize: "0.72rem", color: "var(--text-muted)", marginTop: "2px" }}>
              合計 {stocks.length}件 登録済み
            </div>
          </div>

          {/* Card 3: Auto-Post Status (Interactive) */}
          <div style={{ padding: "12px", borderRadius: "8px", background: "rgba(0,0,0,0.2)", border: "1px solid rgba(255,255,255,0.06)", display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
            <div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>⚡ アカウント自動投稿</span>
                <span style={{ fontSize: "0.7rem", color: enabled ? "#34d399" : "#a1a1aa" }}>タップで切替</span>
              </div>
              <button
                type="button"
                onClick={handleInstantToggleAutoPost}
                disabled={isTogglingAutoPost}
                style={{
                  background: "none",
                  border: "none",
                  padding: "4px 0",
                  textAlign: "left",
                  fontSize: "0.95rem",
                  fontWeight: "bold",
                  color: isTogglingAutoPost ? "#fbbf24" : enabled ? "#34d399" : "#f87171",
                  cursor: isTogglingAutoPost ? "wait" : "pointer",
                  display: "flex",
                  alignItems: "center",
                  gap: "6px",
                  marginTop: "2px",
                }}
              >
                {isTogglingAutoPost ? "⏳ 保存中…" : enabled ? "● 自動投稿 ON" : "○ 自動投稿 OFF"}
              </button>
            </div>
            <div style={{ fontSize: "0.72rem", color: "var(--text-muted)", marginTop: "2px" }}>
              {enabled ? "Cron実行時に自動投稿されます" : "自動投稿は停止中です"}
            </div>
          </div>
        </div>
      </div>

      {/* Settings Panel */}
      <div className="glass-panel" style={{ padding: "24px", borderRadius: "12px" }}>
        <h2 style={{ fontSize: "1.25rem", fontWeight: "bold", marginBottom: "16px", color: "#fff" }}>
          ⚙️ 自動投稿設定（個別制御）
        </h2>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
            gap: "20px",
            marginBottom: "20px",
          }}
        >
          {/* ON/OFF Switch (Instant 1-Tap Save Completion) */}
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
              <label style={{ color: "var(--text-muted)", fontSize: "0.9rem" }}>
                自動ポスト稼働
              </label>
              <span style={{ fontSize: "0.72rem", color: enabled ? "#34d399" : "#a1a1aa" }}>タップで即時保存</span>
            </div>
            <button
              type="button"
              onClick={handleInstantToggleAutoPost}
              disabled={isTogglingAutoPost}
              style={{
                width: "100%",
                padding: "12px",
                borderRadius: "8px",
                border: enabled ? "1px solid rgba(16, 185, 129, 0.4)" : "1px solid rgba(255, 255, 255, 0.15)",
                background: enabled ? "rgba(16, 185, 129, 0.2)" : "rgba(255,255,255,0.05)",
                color: enabled ? "#10b981" : "#a1a1aa",
                fontWeight: "bold",
                fontSize: "1rem",
                cursor: isTogglingAutoPost ? "wait" : "pointer",
                transition: "all 0.15s ease",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: "8px",
                whiteSpace: "nowrap",
              }}
            >
              {isTogglingAutoPost ? (
                <span style={{ color: "#fbbf24" }}>⏳ 保存中…</span>
              ) : enabled ? (
                <span>● 自動投稿 ON</span>
              ) : (
                <span>○ 自動投稿 OFF</span>
              )}
            </button>

            {/* Feedback Alert */}
            {toggleFeedback && (
              <div
                style={{
                  fontSize: "0.75rem",
                  fontWeight: "bold",
                  color: toggleFeedback.type === "success" ? "#34d399" : "#f87171",
                  marginTop: "4px",
                }}
              >
                {toggleFeedback.text}
              </div>
            )}
          </div>

          {/* Post Order */}
          <div>
            <label style={{ display: "block", marginBottom: "8px", color: "var(--text-muted)", fontSize: "0.9rem" }}>
              投稿順序
            </label>
            <select
              value={order}
              onChange={(e) => setOrder(e.target.value)}
              style={{
                width: "100%",
                padding: "12px",
                borderRadius: "8px",
                background: "rgba(0,0,0,0.3)",
                border: "1px solid rgba(255,255,255,0.1)",
                color: "white",
              }}
            >
              <option value="SEQUENTIAL">上から順番に投稿 (古い順)</option>
              <option value="RANDOM">ランダムに選んで投稿</option>
            </select>
          </div>

          {/* Post Interval */}
          <div>
            <label style={{ display: "block", marginBottom: "8px", color: "var(--text-muted)", fontSize: "0.9rem" }}>
              投稿間隔 (ベース)
            </label>
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <input
                type="number"
                value={interval}
                onChange={(e) => setIntervalVal(Number(e.target.value))}
                style={{
                  width: "100%",
                  padding: "12px",
                  borderRadius: "8px",
                  background: "rgba(0,0,0,0.3)",
                  border: "1px solid rgba(255,255,255,0.1)",
                  color: "white",
                }}
              />
              <span style={{ color: "var(--text-muted)" }}>分</span>
            </div>
          </div>

          {/* Fluctuation */}
          <div>
            <label style={{ display: "block", marginBottom: "8px", color: "var(--text-muted)", fontSize: "0.9rem" }}>
              ゆらぎ (前後ランダム)
            </label>
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <span style={{ color: "var(--text-muted)" }}>±</span>
              <input
                type="number"
                value={fluctuation}
                onChange={(e) => setFluctuation(Number(e.target.value))}
                style={{
                  width: "100%",
                  padding: "12px",
                  borderRadius: "8px",
                  background: "rgba(0,0,0,0.3)",
                  border: "1px solid rgba(255,255,255,0.1)",
                  color: "white",
                }}
              />
              <span style={{ color: "var(--text-muted)" }}>分</span>
            </div>
          </div>

          {/* Self Reply Delay */}
          <div>
            <label style={{ display: "block", marginBottom: "8px", color: "var(--text-muted)", fontSize: "0.9rem" }}>
              ツリー返信遅延
            </label>
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <input
                type="number"
                value={normalPostReplyDelay}
                onChange={(e) => setNormalPostReplyDelay(Number(e.target.value))}
                style={{
                  width: "100%",
                  padding: "12px",
                  borderRadius: "8px",
                  background: "rgba(0,0,0,0.3)",
                  border: "1px solid rgba(255,255,255,0.1)",
                  color: "white",
                }}
              />
              <span style={{ color: "var(--text-muted)" }}>分後</span>
            </div>
          </div>
        </div>

        <button
          onClick={saveSettings}
          disabled={isSavingSettings}
          style={{
            width: "100%",
            padding: "12px",
            borderRadius: "8px",
            background: "rgba(255, 255, 255, 0.1)",
            border: "1px solid rgba(255, 255, 255, 0.2)",
            color: "#fff",
            fontWeight: "bold",
            cursor: isSavingSettings ? "not-allowed" : "pointer",
          }}
        >
          {isSavingSettings ? "保存中..." : "アカウント別設定を保存する"}
        </button>
      </div>

      {/* New Stock Registration Panel (Text + Image/Video Attachments) */}
      <form
        onSubmit={handleCreateStock}
        className="glass-panel"
        style={{
          padding: "20px 24px",
          borderRadius: "12px",
          display: "flex",
          flexDirection: "column",
          gap: "14px",
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: "8px",
          }}
        >
          <h2 style={{ fontSize: "1.15rem", fontWeight: "bold", color: "#fff", margin: 0 }}>
            ✍️ 新規投稿ストック登録（テキスト・画像・動画）
          </h2>
          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <button
              type="button"
              onClick={() => setIsImportModalOpen(true)}
              style={{
                padding: "6px 12px",
                borderRadius: "7px",
                background: "rgba(16, 185, 129, 0.16)",
                border: "1px solid rgba(16, 185, 129, 0.4)",
                color: "#6ee7b7",
                fontSize: "0.82rem",
                fontWeight: "bold",
                cursor: "pointer",
              }}
            >
              📥 投稿をコピー・取り込む（X / Threads）
            </button>
            <span style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>
              X公式API対応・画像自動最適化
            </span>
          </div>
        </div>

        {mediaUsageSummary?.available && (
          <div
            style={{
              padding: "7px 10px",
              borderRadius: "7px",
              background: "rgba(255, 255, 255, 0.025)",
              border: "1px solid rgba(255, 255, 255, 0.07)",
              fontSize: "0.74rem",
              color: "#a1a1aa",
              display: "flex",
              flexWrap: "wrap",
              gap: "10px",
              alignItems: "center",
            }}
          >
            <span style={{ color: "#93c5fd", fontWeight: "bold" }}>💾 メディア保存容量:</span>
            <span>
              {mediaUsageSummary.totalBytes >= 1024 * 1024
                ? `${(mediaUsageSummary.totalBytes / 1024 / 1024).toFixed(1)} MB`
                : `${Math.round(mediaUsageSummary.totalBytes / 1024)} KB`}
            </span>
            <span>画像 {mediaUsageSummary.imageCount} / 動画 {mediaUsageSummary.videoCount} / 計 {mediaUsageSummary.totalFileCount}件</span>
            {mediaUsageSummary.cleanupCandidates && (
              <span>・30日経過整理候補: {mediaUsageSummary.cleanupCandidates.candidateCount}件（自動削除OFF）</span>
            )}
          </div>
        )}

        <div>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              marginBottom: "6px",
              fontSize: "0.85rem",
              color: "var(--text-muted)",
            }}
          >
            <label htmlFor="new-stock-content">投稿本文（必須）</label>
            <span>{newContent.length} 文字</span>
          </div>
          <textarea
            id="new-stock-content"
            value={newContent}
            onChange={(e) => setNewContent(e.target.value)}
            rows={4}
            placeholder="自動投稿する本文を入力してください..."
            style={{
              width: "100%",
              padding: "12px",
              borderRadius: "8px",
              background: "rgba(0, 0, 0, 0.35)",
              border: "1px solid rgba(255, 255, 255, 0.14)",
              color: "#fff",
              fontSize: "0.95rem",
              lineHeight: "1.5",
              boxSizing: "border-box",
              resize: "vertical",
            }}
          />
        </div>

        {/* Media Attachment Picker + Previews */}
        {activeAccountId && (
          <MediaAttachmentEditor
            accountId={activeAccountId}
            items={newMediaItems}
            onChange={setNewMediaItems}
            onUploadingChange={setIsUploadingNewMedia}
            disabled={isSubmittingNewStock}
          />
        )}

        {/* Optional Tree Self-Reply */}
        <div>
          <label
            htmlFor="new-stock-reply"
            style={{
              display: "block",
              marginBottom: "6px",
              fontSize: "0.82rem",
              color: "var(--text-muted)",
            }}
          >
            ツリー自動返信本文（任意）
          </label>
          <textarea
            id="new-stock-reply"
            value={newReplyContent}
            onChange={(e) => setNewReplyContent(e.target.value)}
            rows={2}
            placeholder="親投稿にぶら下げる返信文がある場合のみ入力"
            style={{
              width: "100%",
              padding: "10px 12px",
              borderRadius: "8px",
              background: "rgba(0, 0, 0, 0.25)",
              border: "1px solid rgba(255, 255, 255, 0.1)",
              color: "#fff",
              fontSize: "0.88rem",
              boxSizing: "border-box",
              resize: "vertical",
            }}
          />
        </div>

        {newStockFeedback && (
          <div
            role="status"
            style={{
              padding: "10px 12px",
              borderRadius: "8px",
              fontSize: "0.85rem",
              fontWeight: "bold",
              background:
                newStockFeedback.type === "success"
                  ? "rgba(16, 185, 129, 0.14)"
                  : "rgba(239, 68, 68, 0.14)",
              border:
                newStockFeedback.type === "success"
                  ? "1px solid rgba(16, 185, 129, 0.35)"
                  : "1px solid rgba(239, 68, 68, 0.35)",
              color: newStockFeedback.type === "success" ? "#34d399" : "#fca5a5",
            }}
          >
            {newStockFeedback.text}
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button
            type="submit"
            disabled={isSubmittingNewStock || isUploadingNewMedia || !newContent.trim()}
            style={{
              padding: "11px 22px",
              borderRadius: "8px",
              background:
                isSubmittingNewStock || isUploadingNewMedia || !newContent.trim()
                  ? "rgba(37, 99, 235, 0.35)"
                  : "linear-gradient(135deg, #2563eb, #1d4ed8)",
              color: "#fff",
              border: "none",
              fontWeight: "bold",
              fontSize: "0.92rem",
              cursor:
                isSubmittingNewStock || isUploadingNewMedia || !newContent.trim()
                  ? "not-allowed"
                  : "pointer",
            }}
          >
            {isUploadingNewMedia
              ? "⏳ メディアアップロード中..."
              : isSubmittingNewStock
                ? "⏳ 登録中..."
                : "＋ ストックに登録する"}
          </button>
        </div>
      </form>

      {/* Stock List Section */}
      <div className="glass-panel" style={{ padding: "24px", borderRadius: "12px" }}>
        {/* Header with Stats & Actions */}
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: "20px",
            flexWrap: "wrap",
            gap: "16px",
          }}
        >
          <div>
            <h2 style={{ fontSize: "1.25rem", fontWeight: "bold", color: "#fff", display: "flex", alignItems: "center", gap: "10px" }}>
              <span>📝 投稿ストック一覧</span>
              <span
                style={{
                  backgroundColor: "rgba(59, 130, 246, 0.2)",
                  color: "#60a5fa",
                  padding: "2px 10px",
                  borderRadius: "12px",
                  fontSize: "0.85rem",
                  fontWeight: "bold",
                }}
              >
                合計 {counts.total}件
              </span>
            </h2>
            <div style={{ display: "flex", gap: "12px", marginTop: "6px", fontSize: "0.85rem" }}>
              <span style={{ color: "#34d399" }}>● 未投稿: {pendingCount}件</span>
              <span style={{ color: "#f87171" }}>● 投稿済み: {postedCount}件</span>
            </div>
          </div>

          <div style={{ display: "flex", gap: "10px", flexWrap: "wrap", alignItems: "center" }}>
            {/* Page Size Switcher (5 / 10 / 20) */}
            <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <span style={{ fontSize: "0.8rem", color: "var(--text-muted)" }}>表示件数:</span>
              <select
                value={pageSize}
                onChange={(e) => {
                  const newPs = Number(e.target.value);
                  setPageSize(newPs);
                  setPage(1);
                  fetchStocks(activeAccountId, 1, newPs, filter, searchQuery);
                }}
                style={{
                  padding: "6px 8px",
                  borderRadius: "6px",
                  background: "rgba(0,0,0,0.4)",
                  border: "1px solid rgba(255,255,255,0.2)",
                  color: "#fff",
                  fontSize: "0.85rem",
                  cursor: "pointer",
                }}
              >
                <option value={5}>5件</option>
                <option value={10}>10件</option>
                <option value={20}>20件</option>
              </select>
            </div>

            <button
              onClick={() => setIsCsvModalOpen(true)}
              style={{
                padding: "8px 14px",
                borderRadius: "8px",
                background: "rgba(255, 255, 255, 0.08)",
                border: "1px solid rgba(255, 255, 255, 0.15)",
                color: "#fff",
                fontSize: "0.85rem",
                cursor: "pointer",
              }}
            >
              ＋ CSVインポート
            </button>
            <button
              onClick={clearAllStocks}
              disabled={isClearingAll || counts.total === 0}
              style={{
                padding: "8px 14px",
                borderRadius: "8px",
                background: "rgba(239, 68, 68, 0.1)",
                border: "1px solid rgba(239, 68, 68, 0.3)",
                color: "#f87171",
                fontSize: "0.85rem",
                cursor: isClearingAll || counts.total === 0 ? "not-allowed" : "pointer",
              }}
            >
              {isClearingAll ? "お掃除中..." : "🧹 全件お掃除"}
            </button>
          </div>
        </div>

        {/* Filter and Search Bar */}
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: "12px",
            marginBottom: "16px",
            flexWrap: "wrap",
          }}
        >
          {/* Filter Tabs */}
          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
            <button
              onClick={() => {
                setFilter("pending");
                setPage(1);
                fetchStocks(activeAccountId, 1, pageSize, "pending", searchQuery);
              }}
              style={{
                padding: "6px 14px",
                borderRadius: "6px",
                border: "none",
                fontSize: "0.85rem",
                fontWeight: "bold",
                cursor: "pointer",
                background: filter === "pending" ? "#2563eb" : "rgba(255,255,255,0.05)",
                color: "#fff",
              }}
            >
              未投稿 ({pendingCount})
            </button>
            <button
              onClick={() => {
                setFilter("posted");
                setPage(1);
                fetchStocks(activeAccountId, 1, pageSize, "posted", searchQuery);
              }}
              style={{
                padding: "6px 14px",
                borderRadius: "6px",
                border: "none",
                fontSize: "0.85rem",
                fontWeight: "bold",
                cursor: "pointer",
                background: filter === "posted" ? "#2563eb" : "rgba(255,255,255,0.05)",
                color: "#fff",
              }}
            >
              投稿済み ({postedCount})
            </button>
            <button
              onClick={() => {
                setFilter("all");
                setPage(1);
                fetchStocks(activeAccountId, 1, pageSize, "all", searchQuery);
              }}
              style={{
                padding: "6px 14px",
                borderRadius: "6px",
                border: "none",
                fontSize: "0.85rem",
                fontWeight: "bold",
                cursor: "pointer",
                background: filter === "all" ? "#2563eb" : "rgba(255,255,255,0.05)",
                color: "#fff",
              }}
            >
              すべて ({counts.total})
            </button>
          </div>

          {/* Search Input */}
          <div style={{ flex: 1, minWidth: "180px", maxWidth: "320px" }}>
            <input
              type="text"
              placeholder="🔍 投稿文を検索..."
              value={searchQuery}
              onChange={(e) => {
                const val = e.target.value;
                setSearchQuery(val);
                setPage(1);
                fetchStocks(activeAccountId, 1, pageSize, filter, val);
              }}
              style={{
                width: "100%",
                padding: "8px 12px",
                borderRadius: "6px",
                background: "rgba(0,0,0,0.3)",
                border: "1px solid rgba(255,255,255,0.1)",
                color: "#fff",
                fontSize: "0.85rem",
                boxSizing: "border-box",
              }}
            />
          </div>
        </div>

        {/* Stock Items List */}
        {loading ? (
          <p style={{ textAlign: "center", color: "#a1a1aa", padding: "40px" }}>
            ⏳ 読み込み中...
          </p>
        ) : stocks.length === 0 ? (
          <div
            style={{
              padding: "40px",
              textAlign: "center",
              background: "rgba(255, 255, 255, 0.02)",
              borderRadius: "8px",
              border: "1px dashed rgba(255, 255, 255, 0.1)",
            }}
          >
            <p style={{ color: "#a1a1aa", fontSize: "0.95rem" }}>
              該当するストックはありません。
            </p>
            <button
              onClick={() => setIsCsvModalOpen(true)}
              style={{
                marginTop: "12px",
                padding: "8px 16px",
                borderRadius: "6px",
                background: "rgba(59, 130, 246, 0.2)",
                color: "#60a5fa",
                border: "1px solid rgba(59, 130, 246, 0.4)",
                cursor: "pointer",
                fontSize: "0.85rem",
              }}
            >
              CSVからインポートする
            </button>
          </div>
        ) : (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "12px",
              maxHeight: "650px",
              overflowY: "auto",
              paddingRight: "6px",
            }}
          >
            {stocks.map((stock: NormalPostStockItem, i: number) => (
              <div
                key={stock.id}
                style={{
                  background: "rgba(0, 0, 0, 0.3)",
                  padding: "16px 20px",
                  borderRadius: "10px",
                  borderLeft: stock.isPosted
                    ? "4px solid #ef4444"
                    : "4px solid #10b981",
                  borderTop: "1px solid rgba(255, 255, 255, 0.05)",
                  borderRight: "1px solid rgba(255, 255, 255, 0.05)",
                  borderBottom: "1px solid rgba(255, 255, 255, 0.05)",
                }}
              >
                {/* Item Header */}
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    marginBottom: "10px",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                    <span style={{ fontSize: "0.8rem", color: "#71717a", fontWeight: "bold" }}>
                      #{(page - 1) * pageSize + i + 1}
                    </span>
                    <span
                      style={{
                        fontSize: "0.75rem",
                        padding: "2px 8px",
                        borderRadius: "10px",
                        background: stock.isPosted
                          ? "rgba(239, 68, 68, 0.2)"
                          : "rgba(16, 185, 129, 0.2)",
                        color: stock.isPosted ? "#f87171" : "#34d399",
                        fontWeight: "bold",
                      }}
                    >
                      {stock.isPosted ? "投稿済み" : "待機中"}
                    </span>
                    {stock.id === nextSequentialStockId && !stock.isPosted && (
                      <span
                        style={{
                          fontSize: "0.75rem",
                          padding: "2px 8px",
                          borderRadius: "10px",
                          background: "rgba(245, 158, 11, 0.2)",
                          color: "#fbbf24",
                          border: "1px solid rgba(245, 158, 11, 0.4)",
                          fontWeight: "bold",
                        }}
                      >
                        👉 次回投稿対象 (古い順)
                      </span>
                    )}
                  </div>

                  {/* Action Buttons */}
                  <div style={{ display: "flex", gap: "8px" }}>
                    <button
                      onClick={() => openEditModal(stock)}
                      style={{
                        background: "rgba(255, 255, 255, 0.05)",
                        border: "1px solid rgba(255, 255, 255, 0.1)",
                        color: "#60a5fa",
                        padding: "4px 10px",
                        borderRadius: "6px",
                        fontSize: "0.8rem",
                        cursor: "pointer",
                      }}
                    >
                      ✏️ 編集
                    </button>
                    <button
                      onClick={() => handleDeleteStock(stock.id)}
                      style={{
                        background: "rgba(239, 68, 68, 0.05)",
                        border: "1px solid rgba(239, 68, 68, 0.2)",
                        color: "#f87171",
                        padding: "4px 10px",
                        borderRadius: "6px",
                        fontSize: "0.8rem",
                        cursor: "pointer",
                      }}
                    >
                      🗑️ 削除
                    </button>
                  </div>
                </div>

                {/* Main Content */}
                <p
                  style={{
                    whiteSpace: "pre-wrap",
                    marginBottom: stock.replyContent || stock.mediaUrls ? "10px" : "0",
                    color: "#f4f4f5",
                    fontSize: "0.95rem",
                    lineHeight: "1.5",
                  }}
                >
                  {stock.content}
                </p>

                {/* Media Preview (Images: thumbnails + count; Video: non-autoplay preview + icon) */}
                {stock.mediaUrls && (() => {
                  const mediaItems = parseStockMediaItems(stock.mediaUrls);
                  if (mediaItems.length === 0) return null;
                  const videoItem = mediaItems.find((m) => m.kind === "VIDEO");
                  if (videoItem) {
                    return (
                      <div style={{ marginBottom: "10px" }}>
                        <div
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "6px",
                            fontSize: "0.78rem",
                            fontWeight: "bold",
                            color: "#c4b5fd",
                            background: "rgba(139, 92, 246, 0.16)",
                            border: "1px solid rgba(139, 92, 246, 0.35)",
                            padding: "2px 8px",
                            borderRadius: "999px",
                            marginBottom: "8px",
                          }}
                        >
                          <span>🎬</span>
                          <span>動画添付 (1本)</span>
                        </div>
                        <div style={{ maxWidth: "320px" }}>
                          <video
                            src={videoItem.url}
                            controls
                            preload="metadata"
                            playsInline
                            style={{
                              width: "100%",
                              maxHeight: "180px",
                              borderRadius: "8px",
                              border: "1px solid rgba(255,255,255,0.12)",
                              background: "#000",
                            }}
                          />
                        </div>
                      </div>
                    );
                  }
                  return (
                    <div style={{ marginBottom: "10px" }}>
                      <div
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "6px",
                          fontSize: "0.78rem",
                          fontWeight: "bold",
                          color: "#93c5fd",
                          background: "rgba(59, 130, 246, 0.15)",
                          border: "1px solid rgba(59, 130, 246, 0.3)",
                          padding: "2px 8px",
                          borderRadius: "999px",
                          marginBottom: "8px",
                        }}
                      >
                        <span>🖼️</span>
                        <span>添付画像 {mediaItems.length}枚</span>
                      </div>
                      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                        {mediaItems.map((m, mIdx) => (
                          <img
                            key={`${m.url}-${mIdx}`}
                            src={m.url}
                            alt={`添付画像 ${mIdx + 1}`}
                            loading="lazy"
                            style={{
                              width: "72px",
                              height: "72px",
                              objectFit: "cover",
                              borderRadius: "8px",
                              border: "1px solid rgba(255,255,255,0.14)",
                              background: "rgba(0,0,0,0.4)",
                            }}
                          />
                        ))}
                      </div>
                    </div>
                  );
                })()}

                {/* Reply Content */}
                {stock.replyContent && (
                  <div
                    style={{
                      background: "rgba(255, 255, 255, 0.03)",
                      padding: "10px 14px",
                      borderRadius: "6px",
                      borderLeft: "2px solid #3b82f6",
                      marginTop: "8px",
                    }}
                  >
                    <p style={{ fontSize: "0.75rem", color: "#60a5fa", marginBottom: "4px", fontWeight: "bold" }}>
                      ↳ ツリー自動返信 (スレッド)
                    </p>
                    <p style={{ fontSize: "0.88rem", whiteSpace: "pre-wrap", color: "#d4d4d8" }}>
                      {stock.replyContent}
                    </p>
                    {stock.replyMediaUrls && (
                      <p style={{ fontSize: "0.75rem", color: "#60a5fa", marginTop: "4px" }}>
                        📸 返信添付メディアあり
                      </p>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Pagination Bar */}
        {totalItemsCount > 0 && (
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              marginTop: "20px",
              paddingTop: "16px",
              borderTop: "1px solid rgba(255, 255, 255, 0.08)",
              flexWrap: "wrap",
              gap: "12px",
            }}
          >
            <button
              type="button"
              onClick={() => {
                const prev = Math.max(1, page - 1);
                setPage(prev);
                fetchStocks(activeAccountId, prev, pageSize, filter, searchQuery);
              }}
              disabled={page <= 1 || loading}
              style={{
                padding: "8px 16px",
                borderRadius: "8px",
                background: page <= 1 ? "rgba(255, 255, 255, 0.03)" : "rgba(255, 255, 255, 0.08)",
                border: "1px solid rgba(255, 255, 255, 0.15)",
                color: page <= 1 ? "rgba(255, 255, 255, 0.3)" : "#fff",
                fontWeight: "bold",
                fontSize: "0.85rem",
                cursor: page <= 1 || loading ? "not-allowed" : "pointer",
                transition: "all 0.15s ease",
              }}
            >
              ＜ 前へ
            </button>

            <div style={{ fontSize: "0.88rem", color: "#fff", fontWeight: "bold" }}>
              {page} / {totalPages} ページ{" "}
              <span style={{ color: "var(--text-muted)", fontSize: "0.8rem", fontWeight: "normal" }}>
                (全 {totalItemsCount} 件)
              </span>
            </div>

            <button
              type="button"
              onClick={() => {
                const next = Math.min(totalPages, page + 1);
                setPage(next);
                fetchStocks(activeAccountId, next, pageSize, filter, searchQuery);
              }}
              disabled={page >= totalPages || loading}
              style={{
                padding: "8px 16px",
                borderRadius: "8px",
                background: page >= totalPages ? "rgba(255, 255, 255, 0.03)" : "rgba(255, 255, 255, 0.08)",
                border: "1px solid rgba(255, 255, 255, 0.15)",
                color: page >= totalPages ? "rgba(255, 255, 255, 0.3)" : "#fff",
                fontWeight: "bold",
                fontSize: "0.85rem",
                cursor: page >= totalPages || loading ? "not-allowed" : "pointer",
                transition: "all 0.15s ease",
              }}
            >
              次へ ＞
            </button>
          </div>
        )}
      </div>

      {/* Edit Modal */}
      {editingStock && (
        <div
          style={{
            position: "fixed",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: "rgba(0,0,0,0.75)",
            backdropFilter: "blur(4px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 9999,
            padding: "16px",
          }}
          onClick={closeEditModalWithoutSaving}
        >
          <div
            style={{
              backgroundColor: "#18181b",
              border: "1px solid rgba(255,255,255,0.15)",
              borderRadius: "16px",
              width: "100%",
              maxWidth: "600px",
              maxHeight: "90vh",
              overflowY: "auto",
              padding: "24px",
              boxShadow: "0 25px 50px -12px rgba(0, 0, 0, 0.5)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 style={{ fontSize: "1.2rem", fontWeight: "bold", color: "#fff", marginBottom: "16px" }}>
              ✏️ 投稿ストックの編集
            </h3>

            <div style={{ marginBottom: "16px" }}>
              <label style={{ display: "block", marginBottom: "6px", color: "var(--text-muted)", fontSize: "0.85rem" }}>
                メイン投稿本文 (必須)
              </label>
              <textarea
                value={editContent}
                onChange={(e) => setEditContent(e.target.value)}
                rows={5}
                style={{
                  width: "100%",
                  padding: "12px",
                  borderRadius: "8px",
                  background: "rgba(0,0,0,0.3)",
                  border: "1px solid rgba(255,255,255,0.15)",
                  color: "#fff",
                  fontSize: "0.95rem",
                }}
              />
            </div>

            <div style={{ marginBottom: "16px" }}>
              <label style={{ display: "block", marginBottom: "6px", color: "var(--text-muted)", fontSize: "0.85rem" }}>
                ツリー自動返信本文 (任意)
              </label>
              <textarea
                value={editReplyContent}
                onChange={(e) => setEditReplyContent(e.target.value)}
                rows={3}
                placeholder="親投稿の投稿直後にぶら下げるプロモ返信など"
                style={{
                  width: "100%",
                  padding: "12px",
                  borderRadius: "8px",
                  background: "rgba(0,0,0,0.3)",
                  border: "1px solid rgba(255,255,255,0.15)",
                  color: "#fff",
                  fontSize: "0.95rem",
                }}
              />
            </div>

            <div style={{ marginBottom: "20px" }}>
              <label style={{ display: "block", marginBottom: "8px", color: "var(--text-muted)", fontSize: "0.85rem" }}>
                添付メディア（画像の追加・取り消し / 動画の差し替え）
              </label>
              {activeAccountId && (
                <MediaAttachmentEditor
                  accountId={activeAccountId}
                  items={editMediaItems}
                  onChange={setEditMediaItems}
                  onUploadingChange={setIsUploadingEditMedia}
                  disabled={isSavingEdit}
                  compact
                />
              )}
            </div>

            <div style={{ display: "flex", justifyContent: "flex-end", gap: "12px" }}>
              <button
                onClick={closeEditModalWithoutSaving}
                disabled={isSavingEdit || isUploadingEditMedia}
                style={{
                  padding: "10px 18px",
                  borderRadius: "8px",
                  background: "rgba(255,255,255,0.05)",
                  border: "1px solid rgba(255,255,255,0.1)",
                  color: "#fff",
                  cursor: isSavingEdit || isUploadingEditMedia ? "not-allowed" : "pointer",
                }}
              >
                キャンセル
              </button>
              <button
                onClick={handleSaveEdit}
                disabled={isSavingEdit || isUploadingEditMedia}
                style={{
                  padding: "10px 22px",
                  borderRadius: "8px",
                  background: "linear-gradient(135deg, #2563eb, #1d4ed8)",
                  color: "#fff",
                  border: "none",
                  fontWeight: "bold",
                  cursor: isSavingEdit || isUploadingEditMedia ? "not-allowed" : "pointer",
                }}
              >
                {isUploadingEditMedia
                  ? "アップロード中..."
                  : isSavingEdit
                    ? "保存中..."
                    : "変更を保存"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CSV Import Modal */}
      {activeAccountId && (
        <CsvImportModal
          isOpen={isCsvModalOpen}
          onClose={() => setIsCsvModalOpen(false)}
          accountId={activeAccountId}
          onImportSuccess={(count) => {
            alert(`${count}件の新規ストックを取り込みました！🎉`);
            stockPageCacheRef.current = {};
            if (activeAccountId) fetchStocks(activeAccountId, 1, pageSize, filter, searchQuery);
          }}
        />
      )}

      {/* Auto-Threads Ported Post Copy & Import Modal (Phase 8-44) */}
      {activeAccountId && (
        <PostImportModal
          isOpen={isImportModalOpen}
          onClose={() => setIsImportModalOpen(false)}
          currentAccountId={activeAccountId}
          accounts={
            accounts.length > 0
              ? accounts.map((a) => ({ id: a.id, handle: a.handle }))
              : [{ id: activeAccountId, handle: currentAccount?.handle || "account" }]
          }
          onApplyToForm={({ targetAccountId, content, replyContent, mediaItems, sourceUrl }) => {
            if (targetAccountId && targetAccountId !== activeAccountId) {
              setSelectedAccountId(targetAccountId);
              router.push(`/dashboard/accounts/${targetAccountId}/stock`);
            }
            setNewContent(content);
            if (replyContent !== undefined) {
              setNewReplyContent(replyContent);
            }
            setNewMediaItems(mediaItems);
            setNewStockFeedback({
              text: sourceUrl
                ? "✓ 取り込み内容をフォームへ反映しました（確認後に「ストックに登録する」を押してください）"
                : "✓ 貼り付け内容をフォームへ反映しました（確認後に「ストックに登録する」を押してください）",
              type: "success",
            });
          }}
          onBatchSaved={(savedCount, targetAccountId) => {
            stockPageCacheRef.current = {};
            if (targetAccountId === activeAccountId) {
              fetchStocks(activeAccountId, 1, pageSize, filter, searchQuery);
              fetch("/api/media/usage")
                .then((r) => (r.ok ? r.json() : null))
                .then((u) => {
                  if (u) setMediaUsageSummary(u);
                })
                .catch(() => {});
            }
            setNewStockFeedback({
              text: `✓ トレイから ${savedCount}件をストックへ一括登録しました`,
              type: "success",
            });
          }}
        />
      )}
    </div>
  );
}
