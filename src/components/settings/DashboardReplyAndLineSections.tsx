"use client";

import React, { useEffect, useState, useRef, useCallback } from "react";
import { ChevronDown, MessageSquare, Bell } from "lucide-react";

type Props = {
  accountId: string;
  onSaved?: () => void;
};

type LoadedSettings = {
  normalPostReplyDelay: number;
  autoReplyEnabled: boolean;
  replyThreshold: number;
  selfReplyMode: "NOTIFY_ONLY" | "AUTO_POST" | "BOTH";
  replyTemplate: string;
  replyMediaUrl: string;
  hasLineNotifyToken: boolean;
};

const DEFAULT_SETTINGS: LoadedSettings = {
  normalPostReplyDelay: 5,
  autoReplyEnabled: false,
  replyThreshold: 1000,
  selfReplyMode: "NOTIFY_ONLY",
  replyTemplate: "",
  replyMediaUrl: "",
  hasLineNotifyToken: false,
};

export function DashboardReplyAndLineSections({ accountId, onSaved }: Props) {
  const [isSelfReplyOpen, setIsSelfReplyOpen] = useState(false);
  const [isLineOpen, setIsLineOpen] = useState(false);

  const [loadedForId, setLoadedForId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const [normalPostReplyDelay, setNormalPostReplyDelay] = useState<string>("5");
  const [autoReplyEnabled, setAutoReplyEnabled] = useState<boolean>(false);
  const [replyThreshold, setReplyThreshold] = useState<string>("1000");
  const [selfReplyMode, setSelfReplyMode] = useState<"NOTIFY_ONLY" | "AUTO_POST" | "BOTH">("NOTIFY_ONLY");
  const [replyTemplate, setReplyTemplate] = useState<string>("");
  const [replyMediaUrl, setReplyMediaUrl] = useState<string>("");
  const [lineNotifyInput, setLineNotifyInput] = useState<string>("");
  const [hasLineNotifyToken, setHasLineNotifyToken] = useState<boolean>(false);

  const [savingSelfReply, setSavingSelfReply] = useState(false);
  const [selfReplyMsg, setSelfReplyMsg] = useState<{ text: string; type: "success" | "error" } | null>(null);
  const [savingLine, setSavingLine] = useState(false);
  const [lineMsg, setLineMsg] = useState<{ text: string; type: "success" | "error" } | null>(null);

  const activeIdRef = useRef(accountId);
  activeIdRef.current = accountId;

  // Reset local state strictly when account changes (prevents cross-account bleed)
  useEffect(() => {
    setLoadedForId(null);
    setLoading(false);
    setNormalPostReplyDelay(String(DEFAULT_SETTINGS.normalPostReplyDelay));
    setAutoReplyEnabled(DEFAULT_SETTINGS.autoReplyEnabled);
    setReplyThreshold(String(DEFAULT_SETTINGS.replyThreshold));
    setSelfReplyMode(DEFAULT_SETTINGS.selfReplyMode);
    setReplyTemplate("");
    setReplyMediaUrl("");
    setLineNotifyInput("");
    setHasLineNotifyToken(false);
    setSelfReplyMsg(null);
    setLineMsg(null);
  }, [accountId]);

  const applyServerData = useCallback((data: any) => {
    if (!data || data.error) return;
    setNormalPostReplyDelay(String(data.normalPostReplyDelay ?? 5));
    setAutoReplyEnabled(Boolean(data.autoReplyEnabled));
    setReplyThreshold(String(data.replyThreshold ?? 1000));
    const mode = data.selfReplyMode;
    setSelfReplyMode(mode === "AUTO_POST" || mode === "BOTH" ? mode : "NOTIFY_ONLY");
    setReplyTemplate(typeof data.replyTemplate === "string" ? data.replyTemplate : "");
    setReplyMediaUrl(typeof data.replyMediaUrl === "string" ? data.replyMediaUrl : "");
    setHasLineNotifyToken(Boolean(data.hasLineNotifyToken));
    setLineNotifyInput("");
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
    if (isSelfReplyOpen && loadedForId !== accountId) {
      void ensureLoaded();
    }
  }, [isSelfReplyOpen, isLineOpen, loadedForId, accountId, ensureLoaded]);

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

  const handleSaveLine = async () => {
    if (!accountId || savingLine) return;
    const targetId = accountId;
    const parsedThreshold = Math.max(1, parseInt(replyThreshold, 10) || 1000);
    const payload: Record<string, any> = {
      autoReplyEnabled,
      replyThreshold: parsedThreshold,
      selfReplyMode,
      replyTemplate: replyTemplate.trim() !== "" ? replyTemplate : null,
      replyMediaUrl: replyMediaUrl.trim() !== "" ? replyMediaUrl.trim() : null,
    };
    // Empty input preserves existing encrypted LINE user ID on server
    if (lineNotifyInput.trim() !== "") {
      payload.lineNotifyToken = lineNotifyInput.trim();
    }

    setSavingLine(true);
    setLineMsg(null);
    try {
      const res = await fetch(`/api/accounts/${encodeURIComponent(targetId)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (activeIdRef.current === targetId) {
          if (data) applyServerData(data);
          setLineNotifyInput("");
          setLineMsg({ text: "保存しました", type: "success" });
          onSaved?.();
        }
      } else {
        if (activeIdRef.current === targetId) {
          setLineMsg({ text: "保存に失敗しました", type: "error" });
        }
      }
    } catch {
      if (activeIdRef.current === targetId) {
        setLineMsg({ text: "通信エラーが発生しました", type: "error" });
      }
    } finally {
      if (activeIdRef.current === targetId) setSavingLine(false);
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
      {/* 3. 自動自己リプ設定（CSV添付自己リプの既存待機時間のみ） */}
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

      {/* 4. LINE通知設定・バズ監視・自動追撃UIはPhase SETTINGS-06で封印・非表示化（DB値・内部コードは保持） */}
    </>
  );
}
