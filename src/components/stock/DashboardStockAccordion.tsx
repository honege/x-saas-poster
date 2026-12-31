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
  Film,
  X,
  Save,
  Loader2,
} from "lucide-react";

type StockItem = {
  id: string;
  xAccountId: string;
  content: string;
  mediaUrls: string | null;
  replyContent: string | null;
  replyMediaUrls: string | null;
  isPosted: boolean;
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
};

type Props = {
  accountId: string;
  totalStockCount: number;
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

export function DashboardStockAccordion({ accountId, totalStockCount, onCountsChanged }: Props) {
  const [isOpen, setIsOpen] = useState(false);
  const [filter, setFilter] = useState<"pending" | "posted" | "all">("pending");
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

  // Edit modal state
  const [editing, setEditing] = useState<StockItem | null>(null);
  const [editContent, setEditContent] = useState("");
  const [editReplyContent, setEditReplyContent] = useState("");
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
      targetQuery: string,
      targetPageSize: number,
      targetPage: number,
      forceRefresh = false
    ) => {
      if (!targetAccountId) return;
      const cacheKey = `${targetAccountId}_${targetFilter}_${targetQuery.trim()}_${targetPageSize}_${targetPage}`;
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

        // Guard against stale cross-account or out-of-order responses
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
    setPage(1);
    setSearchInput("");
    setSearchQuery("");
    setEditing(null);
    setErrorMsg(null);
    setPendingCount(0);
    setPostedCount(0);
    setFilteredCount(0);
    if (isOpen && accountId) {
      fetchPage(accountId, filter, "", pageSize, 1, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId]);

  // Lazy-fetch ONLY when accordion is open
  useEffect(() => {
    if (!isOpen || !accountId) return;
    fetchPage(accountId, filter, searchQuery, pageSize, page, false);
  }, [isOpen, accountId, filter, searchQuery, pageSize, page, fetchPage]);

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
      const nextPage = stocks.length === 1 && page > 1 ? page - 1 : page;
      setPage(nextPage);
      await fetchPage(accountId, filter, searchQuery, pageSize, nextPage, true);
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
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        alert(err.error || "更新に失敗しました。");
        return;
      }
      clearAccountCache(accountId);
      setEditing(null);
      await fetchPage(accountId, filter, searchQuery, pageSize, page, true);
      onCountsChanged?.();
    } catch {
      alert("通信エラーが発生しました。");
    } finally {
      setIsSavingEdit(false);
    }
  };

  const displayCount = pendingCount + postedCount > 0 ? pendingCount + postedCount : totalStockCount;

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
        <div className="at-accordion-card-body" style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
          {/* Filter Tabs: 未投稿 / 投稿済 / すべて */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "6px" }}>
            {([
              { key: "pending", label: `未投稿 (${pendingCount})` },
              { key: "posted", label: `投稿済 (${postedCount})` },
              { key: "all", label: `すべて (${pendingCount + postedCount})` },
            ] as const).map((tab) => {
              const active = filter === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => {
                    setFilter(tab.key);
                    setPage(1);
                  }}
                  style={{
                    padding: "7px 4px",
                    borderRadius: "8px",
                    fontSize: "0.74rem",
                    fontWeight: 700,
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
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

          {/* Search & PageSize Row */}
          <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
            <div style={{ position: "relative", flex: 1, minWidth: 0 }}>
              <Search
                size={14}
                style={{
                  position: "absolute",
                  left: "10px",
                  top: "50%",
                  transform: "translateY(-50%)",
                  color: "#64748b",
                  pointerEvents: "none",
                }}
              />
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="本文・リプを検索…"
                style={{
                  width: "100%",
                  height: "36px",
                  padding: "0 10px 0 30px",
                  borderRadius: "10px",
                  background: "rgba(0, 0, 0, 0.35)",
                  border: "1px solid rgba(255, 255, 255, 0.12)",
                  color: "#f8fafc",
                  fontSize: "0.8rem",
                  outline: "none",
                }}
              />
            </div>
            <select
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
              }}
              aria-label="表示件数"
              style={{
                height: "36px",
                padding: "0 8px",
                borderRadius: "10px",
                background: "rgba(0, 0, 0, 0.35)",
                border: "1px solid rgba(255, 255, 255, 0.12)",
                color: "#e2e8f0",
                fontSize: "0.76rem",
                fontWeight: 600,
                flexShrink: 0,
              }}
            >
              <option value={5} style={{ background: "#0f172a" }}>5件</option>
              <option value={10} style={{ background: "#0f172a" }}>10件</option>
              <option value={20} style={{ background: "#0f172a" }}>20件</option>
            </select>
          </div>

          {/* Content Area */}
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
                const hasMedia = parentMedia.length > 0;
                return (
                  <article
                    key={item.id}
                    style={{
                      padding: "10px 12px",
                      borderRadius: "12px",
                      background: "rgba(15, 23, 42, 0.65)",
                      border: "1px solid rgba(255, 255, 255, 0.08)",
                      display: "flex",
                      flexDirection: "column",
                      gap: "8px",
                    }}
                  >
                    {/* Top Row: Badges + Actions */}
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap", minWidth: 0 }}>
                        <span
                          style={{
                            fontSize: "0.68rem",
                            fontWeight: 700,
                            padding: "2px 7px",
                            borderRadius: "9999px",
                            background: item.isPosted ? "rgba(16, 185, 129, 0.16)" : "rgba(59, 130, 246, 0.16)",
                            border: item.isPosted ? "1px solid rgba(16, 185, 129, 0.35)" : "1px solid rgba(59, 130, 246, 0.35)",
                            color: item.isPosted ? "#6ee7b7" : "#93c5fd",
                          }}
                        >
                          {item.isPosted ? "投稿済" : "未投稿"}
                        </span>
                        <span
                          style={{
                            fontSize: "0.68rem",
                            fontWeight: 600,
                            padding: "2px 7px",
                            borderRadius: "9999px",
                            background: hasMedia ? "rgba(16, 185, 129, 0.12)" : "rgba(255, 255, 255, 0.06)",
                            color: hasMedia ? "#34d399" : "#94a3b8",
                          }}
                        >
                          {hasMedia ? `メディア (${parentMedia.length})` : "テキスト"}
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

                    {/* Parent Media Preview */}
                    {parentMedia.length > 0 && (
                      <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                        {parentMedia.map((url, idx) =>
                          isVideoUrl(url) ? (
                            <div
                              key={idx}
                              style={{
                                position: "relative",
                                width: "88px",
                                height: "88px",
                                borderRadius: "8px",
                                overflow: "hidden",
                                background: "#000",
                                border: "1px solid rgba(255,255,255,0.12)",
                              }}
                            >
                              <video
                                src={url}
                                preload="metadata"
                                muted
                                playsInline
                                style={{ width: "100%", height: "100%", objectFit: "cover" }}
                              />
                              <span
                                style={{
                                  position: "absolute",
                                  bottom: "4px",
                                  left: "4px",
                                  display: "inline-flex",
                                  alignItems: "center",
                                  gap: "2px",
                                  padding: "1px 5px",
                                  borderRadius: "4px",
                                  background: "rgba(15,23,42,0.85)",
                                  color: "#93c5fd",
                                  fontSize: "0.62rem",
                                  fontWeight: 700,
                                }}
                              >
                                <Film size={10} /> 動画
                              </span>
                            </div>
                          ) : (
                            <a
                              key={idx}
                              href={url}
                              target="_blank"
                              rel="noreferrer"
                              style={{
                                display: "block",
                                width: "76px",
                                height: "76px",
                                borderRadius: "8px",
                                overflow: "hidden",
                                border: "1px solid rgba(255,255,255,0.12)",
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
              <button
                type="button"
                onClick={() => setEditing(null)}
                style={{ background: "none", border: "none", color: "#94a3b8", cursor: "pointer", padding: "4px" }}
              >
                <X size={18} />
              </button>
            </div>
            <div>
              <label style={{ display: "block", fontSize: "0.76rem", color: "#94a3b8", marginBottom: "4px" }}>
                親投稿本文
              </label>
              <textarea
                value={editContent}
                onChange={(e) => setEditContent(e.target.value)}
                rows={5}
                required
                style={{
                  width: "100%",
                  padding: "10px",
                  borderRadius: "10px",
                  background: "rgba(0,0,0,0.4)",
                  border: "1px solid rgba(255,255,255,0.14)",
                  color: "#f8fafc",
                  fontSize: "0.85rem",
                  resize: "vertical",
                }}
              />
            </div>
            <div>
              <label style={{ display: "block", fontSize: "0.76rem", color: "#94a3b8", marginBottom: "4px" }}>
                リプ投稿本文（任意）
              </label>
              <textarea
                value={editReplyContent}
                onChange={(e) => setEditReplyContent(e.target.value)}
                rows={3}
                style={{
                  width: "100%",
                  padding: "10px",
                  borderRadius: "10px",
                  background: "rgba(0,0,0,0.4)",
                  border: "1px solid rgba(255,255,255,0.14)",
                  color: "#f8fafc",
                  fontSize: "0.82rem",
                  resize: "vertical",
                }}
              />
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="btn"
                style={{ background: "rgba(255,255,255,0.08)", borderRadius: "10px", fontSize: "0.82rem" }}
              >
                キャンセル
              </button>
              <button
                type="submit"
                disabled={isSavingEdit}
                className="btn btn-primary"
                style={{ borderRadius: "10px", fontSize: "0.82rem" }}
              >
                <Save size={14} />
                {isSavingEdit ? "保存中…" : "保存"}
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}
