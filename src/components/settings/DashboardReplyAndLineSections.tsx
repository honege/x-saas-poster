"use client";

import React, { useEffect, useState, useRef, useCallback } from "react";
import Link from "next/link";
import { ChevronDown, MessageSquare, Sparkles } from "lucide-react";

type Props = {
  accountId: string;
  onSaved?: () => void;
};

export function DashboardReplyAndLineSections({ accountId, onSaved }: Props) {
  const [isAiRewriteOpen, setIsAiRewriteOpen] = useState(false);
  const [isSelfReplyOpen, setIsSelfReplyOpen] = useState(false);

  const [loadedForId, setLoadedForId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const [autoAiRewriteEnabled, setAutoAiRewriteEnabled] = useState<boolean>(false);
  const [hasGeminiApiKey, setHasGeminiApiKey] = useState<boolean>(false);
  const [savingAiRewrite, setSavingAiRewrite] = useState(false);
  const [aiRewriteMsg, setAiRewriteMsg] = useState<{ text: string; type: "success" | "error" } | null>(null);

  const [normalPostReplyDelay, setNormalPostReplyDelay] = useState<string>("5");
  const [savingSelfReply, setSavingSelfReply] = useState(false);
  const [selfReplyMsg, setSelfReplyMsg] = useState<{ text: string; type: "success" | "error" } | null>(null);

  const activeIdRef = useRef(accountId);
  activeIdRef.current = accountId;

  // Reset local state strictly when account changes (prevents cross-account bleed)
  useEffect(() => {
    setLoadedForId(null);
    setLoading(false);
    setAutoAiRewriteEnabled(false);
    setHasGeminiApiKey(false);
    setAiRewriteMsg(null);
    setNormalPostReplyDelay("5");
    setSelfReplyMsg(null);
  }, [accountId]);

  const applyServerData = useCallback((data: any) => {
    if (!data || data.error) return;
    setAutoAiRewriteEnabled(Boolean(data.autoAiRewriteEnabled));
    setHasGeminiApiKey(Boolean(data.hasGeminiApiKey));
    setNormalPostReplyDelay(String(data.normalPostReplyDelay ?? 5));
  }, []);

  const ensureLoaded = useCallback(async () => {
    if (!accountId || loadedForId === accountId || loading) return;
    const targetId = accountId;
    setLoading(true);
    try {
      const res = await fetch(`/api/accounts/${encodeURIComponent(targetId)}`);
      if (!res.ok) return;
      const data = await res.json().catch(() => null);
      if (activeIdRef.current === targetId && data) {
        applyServerData(data);
        setLoadedForId(targetId);
      }
    } catch {
      // Keep current values on transient error
    } finally {
      if (activeIdRef.current === targetId) setLoading(false);
    }
  }, [accountId, loadedForId, loading, applyServerData]);

  // Lazy-fetch only when a section is actually opened (zero extra API calls on page load)
  useEffect(() => {
    if ((isAiRewriteOpen || isSelfReplyOpen) && loadedForId !== accountId) {
      void ensureLoaded();
    }
  }, [isAiRewriteOpen, isSelfReplyOpen, loadedForId, accountId, ensureLoaded]);

  const handleToggleAiRewrite = async () => {
    if (!accountId || savingAiRewrite) return;
    const targetId = accountId;
    const nextVal = !autoAiRewriteEnabled;
    setSavingAiRewrite(true);
    setAiRewriteMsg(null);
    try {
      const res = await fetch(`/api/accounts/${encodeURIComponent(targetId)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ autoAiRewriteEnabled: nextVal }),
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (activeIdRef.current === targetId) {
          setAutoAiRewriteEnabled(data && "autoAiRewriteEnabled" in data ? Boolean(data.autoAiRewriteEnabled) : nextVal);
          if (data && "hasGeminiApiKey" in data) setHasGeminiApiKey(Boolean(data.hasGeminiApiKey));
          setAiRewriteMsg({ text: "保存しました", type: "success" });
          onSaved?.();
        }
      } else {
        if (activeIdRef.current === targetId) {
          setAiRewriteMsg({ text: "保存に失敗しました", type: "error" });
        }
      }
    } catch {
      if (activeIdRef.current === targetId) {
        setAiRewriteMsg({ text: "通信エラーが発生しました", type: "error" });
      }
    } finally {
      if (activeIdRef.current === targetId) setSavingAiRewrite(false);
    }
  };

  const handleSaveSelfReply = async () => {
    if (!accountId || savingSelfReply) return;
    const targetId = accountId;
    const parsedDelay = Math.max(0, Math.min(1440, parseInt(normalPostReplyDelay, 10) || 0));
    setSavingSelfReply(true);
    setSelfReplyMsg(null);
    try {
      const res = await fetch(`/api/accounts/${encodeURIComponent(targetId)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ normalPostReplyDelay: parsedDelay }),
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (activeIdRef.current === targetId) {
          if (data) setNormalPostReplyDelay(String(data.normalPostReplyDelay ?? parsedDelay));
          setSelfReplyMsg({ text: "保存しました", type: "success" });
          onSaved?.();
        }
      } else {
        if (activeIdRef.current === targetId) {
          setSelfReplyMsg({ text: "保存に失敗しました", type: "error" });
        }
      }
    } catch {
      if (activeIdRef.current === targetId) {
        setSelfReplyMsg({ text: "通信エラーが発生しました", type: "error" });
      }
    } finally {
      if (activeIdRef.current === targetId) setSavingSelfReply(false);
    }
  };

  const sectionHeaderStyle: React.CSSProperties = {
    width: "100%",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "10px",
    padding: "10px 0 0",
    background: "transparent",
    border: "none",
    color: "#f8fafc",
    fontSize: "0.95rem",
    fontWeight: 700,
    cursor: "pointer",
    textAlign: "left",
  };

  const inputStyle: React.CSSProperties = {
    width: "100%",
    padding: "8px 10px",
    borderRadius: "8px",
    background: "rgba(15, 23, 42, 0.72)",
    border: "1px solid rgba(255, 255, 255, 0.14)",
    color: "#f8fafc",
    fontSize: "0.84rem",
    boxSizing: "border-box",
    outline: "none",
  };

  return (
    <>
      {/* 3. AIリライト設定（Phase SETTINGS-07：アカウント単位ON/OFF・初期折りたたみ） */}
      <div style={{ borderTop: "1px solid rgba(255, 255, 255, 0.08)" }}>
        <button
          type="button"
          onClick={() => setIsAiRewriteOpen((v) => !v)}
          aria-expanded={isAiRewriteOpen}
          style={sectionHeaderStyle}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
            <Sparkles size={18} color="#60a5fa" style={{ flexShrink: 0 }} />
            <span>AIリライト設定</span>
          </span>
          <ChevronDown
            size={18}
            color="#94a3b8"
            style={{
              flexShrink: 0,
              transform: isAiRewriteOpen ? "rotate(180deg)" : "rotate(0deg)",
              transition: "transform 0.2s ease",
            }}
          />
        </button>

        {isAiRewriteOpen && (
          <div style={{ paddingTop: "10px", display: "flex", flexDirection: "column", gap: "8px" }}>
            {loading && loadedForId !== accountId ? (
              <div style={{ fontSize: "0.8rem", color: "#94a3b8" }}>読み込み中...</div>
            ) : (
              <>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
                  <span style={{ fontSize: "0.82rem", color: "#e2e8f0", fontWeight: 600 }}>
                    投稿直前のAIリライト
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autoAiRewriteEnabled}
                    disabled={savingAiRewrite}
                    onClick={handleToggleAiRewrite}
                    className={`at-onoff-pill ${autoAiRewriteEnabled ? "is-on" : ""}`}
                  >
                    {autoAiRewriteEnabled ? "ON" : "OFF"}
                  </button>
                </div>
                {!hasGeminiApiKey && (
                  <p style={{ margin: 0, fontSize: "0.75rem", color: "#fbbf24", lineHeight: 1.45 }}>
                    Gemini APIキーが未登録です。{" "}
                    <Link
                      href="/dashboard/system-settings"
                      style={{ color: "#60a5fa", textDecoration: "underline", fontWeight: 600 }}
                    >
                      システム設定で登録する
                    </Link>
                  </p>
                )}
                {aiRewriteMsg && (
                  <span
                    style={{
                      fontSize: "0.76rem",
                      fontWeight: 600,
                      color: aiRewriteMsg.type === "success" ? "#34d399" : "#f87171",
                    }}
                  >
                    {aiRewriteMsg.text}
                  </span>
                )}
                <p style={{ margin: 0, fontSize: "0.72rem", color: "#94a3b8", lineHeight: 1.45 }}>
                  ※失敗・制限超過時は原文のまま投稿されます。URL・ハッシュタグ・PR表記・子リプライは保護されます。
                </p>
              </>
            )}
          </div>
        )}
      </div>

      {/* 4. 自動自己リプ設定（CSV添付自己リプの既存待機時間のみ） */}
      <div style={{ borderTop: "1px solid rgba(255, 255, 255, 0.08)" }}>
        <button
          type="button"
          onClick={() => setIsSelfReplyOpen((v) => !v)}
          aria-expanded={isSelfReplyOpen}
          style={sectionHeaderStyle}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
            <MessageSquare size={18} color="#60a5fa" style={{ flexShrink: 0 }} />
            <span>自動自己リプ設定</span>
          </span>
          <ChevronDown
            size={18}
            color="#94a3b8"
            style={{
              flexShrink: 0,
              transform: isSelfReplyOpen ? "rotate(180deg)" : "rotate(0deg)",
              transition: "transform 0.2s ease",
            }}
          />
        </button>

        {isSelfReplyOpen && (
          <div style={{ paddingTop: "10px", display: "flex", flexDirection: "column", gap: "8px" }}>
            {loading && loadedForId !== accountId ? (
              <div style={{ fontSize: "0.8rem", color: "#94a3b8" }}>読み込み中...</div>
            ) : (
              <>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
                  <label style={{ fontSize: "0.8rem", color: "#cbd5e1" }}>
                    CSV添付自己リプ待機時間
                  </label>
                  <div style={{ display: "inline-flex", alignItems: "center", gap: "6px", flexShrink: 0 }}>
                    <input
                      type="number"
                      min={0}
                      max={1440}
                      value={normalPostReplyDelay}
                      onChange={(e) => setNormalPostReplyDelay(e.target.value)}
                      style={{ ...inputStyle, width: "76px", textAlign: "right" }}
                    />
                    <span style={{ fontSize: "0.78rem", color: "#94a3b8" }}>分</span>
                  </div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                  <button
                    type="button"
                    onClick={handleSaveSelfReply}
                    disabled={savingSelfReply}
                    style={{
                      height: "36px",
                      padding: "0 16px",
                      borderRadius: "8px",
                      border: "1px solid rgba(96, 165, 250, 0.45)",
                      background: "#2563eb",
                      color: "#fff",
                      fontSize: "0.82rem",
                      fontWeight: 700,
                      cursor: savingSelfReply ? "wait" : "pointer",
                    }}
                  >
                    {savingSelfReply ? "保存中..." : "保存"}
                  </button>
                  {selfReplyMsg && (
                    <span
                      style={{
                        fontSize: "0.76rem",
                        fontWeight: 600,
                        color: selfReplyMsg.type === "success" ? "#34d399" : "#f87171",
                      }}
                    >
                      {selfReplyMsg.text}
                    </span>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* LINE通知設定・バズ監視・自動追撃UIはPhase SETTINGS-06で封印・非表示化（DB値・内部コードは保持） */}
    </>
  );
}
