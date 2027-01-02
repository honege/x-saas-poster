"use client";

import React, { useState } from "react";
import { ChevronDown, KeyRound } from "lucide-react";

type Props = {
  initialHasGlobalTwitterApisKey: boolean;
  initialHasGlobalTwitterApiIoKey: boolean;
};

export default function SystemSettingsClientPage({
  initialHasGlobalTwitterApisKey,
  initialHasGlobalTwitterApiIoKey,
}: Props) {
  const [isKeysOpen, setIsKeysOpen] = useState(false);

  const [hasGlobalTwitterApisKey, setHasGlobalTwitterApisKey] = useState(
    initialHasGlobalTwitterApisKey
  );
  const [hasGlobalTwitterApiIoKey, setHasGlobalTwitterApiIoKey] = useState(
    initialHasGlobalTwitterApiIoKey
  );

  const [twitterApisInput, setTwitterApisInput] = useState("");
  const [twitterApiIoInput, setTwitterApiIoInput] = useState("");

  const [isSaving, setIsSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<{ text: string; type: "success" | "error" } | null>(null);

  const [verifyingProvider, setVerifyingProvider] = useState<
    "TWITTER_APIS" | "TWITTERAPI_IO" | null
  >(null);
  const [twitterApisVerifyMsg, setTwitterApisVerifyMsg] = useState<string | null>(null);
  const [twitterApiIoVerifyMsg, setTwitterApiIoVerifyMsg] = useState<string | null>(null);

  const hasAnyInput =
    twitterApisInput.trim().length > 0 || twitterApiIoInput.trim().length > 0;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hasAnyInput || isSaving) return;

    const payload: Record<string, string> = {};
    if (twitterApisInput.trim().length > 0) {
      payload.twitterApisApiKey = twitterApisInput.trim();
    }
    if (twitterApiIoInput.trim().length > 0) {
      payload.twitterApiIoApiKey = twitterApiIoInput.trim();
    }

    setIsSaving(true);
    setSaveMsg(null);
    try {
      const res = await fetch("/api/global-settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        if (typeof data.hasGlobalTwitterApisKey === "boolean") {
          setHasGlobalTwitterApisKey(data.hasGlobalTwitterApisKey);
        }
        if (typeof data.hasGlobalTwitterApiIoKey === "boolean") {
          setHasGlobalTwitterApiIoKey(data.hasGlobalTwitterApiIoKey);
        }
        setTwitterApisInput("");
        setTwitterApiIoInput("");
        setSaveMsg({ text: "共通APIキーを保存しました", type: "success" });
      } else {
        setSaveMsg({
          text: data?.error || "保存に失敗しました",
          type: "error",
        });
      }
    } catch {
      setSaveMsg({ text: "通信エラーが発生しました", type: "error" });
    } finally {
      setIsSaving(false);
    }
  };

  const handleVerify = async (provider: "TWITTER_APIS" | "TWITTERAPI_IO") => {
    const isApis = provider === "TWITTER_APIS";
    const inputVal = isApis ? twitterApisInput.trim() : twitterApiIoInput.trim();
    const hasSaved = isApis ? hasGlobalTwitterApisKey : hasGlobalTwitterApiIoKey;
    const setMsg = isApis ? setTwitterApisVerifyMsg : setTwitterApiIoVerifyMsg;

    if (!inputVal && !hasSaved) {
      setMsg("APIキーが未設定です。");
      return;
    }

    setVerifyingProvider(provider);
    setMsg(null);
    try {
      const res = await fetch("/api/global-settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider,
          apiKey: inputVal || undefined,
        }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && (data?.connected || data?.valid || data?.success)) {
        setMsg(
          inputVal
            ? "接続確認成功。記録するには「保存」を押してください。"
            : "接続確認成功（保存済み共通キー）。"
        );
      } else {
        setMsg(data?.error || data?.message || "接続確認に失敗しました。");
      }
    } catch {
      setMsg("通信エラーが発生しました。");
    } finally {
      setVerifyingProvider(null);
    }
  };

  const inputStyle: React.CSSProperties = {
    width: "100%",
    padding: "9px 10px",
    borderRadius: "8px",
    background: "rgba(15, 23, 42, 0.72)",
    border: "1px solid rgba(255, 255, 255, 0.14)",
    color: "#f8fafc",
    fontSize: "0.84rem",
    boxSizing: "border-box",
    outline: "none",
  };

  const badgeStyle = (isSet: boolean): React.CSSProperties => ({
    fontSize: "0.7rem",
    fontWeight: 700,
    padding: "1px 8px",
    borderRadius: "9999px",
    whiteSpace: "nowrap",
    flexShrink: 0,
    background: isSet ? "rgba(16, 185, 129, 0.16)" : "rgba(148, 163, 184, 0.16)",
    color: isSet ? "#34d399" : "#94a3b8",
    border: `1px solid ${isSet ? "rgba(16, 185, 129, 0.35)" : "rgba(148, 163, 184, 0.3)"}`,
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      <section
        style={{
          border: isKeysOpen
            ? "1px solid rgba(59, 130, 246, 0.35)"
            : "1px solid rgba(255, 255, 255, 0.09)",
          borderRadius: "12px",
          background: "rgba(15, 23, 42, 0.72)",
          overflow: "hidden",
        }}
      >
        <button
          type="button"
          onClick={() => setIsKeysOpen((v) => !v)}
          aria-expanded={isKeysOpen}
          style={{
            width: "100%",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "10px",
            padding: "13px 14px",
            background: "transparent",
            border: "none",
            color: "#f8fafc",
            fontSize: "0.94rem",
            fontWeight: 700,
            textAlign: "left",
            cursor: "pointer",
          }}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
            <KeyRound size={18} color="#60a5fa" style={{ flexShrink: 0 }} />
            <span>共通外部APIキー管理</span>
          </span>
          <ChevronDown
            size={18}
            color="#60a5fa"
            style={{
              flexShrink: 0,
              transform: isKeysOpen ? "rotate(180deg)" : "rotate(0deg)",
              transition: "transform 0.2s ease",
            }}
          />
        </button>

        {isKeysOpen && (
          <form
            onSubmit={handleSave}
            style={{
              padding: "12px 14px 14px",
              borderTop: "1px solid rgba(255, 255, 255, 0.07)",
              display: "flex",
              flexDirection: "column",
              gap: "12px",
            }}
          >
            <p style={{ margin: 0, fontSize: "0.78rem", color: "#94a3b8", lineHeight: 1.5 }}>
              ログインユーザー単位で外部APIキーを暗号化保存します。個別キー未設定のアカウントから共通利用できます（空欄のまま保存しても既存キーは保持されます）。※外部APIでの実投稿は現在未有効化です。
            </p>

            {/* TwitterAPIs */}
            <div
              style={{
                background: "rgba(0, 0, 0, 0.2)",
                border: "1px solid rgba(255, 255, 255, 0.08)",
                borderRadius: "10px",
                padding: "10px 12px",
                display: "flex",
                flexDirection: "column",
                gap: "8px",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
                <label style={{ fontSize: "0.84rem", fontWeight: 700, color: "#e2e8f0" }}>
                  TwitterAPIs APIキー
                </label>
                <span style={badgeStyle(hasGlobalTwitterApisKey)}>
                  {hasGlobalTwitterApisKey ? "登録済み" : "未設定"}
                </span>
              </div>
              <input
                type="password"
                autoComplete="new-password"
                value={twitterApisInput}
                onChange={(e) => setTwitterApisInput(e.target.value)}
                placeholder={
                  hasGlobalTwitterApisKey
                    ? "変更する場合のみ入力（空欄で既存値保持）"
                    : "新しいAPIキーを入力"
                }
                style={inputStyle}
              />
              <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                <button
                  type="button"
                  onClick={() => handleVerify("TWITTER_APIS")}
                  disabled={verifyingProvider !== null}
                  style={{
                    height: "34px",
                    padding: "0 12px",
                    borderRadius: "8px",
                    background: "rgba(59, 130, 246, 0.16)",
                    border: "1px solid rgba(59, 130, 246, 0.35)",
                    color: "#93c5fd",
                    fontSize: "0.78rem",
                    fontWeight: 700,
                    cursor: verifyingProvider !== null ? "wait" : "pointer",
                  }}
                >
                  {verifyingProvider === "TWITTER_APIS" ? "確認中..." : "接続確認"}
                </button>
                {twitterApisVerifyMsg && (
                  <span style={{ fontSize: "0.74rem", color: "#cbd5e1" }}>
                    {twitterApisVerifyMsg}
                  </span>
                )}
              </div>
            </div>

            {/* TwitterAPI.io */}
            <div
              style={{
                background: "rgba(0, 0, 0, 0.2)",
                border: "1px solid rgba(255, 255, 255, 0.08)",
                borderRadius: "10px",
                padding: "10px 12px",
                display: "flex",
                flexDirection: "column",
                gap: "8px",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
                <label style={{ fontSize: "0.84rem", fontWeight: 700, color: "#e2e8f0" }}>
                  TwitterAPI.io APIキー
                </label>
                <span style={badgeStyle(hasGlobalTwitterApiIoKey)}>
                  {hasGlobalTwitterApiIoKey ? "登録済み" : "未設定"}
                </span>
              </div>
              <input
                type="password"
                autoComplete="new-password"
                value={twitterApiIoInput}
                onChange={(e) => setTwitterApiIoInput(e.target.value)}
                placeholder={
                  hasGlobalTwitterApiIoKey
                    ? "変更する場合のみ入力（空欄で既存値保持）"
                    : "新しいAPIキーを入力"
                }
                style={inputStyle}
              />
              <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                <button
                  type="button"
                  onClick={() => handleVerify("TWITTERAPI_IO")}
                  disabled={verifyingProvider !== null}
                  style={{
                    height: "34px",
                    padding: "0 12px",
                    borderRadius: "8px",
                    background: "rgba(59, 130, 246, 0.16)",
                    border: "1px solid rgba(59, 130, 246, 0.35)",
                    color: "#93c5fd",
                    fontSize: "0.78rem",
                    fontWeight: 700,
                    cursor: verifyingProvider !== null ? "wait" : "pointer",
                  }}
                >
                  {verifyingProvider === "TWITTERAPI_IO" ? "確認中..." : "接続確認"}
                </button>
                {twitterApiIoVerifyMsg && (
                  <span style={{ fontSize: "0.74rem", color: "#cbd5e1" }}>
                    {twitterApiIoVerifyMsg}
                  </span>
                )}
              </div>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
              <button
                type="submit"
                disabled={!hasAnyInput || isSaving}
                style={{
                  height: "38px",
                  padding: "0 18px",
                  borderRadius: "9px",
                  border: "1px solid rgba(96, 165, 250, 0.45)",
                  background: !hasAnyInput || isSaving ? "rgba(59, 130, 246, 0.25)" : "#2563eb",
                  color: !hasAnyInput || isSaving ? "#94a3b8" : "#fff",
                  fontSize: "0.84rem",
                  fontWeight: 700,
                  cursor: !hasAnyInput || isSaving ? "not-allowed" : "pointer",
                }}
              >
                {isSaving ? "保存中..." : "共通APIキーを保存"}
              </button>
              {saveMsg && (
                <span
                  style={{
                    fontSize: "0.78rem",
                    fontWeight: 600,
                    color: saveMsg.type === "success" ? "#34d399" : "#f87171",
                  }}
                >
                  {saveMsg.text}
                </span>
              )}
            </div>
          </form>
        )}
      </section>
    </div>
  );
}
