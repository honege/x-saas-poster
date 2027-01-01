"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  Search,
  Pencil,
  Trash2,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  MessageSquare,
  Copy,
  Play,
  X,
  Save,
  Loader2,
} from "lucide-react";
import type { XAccountSummary } from "@/components/AccountContext";
import { formatAccountLabel } from "@/lib/accountLabel";

export type StockType = "TEXT_A" | "TEXT_B" | "MEDIA";

type StockItem = {
  id: string;
  xAccountId: string;
  content: string;
  mediaUrls: string | null;
  replyContent: string | null;
  replyMediaUrls: string | null;
  isPosted: boolean;
  stockType?: StockType;
  createdAt: string;
};

type StockApiResponse = {
  stocks: StockItem[];
  page: number;
  pageSize: number;
  totalCount: number;
  pendingCount: number;
  postedCount: number;
  filteredCount: number;
  totalPages: number;
  counts?: { total: number; pending: number; posted: number };
  categoryCounts?: { TEXT_A: number; TEXT_B: number; MEDIA: number };
};

type Props = {
  accountId: string;
  accounts?: XAccountSummary[];
  totalStockCount: number;
  defaultOpen?: boolean;
  refreshKey?: number;
  onCountsChanged?: () => void;
};

function parseMediaList(raw: string | null | undefined): string[] {
  if (!raw || typeof raw !== "string") return [];
  return raw
    .split(",")
    .map((u) => u.trim())
    .filter((u) => u.startsWith("http://") || u.startsWith("https://"));
}

function isVideoUrl(url: string): boolean {
  const clean = url.split("?")[0].toLowerCase();
  return clean.endsWith(".mp4") || clean.endsWith(".mov") || clean.endsWith(".webm");
}

function formatShortDate(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleDateString("ja-JP", { month: "numeric", day: "numeric" });
  } catch {
    return "";
  }
}

function getStockTypeMeta(st?: string): { label: string; bg: string; border: string; color: string } {
  if (st === "TEXT_B") {
    return {
      label: "テキストB",
      bg: "rgba(16, 185, 129, 0.16)",
      border: "rgba(16, 185, 129, 0.35)",
      color: "#6ee7b7",
    };
  }
  if (st === "MEDIA") {
    return {
      label: "メディア",
      bg: "rgba(245, 158, 11, 0.16)",
      border: "rgba(245, 158, 11, 0.35)",
      color: "#fcd34d",
    };
  }
  return {
    label: "テキストA",
    bg: "rgba(59, 130, 246, 0.16)",
    border: "rgba(59, 130, 246, 0.35)",
    color: "#93c5fd",
  };
}

export function DashboardStockAccordion({
  accountId,
  accounts = [],
  totalStockCount,
  defaultOpen = false,
  refreshKey = 0,
  onCountsChanged,
}: Props) {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const [filter, setFilter] = useState<"pending" | "posted" | "all">("pending");
  const [stockTypeFilter, setStockTypeFilter] = useState<"ALL" | StockType>("ALL");
  const [searchInput, setSearchInput] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(5);

  const [stocks, setStocks] = useState<StockItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [totalPages, setTotalPages] = useState(1);
  const [pendingCount, setPendingCount] = useState(0);
  const [postedCount, setPostedCount] = useState(0);
  const [filteredCount, setFilteredCount] = useState(0);

  // Selection & Bulk Actions
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [isBulkActing, setIsBulkActing] = useState(false);
  const [showCopyModal, setShowCopyModal] = useState(false);
  const [copyTargetAccountId, setCopyTargetAccountId] = useState("");

  // Edit modal state
  const [editing, setEditing] = useState<StockItem | null>(null);
  const [editContent, setEditContent] = useState("");
  const [editReplyContent, setEditReplyContent] = useState("");
  const [editStockType, setEditStockType] = useState<StockType>("TEXT_A");
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const cacheRef = useRef<Record<string, StockApiResponse>>({});
  const reqIdRef = useRef(0);
  const activeAccountRef = useRef(accountId);
  activeAccountRef.current = accountId;

  const clearAccountCache = useCallback((targetAccountId: string) => {
    const prefix = `${targetAccountId}_`;
    for (const k of Object.keys(cacheRef.current)) {
      if (k.startsWith(prefix)) {
        delete cacheRef.current[k];
      }
    }
  }, []);

  const fetchPage = useCallback(
    async (
      targetAccountId: string,
      targetFilter: "pending" | "posted" | "all",
      targetStockType: "ALL" | StockType,
      targetQuery: string,
      targetPageSize: number,
      targetPage: number,
      forceRefresh = false
    ) => {
      if (!targetAccountId) return;
      const cacheKey = `${targetAccountId}_${targetFilter}_${targetStockType}_${targetQuery.trim()}_${targetPageSize}_${targetPage}`;
      if (!forceRefresh && cacheRef.current[cacheKey]) {
        const c = cacheRef.current[cacheKey];
        if (activeAccountRef.current === targetAccountId) {
          setStocks(c.stocks);
          setPage(c.page);
          setTotalPages(c.totalPages);
          setPendingCount(c.pendingCount);
          setPostedCount(c.postedCount);
          setFilteredCount(c.filteredCount);
          setErrorMsg(null);
          setLoading(false);
        }
        return;
      }

      const myReqId = ++reqIdRef.current;
      setLoading(true);
      setErrorMsg(null);

      try {
        const params = new URLSearchParams({
          filter: targetFilter,
          stockType: targetStockType,
          page: String(targetPage),
          pageSize: String(targetPageSize),
        });
        if (targetQuery.trim() !== "") {
          params.set("q", targetQuery.trim());
        }
        const res = await fetch(`/api/accounts/${encodeURIComponent(targetAccountId)}/stock?${params.toString()}`);
        if (!res.ok) {
          throw new Error("ストック一覧の取得に失敗しました");
        }
        const data: StockApiResponse = await res.json();
        cacheRef.current[cacheKey] = data;

        if (myReqId === reqIdRef.current && activeAccountRef.current === targetAccountId) {
          setStocks(Array.isArray(data.stocks) ? data.stocks : []);
          setPage(data.page || targetPage);
          setTotalPages(Math.max(1, data.totalPages || 1));
          setPendingCount(Number(data.pendingCount ?? data.counts?.pending ?? 0));
          setPostedCount(Number(data.postedCount ?? data.counts?.posted ?? 0));
          setFilteredCount(Number(data.filteredCount ?? data.totalCount ?? 0));
        }
      } catch (err: any) {
        if (myReqId === reqIdRef.current && activeAccountRef.current === targetAccountId) {
          setErrorMsg(err?.message || "読み込みエラー");
        }
      } finally {
        if (myReqId === reqIdRef.current && activeAccountRef.current === targetAccountId) {
          setLoading(false);
        }
      }
    },
    []
  );

  // Reset UI cleanly on account switch (never flash previous account's stocks)
  useEffect(() => {
    setStocks([]);
    setSelectedIds([]);
    setPage(1);
    setSearchInput("");
    setSearchQuery("");
    setEditing(null);
    setShowCopyModal(false);
    setErrorMsg(null);
    setPendingCount(0);
    setPostedCount(0);
    setFilteredCount(0);
    if (isOpen && accountId) {
      fetchPage(accountId, filter, stockTypeFilter, "", pageSize, 1, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId]);

  // Lazy-fetch ONLY when accordion is open
  useEffect(() => {
    if (!isOpen || !accountId) return;
    fetchPage(accountId, filter, stockTypeFilter, searchQuery, pageSize, page, false);
  }, [isOpen, accountId, filter, stockTypeFilter, searchQuery, pageSize, page, fetchPage]);

  // External cache invalidation trigger (e.g. after CSV import, manual add, or 全件お掃除)
  const prevRefreshKeyRef = useRef(refreshKey);
  useEffect(() => {
    if (prevRefreshKeyRef.current !== refreshKey) {
      prevRefreshKeyRef.current = refreshKey;
      clearAccountCache(accountId);
      setSelectedIds([]);
      if (isOpen && accountId) {
        fetchPage(accountId, filter, stockTypeFilter, searchQuery, pageSize, 1, true);
      }
    }
  }, [refreshKey, accountId, isOpen, filter, stockTypeFilter, searchQuery, pageSize, clearAccountCache, fetchPage]);

  // Debounce search input
  useEffect(() => {
    if (!isOpen) return;
    const t = setTimeout(() => {
      if (searchInput.trim() !== searchQuery) {
        setPage(1);
        setSearchQuery(searchInput.trim());
      }
    }, 300);
    return () => clearTimeout(t);
  }, [searchInput, searchQuery, isOpen]);

  const allVisibleSelected = stocks.length > 0 && stocks.every((s) => selectedIds.includes(s.id));

  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      const vis = new Set(stocks.map((s) => s.id));
      setSelectedIds((prev) => prev.filter((id) => !vis.has(id)));
    } else {
      const next = new Set(selectedIds);
      for (const s of stocks) next.add(s.id);
      setSelectedIds(Array.from(next));
    }
  };

  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleBulkCategoryChange = async (targetType: StockType) => {
    if (selectedIds.length === 0 || isBulkActing) return;
    setIsBulkActing(true);
    try {
      const res = await fetch(`/api/accounts/${encodeURIComponent(accountId)}/stock/bulk`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "update_type", ids: selectedIds, stockType: targetType }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.error || "分類変更に失敗しました。");
        return;
      }
      clearAccountCache(accountId);
      setSelectedIds([]);
      await fetchPage(accountId, filter, stockTypeFilter, searchQuery, pageSize, page, true);
      onCountsChanged?.();
    } catch {
      alert("通信エラーが発生しました。");
    } finally {
      setIsBulkActing(false);
    }
  };

  const handleBulkDelete = async () => {
    if (selectedIds.length === 0) {
      alert("削除するストックを選択してください。");
      return;
    }
    if (isBulkActing) return;
    if (!confirm(`選択中の ${selectedIds.length}件 を削除しますか？\n※紐づく未開始予約(PENDING)は安全に取り消され、実行中(PROCESSING)のストックは保護されます。`)) return;
    setIsBulkActing(true);
    try {
      const res = await fetch(`/api/accounts/${encodeURIComponent(accountId)}/stock/bulk`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete", ids: selectedIds }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.error || "一括削除に失敗しました。");
        return;
      }
      clearAccountCache(accountId);
      setSelectedIds([]);
      setPage(1);
      await fetchPage(accountId, filter, stockTypeFilter, searchQuery, pageSize, 1, true);
      onCountsChanged?.();
      const protectedNote = data.protectedCount > 0 ? `（実行中保護: ${data.protectedCount}件）` : "";
      alert(`${data.deletedCount ?? 0}件を削除しました${protectedNote}。`);
    } catch {
      alert("通信エラーが発生しました。");
    } finally {
      setIsBulkActing(false);
    }
  };

  const handleBulkCopyConfirm = async () => {
    if (!copyTargetAccountId || selectedIds.length === 0 || isBulkActing) return;
    setIsBulkActing(true);
    try {
      const res = await fetch(`/api/accounts/${encodeURIComponent(accountId)}/stock/bulk`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "copy", ids: selectedIds, targetAccountId: copyTargetAccountId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.error || "コピーに失敗しました。");
        return;
      }
      clearAccountCache(copyTargetAccountId);
      setShowCopyModal(false);
      setSelectedIds([]);
      onCountsChanged?.();
      alert(`${data.copiedCount ?? 0}件をコピーしました（未投稿ストックとして登録）。`);
    } catch {
      alert("通信エラーが発生しました。");
    } finally {
      setIsBulkActing(false);
    }
  };

  const handleDelete = async (item: StockItem) => {
    if (deletingId) return;
    if (!confirm("この投稿ストックを削除しますか？")) return;
    setDeletingId(item.id);
    try {
      const res = await fetch(
        `/api/accounts/${encodeURIComponent(accountId)}/stock?stockId=${encodeURIComponent(item.id)}`,
        { method: "DELETE" }
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        alert(err.error || "削除に失敗しました。");
        return;
      }
      clearAccountCache(accountId);
      setSelectedIds((prev) => prev.filter((id) => id !== item.id));
      const nextPage = stocks.length === 1 && page > 1 ? page - 1 : page;
      setPage(nextPage);
      await fetchPage(accountId, filter, stockTypeFilter, searchQuery, pageSize, nextPage, true);
      onCountsChanged?.();
    } catch {
      alert("通信エラーが発生しました。");
    } finally {
      setDeletingId(null);
    }
  };

  const openEdit = (item: StockItem) => {
    setEditing(item);
    setEditContent(item.content || "");
    setEditReplyContent(item.replyContent || "");
    setEditStockType(item.stockType === "TEXT_B" || item.stockType === "MEDIA" ? item.stockType : "TEXT_A");
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing || isSavingEdit) return;
    const trimmed = editContent.trim();
    if (!trimmed) {
      alert("本文を入力してください。");
      return;
    }
    setIsSavingEdit(true);
    try {
      const res = await fetch(`/api/accounts/${encodeURIComponent(accountId)}/stock`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: editing.id,
          content: trimmed,
          replyContent: editReplyContent.trim() === "" ? null : editReplyContent,
          stockType: editStockType,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        alert(err.error || "更新に失敗しました。");
        return;
      }
      clearAccountCache(accountId);
      setEditing(null);
      await fetchPage(accountId, filter, stockTypeFilter, searchQuery, pageSize, page, true);
      onCountsChanged?.();
    } catch {
      alert("通信エラーが発生しました。");
    } finally {
      setIsSavingEdit(false);
    }
  };

  const displayCount = pendingCount + postedCount > 0 ? pendingCount + postedCount : totalStockCount;
  const copyTargets = accounts.filter((a) => a.id !== accountId);

  return (
    <section className="at-accordion-card">
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-expanded={isOpen}
        className="at-accordion-card-trigger"
      >
        <span style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "1rem", fontWeight: 700, color: "#f8fafc", minWidth: 0 }}>
          <MessageSquare size={20} color="#60a5fa" style={{ flexShrink: 0 }} />
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            ストック中のネタ一覧 ({displayCount}件)
          </span>
        </span>
        <ChevronDown
          size={20}
          color="#94a3b8"
          style={{
            transform: isOpen ? "rotate(180deg)" : "rotate(0deg)",
            transition: "transform 0.2s ease",
            flexShrink: 0,
          }}
        />
      </button>

      {isOpen && (
        <div className="at-accordion-card-body" style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          {/* Upper Row: 全選択 / 一括削除 (Direct Auto-Threads 2-col 44px parity) */}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
            <label
              style={{
                height: "44px",
                padding: "0 10px",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: "8px",
                background: "rgba(0, 0, 0, 0.35)",
                border: "1px solid rgba(255, 255, 255, 0.1)",
                borderRadius: "12px",
                fontSize: "0.8rem",
                fontWeight: 600,
                color: "#e2e8f0",
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              <input
                type="checkbox"
                checked={allVisibleSelected}
                onChange={toggleSelectAllVisible}
                style={{ width: "16px", height: "16px", accentColor: "#3b82f6", cursor: "pointer" }}
              />
              <span>全選択（表示{stocks.length}件）</span>
            </label>

            <button
              type="button"
              onClick={handleBulkDelete}
              disabled={isBulkActing || selectedIds.length === 0}
              style={{
                height: "44px",
                padding: "0 10px",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: "6px",
                background: "rgba(239, 68, 68, 0.1)",
                border: "1px solid rgba(239, 68, 68, 0.3)",
                color: "#f87171",
                borderRadius: "12px",
                fontSize: "0.8rem",
                fontWeight: 600,
                cursor: selectedIds.length === 0 ? "not-allowed" : "pointer",
                opacity: selectedIds.length === 0 ? 0.5 : 1,
                whiteSpace: "nowrap",
              }}
            >
              {isBulkActing ? <Loader2 size={15} style={{ animation: "spin 1s linear infinite" }} /> : <Trash2 size={15} />}
              <span>一括削除</span>
            </button>
          </div>

          {/* Lower Row: キーワード検索 / 分類フィルター (Direct Auto-Threads 2-col 44px parity) */}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
            <div style={{ position: "relative", minWidth: 0 }}>
              <Search
                size={15}
                style={{ position: "absolute", left: "11px", top: "50%", transform: "translateY(-50%)", color: "#64748b", pointerEvents: "none" }}
              />
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="キーワード検索..."
                style={{
                  width: "100%",
                  height: "44px",
                  padding: "0 10px 0 32px",
                  borderRadius: "12px",
                  background: "rgba(0, 0, 0, 0.35)",
                  border: "1px solid rgba(255, 255, 255, 0.1)",
                  color: "#f8fafc",
                  fontSize: "0.8rem",
                  outline: "none",
                }}
              />
            </div>

            <select
              value={stockTypeFilter}
              onChange={(e) => {
                setStockTypeFilter(e.target.value as "ALL" | StockType);
                setSelectedIds([]);
                setPage(1);
              }}
              aria-label="投稿分類"
              style={{
                width: "100%",
                height: "44px",
                padding: "0 10px",
                borderRadius: "12px",
                background: "rgba(0, 0, 0, 0.35)",
                border: "1px solid rgba(255, 255, 255, 0.1)",
                color: "#e2e8f0",
                fontSize: "0.8rem",
                fontWeight: 600,
              }}
            >
              <option value="ALL" style={{ background: "#0f172a" }}>すべての分類</option>
              <option value="TEXT_A" style={{ background: "#0f172a" }}>テキストA</option>
              <option value="TEXT_B" style={{ background: "#0f172a" }}>テキストB</option>
              <option value="MEDIA" style={{ background: "#0f172a" }}>メディア</option>
            </select>
          </div>

          {/* Status Tabs + PageSize Compact Row */}
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" }}>
            <div style={{ display: "flex", gap: "4px", flex: 1, minWidth: 0 }}>
              {([
                { key: "pending", label: `未投稿(${pendingCount})` },
                { key: "posted", label: `投稿済(${postedCount})` },
                { key: "all", label: `全件` },
              ] as const).map((tab) => {
                const active = filter === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => {
                      setFilter(tab.key);
                      setSelectedIds([]);
                      setPage(1);
                    }}
                    style={{
                      flex: 1,
                      padding: "6px 4px",
                      borderRadius: "8px",
                      fontSize: "0.72rem",
                      fontWeight: 700,
                      cursor: "pointer",
                      whiteSpace: "nowrap",
                      border: active ? "1px solid rgba(59, 130, 246, 0.55)" : "1px solid rgba(255, 255, 255, 0.1)",
                      background: active ? "rgba(59, 130, 246, 0.2)" : "rgba(15, 23, 42, 0.55)",
                      color: active ? "#93c5fd" : "#94a3b8",
                    }}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
            <select
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
              }}
              aria-label="表示件数"
              style={{
                height: "30px",
                padding: "0 6px",
                borderRadius: "8px",
                background: "rgba(0, 0, 0, 0.35)",
                border: "1px solid rgba(255, 255, 255, 0.1)",
                color: "#e2e8f0",
                fontSize: "0.72rem",
                fontWeight: 600,
                flexShrink: 0,
              }}
            >
              <option value={5} style={{ background: "#0f172a" }}>5件</option>
              <option value={10} style={{ background: "#0f172a" }}>10件</option>
              <option value={20} style={{ background: "#0f172a" }}>20件</option>
            </select>
          </div>

          {/* Selection Action Bar (Auto-Threads exact bar, shown only when >=1 selected) */}
          {selectedIds.length > 0 && (
            <div
              style={{
                background: "rgba(0, 0, 0, 0.35)",
                padding: "8px 10px",
                borderRadius: "12px",
                border: "1px solid rgba(59, 130, 246, 0.3)",
                display: "flex",
                flexDirection: "column",
                gap: "8px",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
                <span
                  style={{
                    fontSize: "0.74rem",
                    fontWeight: 700,
                    color: "#93c5fd",
                    background: "rgba(59, 130, 246, 0.2)",
                    border: "1px solid rgba(59, 130, 246, 0.35)",
                    padding: "2px 8px",
                    borderRadius: "8px",
                  }}
                >
                  {selectedIds.length}件選択中
                </span>
                <div style={{ display: "flex", gap: "6px" }}>
                  <button
                    type="button"
                    disabled={isBulkActing || copyTargets.length === 0}
                    onClick={() => {
                      setCopyTargetAccountId(copyTargets[0]?.id || "");
                      setShowCopyModal(true);
                    }}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "4px",
                      padding: "5px 10px",
                      borderRadius: "8px",
                      background: "linear-gradient(135deg, #2563eb, #1d4ed8)",
                      border: "none",
                      color: "#fff",
                      fontSize: "0.74rem",
                      fontWeight: 700,
                      cursor: copyTargets.length === 0 ? "not-allowed" : "pointer",
                      opacity: copyTargets.length === 0 ? 0.5 : 1,
                    }}
                  >
                    <Copy size={13} /> コピー
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedIds([])}
                    style={{
                      padding: "5px 8px",
                      borderRadius: "8px",
                      background: "rgba(255,255,255,0.06)",
                      border: "1px solid rgba(255,255,255,0.12)",
                      color: "#94a3b8",
                      fontSize: "0.72rem",
                      cursor: "pointer",
                    }}
                  >
                    選択解除
                  </button>
                </div>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "6px" }}>
                <button
                  type="button"
                  disabled={isBulkActing}
                  onClick={() => handleBulkCategoryChange("TEXT_A")}
                  style={{ height: "34px", borderRadius: "8px", background: "rgba(59,130,246,0.2)", border: "1px solid rgba(59,130,246,0.35)", color: "#93c5fd", fontSize: "0.72rem", fontWeight: 700, cursor: "pointer" }}
                >
                  テキストA
                </button>
                <button
                  type="button"
                  disabled={isBulkActing}
                  onClick={() => handleBulkCategoryChange("TEXT_B")}
                  style={{ height: "34px", borderRadius: "8px", background: "rgba(16,185,129,0.2)", border: "1px solid rgba(16,185,129,0.35)", color: "#6ee7b7", fontSize: "0.72rem", fontWeight: 700, cursor: "pointer" }}
                >
                  テキストB
                </button>
                <button
                  type="button"
                  disabled={isBulkActing}
                  onClick={() => handleBulkCategoryChange("MEDIA")}
                  style={{ height: "34px", borderRadius: "8px", background: "rgba(245,158,11,0.2)", border: "1px solid rgba(245,158,11,0.35)", color: "#fcd34d", fontSize: "0.72rem", fontWeight: 700, cursor: "pointer" }}
                >
                  メディア
                </button>
              </div>
            </div>
          )}

          {/* Stock Card List */}
          {loading ? (
            <div style={{ padding: "24px", textAlign: "center", color: "#94a3b8", fontSize: "0.82rem", display: "flex", alignItems: "center", justifyContent: "center", gap: "8px" }}>
              <Loader2 size={16} style={{ animation: "spin 1s linear infinite" }} />
              読み込み中…
            </div>
          ) : errorMsg ? (
            <div style={{ padding: "14px", borderRadius: "10px", background: "rgba(239, 68, 68, 0.12)", border: "1px solid rgba(239, 68, 68, 0.3)", color: "#fca5a5", fontSize: "0.8rem" }}>
              {errorMsg}
            </div>
          ) : stocks.length === 0 ? (
            <div style={{ padding: "20px", textAlign: "center", color: "#94a3b8", fontSize: "0.8rem" }}>
              該当する投稿ストックはありません。
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
              {stocks.map((item) => {
                const parentMedia = parseMediaList(item.mediaUrls);
                const replyMedia = parseMediaList(item.replyMediaUrls);
                const meta = getStockTypeMeta(item.stockType);
                const isChecked = selectedIds.includes(item.id);
                return (
                  <article
                    key={item.id}
                    style={{
                      padding: "10px 12px",
                      borderRadius: "12px",
                      background: isChecked ? "rgba(59, 130, 246, 0.1)" : "rgba(15, 23, 42, 0.65)",
                      border: isChecked ? "1px solid rgba(59, 130, 246, 0.45)" : "1px solid rgba(255, 255, 255, 0.08)",
                      display: "flex",
                      flexDirection: "column",
                      gap: "8px",
                    }}
                  >
                    {/* Card Header: Checkbox + Badges + Date + Edit/Delete */}
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap", minWidth: 0 }}>
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleSelectOne(item.id)}
                          aria-label="選択"
                          style={{ width: "16px", height: "16px", accentColor: "#3b82f6", cursor: "pointer", flexShrink: 0 }}
                        />
                        <span
                          style={{
                            fontSize: "0.68rem",
                            fontWeight: 700,
                            padding: "2px 7px",
                            borderRadius: "9999px",
                            background: meta.bg,
                            border: `1px solid ${meta.border}`,
                            color: meta.color,
                          }}
                        >
                          {meta.label}
                        </span>
                        <span
                          style={{
                            fontSize: "0.66rem",
                            fontWeight: 600,
                            padding: "2px 6px",
                            borderRadius: "9999px",
                            background: item.isPosted ? "rgba(16, 185, 129, 0.14)" : "rgba(255, 255, 255, 0.06)",
                            color: item.isPosted ? "#6ee7b7" : "#94a3b8",
                          }}
                        >
                          {item.isPosted ? "投稿済" : "未投稿"}
                        </span>
                        <span style={{ fontSize: "0.68rem", color: "#64748b" }}>
                          {formatShortDate(item.createdAt)}
                        </span>
                      </div>

                      <div style={{ display: "flex", alignItems: "center", gap: "4px", flexShrink: 0 }}>
                        <button
                          type="button"
                          onClick={() => openEdit(item)}
                          title="編集"
                          aria-label="編集"
                          style={{
                            width: "30px",
                            height: "30px",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            borderRadius: "8px",
                            background: "rgba(59, 130, 246, 0.12)",
                            border: "1px solid rgba(59, 130, 246, 0.25)",
                            color: "#93c5fd",
                            cursor: "pointer",
                          }}
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(item)}
                          disabled={deletingId === item.id}
                          title="削除"
                          aria-label="削除"
                          style={{
                            width: "30px",
                            height: "30px",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            borderRadius: "8px",
                            background: "rgba(239, 68, 68, 0.1)",
                            border: "1px solid rgba(239, 68, 68, 0.25)",
                            color: "#fca5a5",
                            cursor: deletingId === item.id ? "wait" : "pointer",
                          }}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>

                    {/* Parent Content */}
                    <p
                      style={{
                        margin: 0,
                        fontSize: "0.82rem",
                        color: "#f8fafc",
                        lineHeight: 1.45,
                        whiteSpace: "pre-wrap",
                        wordBreak: "break-word",
                      }}
                    >
                      {item.content}
                    </p>

                    {/* Parent Media Preview (Video shows thumbnail + centered Play icon overlay, zero full download!) */}
                    {parentMedia.length > 0 && (
                      <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                        {parentMedia.map((url, idx) =>
                          isVideoUrl(url) ? (
                            <a
                              key={idx}
                              href={url}
                              target="_blank"
                              rel="noreferrer"
                              title="動画を再生"
                              style={{
                                position: "relative",
                                display: "block",
                                width: "88px",
                                height: "88px",
                                borderRadius: "10px",
                                overflow: "hidden",
                                background: "#0b1120",
                                border: "1px solid rgba(255,255,255,0.14)",
                              }}
                            >
                              <video
                                src={`${url}#t=0.1`}
                                preload="metadata"
                                muted
                                playsInline
                                style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                              />
                              <span
                                style={{
                                  position: "absolute",
                                  inset: 0,
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "center",
                                  background: "rgba(15, 23, 42, 0.35)",
                                }}
                              >
                                <span
                                  style={{
                                    width: "30px",
                                    height: "30px",
                                    borderRadius: "9999px",
                                    background: "rgba(15, 23, 42, 0.85)",
                                    border: "1px solid rgba(255,255,255,0.35)",
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "center",
                                    color: "#f8fafc",
                                  }}
                                >
                                  <Play size={14} fill="#f8fafc" />
                                </span>
                              </span>
                            </a>
                          ) : (
                            <a
                              key={idx}
                              href={url}
                              target="_blank"
                              rel="noreferrer"
                              style={{
                                display: "block",
                                width: "80px",
                                height: "80px",
                                borderRadius: "10px",
                                overflow: "hidden",
                                border: "1px solid rgba(255,255,255,0.14)",
                              }}
                            >
                              <img
                                src={url}
                                alt=""
                                loading="lazy"
                                style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                              />
                            </a>
                          )
                        )}
                      </div>
                    )}

                    {/* Reply Content (Parent + Reply Pair preserved!) */}
                    {(item.replyContent || replyMedia.length > 0) && (
                      <div
                        style={{
                          padding: "7px 10px",
                          borderRadius: "8px",
                          background: "rgba(0, 0, 0, 0.25)",
                          borderLeft: "2px solid rgba(59, 130, 246, 0.55)",
                          fontSize: "0.75rem",
                          color: "#cbd5e1",
                          whiteSpace: "pre-wrap",
                          wordBreak: "break-word",
                        }}
                      >
                        <div style={{ fontSize: "0.66rem", fontWeight: 700, color: "#60a5fa", marginBottom: "2px" }}>
                          リプ投稿{replyMedia.length > 0 ? `（メディア${replyMedia.length}）` : ""}
                        </div>
                        {item.replyContent || ""}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}

          {/* Pagination */}
          {totalPages > 1 && (
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", paddingTop: "4px" }}>
              <button
                type="button"
                disabled={page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "3px",
                  padding: "6px 10px",
                  borderRadius: "8px",
                  background: "rgba(255,255,255,0.06)",
                  border: "1px solid rgba(255,255,255,0.12)",
                  color: page <= 1 ? "#64748b" : "#f8fafc",
                  fontSize: "0.76rem",
                  cursor: page <= 1 ? "not-allowed" : "pointer",
                }}
              >
                <ChevronLeft size={14} /> 前へ
              </button>
              <span style={{ fontSize: "0.75rem", color: "#94a3b8" }}>
                {page} / {totalPages} （{filteredCount}件）
              </span>
              <button
                type="button"
                disabled={page >= totalPages || loading}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "3px",
                  padding: "6px 10px",
                  borderRadius: "8px",
                  background: "rgba(255,255,255,0.06)",
                  border: "1px solid rgba(255,255,255,0.12)",
                  color: page >= totalPages ? "#64748b" : "#f8fafc",
                  fontSize: "0.76rem",
                  cursor: page >= totalPages ? "not-allowed" : "pointer",
                }}
              >
                次へ <ChevronRight size={14} />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Bulk Copy Modal */}
      {showCopyModal && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 100,
            background: "rgba(2, 6, 23, 0.78)",
            backdropFilter: "blur(6px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "16px",
          }}
        >
          <div
            style={{
              width: "100%",
              maxWidth: "420px",
              background: "#0f172a",
              border: "1px solid rgba(59, 130, 246, 0.35)",
              borderRadius: "16px",
              padding: "16px",
              display: "flex",
              flexDirection: "column",
              gap: "12px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <h3 style={{ margin: 0, fontSize: "1rem", fontWeight: 700, color: "#f8fafc" }}>
                他アカウントへコピー（{selectedIds.length}件）
              </h3>
              <button type="button" onClick={() => setShowCopyModal(false)} style={{ background: "none", border: "none", color: "#94a3b8", cursor: "pointer" }}>
                <X size={18} />
              </button>
            </div>
            <p style={{ margin: 0, fontSize: "0.76rem", color: "#94a3b8", lineHeight: 1.45 }}>
              本文・親＋リプ・メディアURL・分類を維持したまま未投稿ストックとして登録します（投稿履歴・予約Job・R2ファイル複製なし）。
            </p>
            <select
              value={copyTargetAccountId}
              onChange={(e) => setCopyTargetAccountId(e.target.value)}
              style={{
                width: "100%",
                height: "42px",
                padding: "0 10px",
                borderRadius: "10px",
                background: "rgba(0,0,0,0.4)",
                border: "1px solid rgba(255,255,255,0.14)",
                color: "#f8fafc",
                fontSize: "0.84rem",
              }}
            >
              {copyTargets.map((a) => (
                <option key={a.id} value={a.id} style={{ background: "#0f172a" }}>
                  {formatAccountLabel(a)}
                </option>
              ))}
            </select>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
              <button type="button" onClick={() => setShowCopyModal(false)} className="btn" style={{ background: "rgba(255,255,255,0.08)", borderRadius: "10px", fontSize: "0.82rem" }}>
                キャンセル
              </button>
              <button type="button" disabled={isBulkActing || !copyTargetAccountId} onClick={handleBulkCopyConfirm} className="btn btn-primary" style={{ borderRadius: "10px", fontSize: "0.82rem" }}>
                <Copy size={14} /> {isBulkActing ? "コピー中…" : "コピー実行"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Inline Edit Modal */}
      {editing && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 100,
            background: "rgba(2, 6, 23, 0.78)",
            backdropFilter: "blur(6px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "16px",
          }}
        >
          <form
            onSubmit={handleSaveEdit}
            style={{
              width: "100%",
              maxWidth: "480px",
              background: "#0f172a",
              border: "1px solid rgba(59, 130, 246, 0.35)",
              borderRadius: "16px",
              padding: "16px",
              display: "flex",
              flexDirection: "column",
              gap: "12px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <h3 style={{ margin: 0, fontSize: "1rem", fontWeight: 700, color: "#f8fafc" }}>
                ストックを編集
              </h3>
              <button type="button" onClick={() => setEditing(null)} style={{ background: "none", border: "none", color: "#94a3b8", cursor: "pointer", padding: "4px" }}>
                <X size={18} />
              </button>
            </div>
            <div>
              <label style={{ display: "block", fontSize: "0.76rem", color: "#94a3b8", marginBottom: "4px" }}>分類</label>
              <select
                value={editStockType}
                onChange={(e) => setEditStockType(e.target.value as StockType)}
                style={{ width: "100%", height: "38px", padding: "0 10px", borderRadius: "10px", background: "rgba(0,0,0,0.4)", border: "1px solid rgba(255,255,255,0.14)", color: "#f8fafc", fontSize: "0.84rem" }}
              >
                <option value="TEXT_A" style={{ background: "#0f172a" }}>テキストA</option>
                <option value="TEXT_B" style={{ background: "#0f172a" }}>テキストB</option>
                <option value="MEDIA" style={{ background: "#0f172a" }}>メディア</option>
              </select>
            </div>
            <div>
              <label style={{ display: "block", fontSize: "0.76rem", color: "#94a3b8", marginBottom: "4px" }}>親投稿本文</label>
              <textarea
                value={editContent}
                onChange={(e) => setEditContent(e.target.value)}
                rows={5}
                required
                style={{ width: "100%", padding: "10px", borderRadius: "10px", background: "rgba(0,0,0,0.4)", border: "1px solid rgba(255,255,255,0.14)", color: "#f8fafc", fontSize: "0.85rem", resize: "vertical" }}
              />
            </div>
            <div>
              <label style={{ display: "block", fontSize: "0.76rem", color: "#94a3b8", marginBottom: "4px" }}>リプ投稿本文（任意）</label>
              <textarea
                value={editReplyContent}
                onChange={(e) => setEditReplyContent(e.target.value)}
                rows={3}
                style={{ width: "100%", padding: "10px", borderRadius: "10px", background: "rgba(0,0,0,0.4)", border: "1px solid rgba(255,255,255,0.14)", color: "#f8fafc", fontSize: "0.82rem", resize: "vertical" }}
              />
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
              <button type="button" onClick={() => setEditing(null)} className="btn" style={{ background: "rgba(255,255,255,0.08)", borderRadius: "10px", fontSize: "0.82rem" }}>
                キャンセル
              </button>
              <button type="submit" disabled={isSavingEdit} className="btn btn-primary" style={{ borderRadius: "10px", fontSize: "0.82rem" }}>
                <Save size={14} /> {isSavingEdit ? "保存中…" : "保存"}
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}
