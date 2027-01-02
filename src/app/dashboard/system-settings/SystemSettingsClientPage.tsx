"use client";

import React, { useState } from "react";
import { ChevronDown, KeyRound, Sparkles, Sliders } from "lucide-react";

type AiRewriteLevel = "mild" | "standard" | "creative";

type Props = {
  initialHasGlobalTwitterApisKey: boolean;
  initialHasGlobalTwitterApiIoKey: boolean;
  initialHasGeminiApiKey: boolean;
  initialAiRewriteLevel: AiRewriteLevel;
};

export default function SystemSettingsClientPage({
  initialHasGlobalTwitterApisKey,
  initialHasGlobalTwitterApiIoKey,
  initialHasGeminiApiKey,
  initialAiRewriteLevel,
}: Props) {
  const [isKeysOpen, setIsKeysOpen] = useState(false);
  const [isGeminiOpen, setIsGeminiOpen] = useState(false);
  const [isLevelOpen, setIsLevelOpen] = useState(false);

  // External API keys (existing)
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

  // Gemini API key (user-scoped)
  const [hasGeminiApiKey, setHasGeminiApiKey] = useState(initialHasGeminiApiKey);
  const [geminiKeyInput, setGeminiKeyInput] = useState("");
  const [isSavingGemini, setIsSavingGemini] = useState(false);
  const [geminiSaveMsg, setGeminiSaveMsg] = useState<{ text: string; type: "success" | "error" } | null>(null);

  // AI rewrite level (mild / standard / creative)
  const [aiRewriteLevel, setAiRewriteLevel] = useState<AiRewriteLevel>(initialAiRewriteLevel);
  const [isSavingLevel, setIsSavingLevel] = useState(false);
  const [levelSaveMsg, setLevelSaveMsg] = useState<{ text: string; type: "success" | "error" } | null>(null);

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
        setSaveMsg({ text: data?.error || "保存に失敗しました", type: "error" });
      }
    } catch {
      setSaveMsg({ text: "通信エラーが発生しました", type: "error" });
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveGeminiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = geminiKeyInput.trim();
    if (!trimmed || isSavingGemini) return;

    setIsSavingGemini(true);
    setGeminiSaveMsg(null);
    try {
      const res = await fetch("/api/global-settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ geminiApiKey: trimmed }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        setHasGeminiApiKey(Boolean(data.hasGeminiApiKey ?? true));
        setGeminiKeyInput("");
        setGeminiSaveMsg({ text: "Gemini APIキーを保存しました", type: "success" });
      } else {
        setGeminiSaveMsg({ text: data?.error || "保存に失敗しました", type: "error" });
      }
    } catch {
      setGeminiSaveMsg({ text: "通信エラーが発生しました", type: "error" });
    } finally {
      setIsSavingGemini(false);
    }
  };

  const handleSaveAiLevel = async (nextLevel: AiRewriteLevel) => {
    setAiRewriteLevel(nextLevel);
    if (isSavingLevel) return;
    setIsSavingLevel(true);
    setLevelSaveMsg(null);
    try {
      const res = await fetch("/api/global-settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ aiRewriteLevel: nextLevel }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        if (data.aiRewriteLevel === "mild" || data.aiRewriteLevel === "standard" || data.aiRewriteLevel === "creative") {
          setAiRewriteLevel(data.aiRewriteLevel);
        }
        setLevelSaveMsg({ text: "保存しました", type: "success" });
      } else {
        setLevelSaveMsg({ text: data?.error || "保存に失敗しました", type: "error" });
      }
    } catch {
      setLevelSaveMsg({ text: "通信エラーが発生しました", type: "error" });
    } finally {
      setIsSavingLevel(false);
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

  const sectionCardStyle = (open: boolean): React.CSSProperties => ({
    border: open
      ? "1px solid rgba(59, 130, 246, 0.35)"
      : "1px solid rgba(255, 255, 255, 0.09)",
    borderRadius: "12px",
    background: "rgba(15, 23, 42, 0.72)",
    overflow: "hidden",
  });

  const sectionHeaderStyle: React.CSSProperties = {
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
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      {/* 1. Gemini API設定 */}
      <section style={sectionCardStyle(isGeminiOpen)}>
        <button
          type="button"
          onClick={() => setIsGeminiOpen((v) => !v)}
          aria-expanded={isGeminiOpen}
          style={sectionHeaderStyle}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
            <Sparkles size={18} color="#60a5fa" style={{ flexShrink: 0 }} />
            <span>Gemini API設定</span>
          </span>
          <ChevronDown
            size={18}
            color="#60a5fa"
            style={{
              flexShrink: 0,
              transform: isGeminiOpen ? "rotate(180deg)" : "rotate(0deg)",
              transition: "transform 0.2s ease",
            }}
          />
        </button>

        {isGeminiOpen && (
          <form
            onSubmit={handleSaveGeminiKey}
            style={{
              padding: "12px 14px 14px",
              borderTop: "1px solid rgba(255, 255, 255, 0.07)",
              display: "flex",
              flexDirection: "column",
              gap: "10px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
              <label style={{ fontSize: "0.84rem", fontWeight: 700, color: "#e2e8f0" }}>
                Gemini APIキー（ユーザー共通）
              </label>
              <span style={badgeStyle(hasGeminiApiKey)}>
                {hasGeminiApiKey ? "登録済み" : "未設定"}
              </span>
            </div>
            <input
              type="password"
              autoComplete="new-password"
              value={geminiKeyInput}
              onChange={(e) => setGeminiKeyInput(e.target.value)}
              placeholder={
                hasGeminiApiKey
                  ? "変更する場合のみ入力（空欄で既存キー保持）"
                  : "AIza... から始まるAPIキーを入力"
              }
              style={inputStyle}
            />
            <p style={{ margin: 0, fontSize: "0.75rem", color: "#94a3b8", lineHeight: 1.5 }}>
              APIキーは暗号化して保存します。{" "}
              <a
                href="https://aistudio.google.com/apikey"
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: "#60a5fa", textDecoration: "underline" }}
              >
                Google AI Studio で取得
              </a>
              （利用料金はご自身のGoogleアカウント側で管理されます）。保存時にGemini API呼び出しは行いません。
            </p>
            <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
              <button
                type="submit"
                disabled={!geminiKeyInput.trim() || isSavingGemini}
                style={{
                  height: "36px",
                  padding: "0 16px",
                  borderRadius: "8px",
                  border: "1px solid rgba(96, 165, 250, 0.45)",
                  background: !geminiKeyInput.trim() || isSavingGemini ? "rgba(59, 130, 246, 0.25)" : "#2563eb",
                  color: !geminiKeyInput.trim() || isSavingGemini ? "#94a3b8" : "#fff",
                  fontSize: "0.82rem",
                  fontWeight: 700,
                  cursor: !geminiKeyInput.trim() || isSavingGemini ? "not-allowed" : "pointer",
                }}
              >
                {isSavingGemini ? "保存中..." : "保存"}
              </button>
              {geminiSaveMsg && (
                <span
                  style={{
                    fontSize: "0.76rem",
                    fontWeight: 600,
                    color: geminiSaveMsg.type === "success" ? "#34d399" : "#f87171",
                  }}
                >
                  {geminiSaveMsg.text}
                </span>
              )}
            </div>
          </form>
        )}
      </section>

      {/* 2. AIリライト度合い調整 */}
      <section style={sectionCardStyle(isLevelOpen)}>
        <button
          type="button"
          onClick={() => setIsLevelOpen((v) => !v)}
          aria-expanded={isLevelOpen}
          style={sectionHeaderStyle}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
            <Sliders size={18} color="#60a5fa" style={{ flexShrink: 0 }} />
            <span>AIリライト度合い調整</span>
          </span>
          <ChevronDown
            size={18}
            color="#60a5fa"
            style={{
              flexShrink: 0,
              transform: isLevelOpen ? "rotate(180deg)" : "rotate(0deg)",
              transition: "transform 0.2s ease",
            }}
          />
        </button>

        {isLevelOpen && (
          <div
            style={{
              padding: "12px 14px 14px",
              borderTop: "1px solid rgba(255, 255, 255, 0.07)",
              display: "flex",
              flexDirection: "column",
              gap: "10px",
            }}
          >
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "8px" }}>
              {(
                [
                  { value: "mild", label: "弱め", sub: "temp 0.3" },
                  { value: "standard", label: "標準", sub: "temp 0.7" },
                  { value: "creative", label: "強め", sub: "temp 0.95" },
                ] as const
              ).map((opt) => {
                const active = aiRewriteLevel === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => handleSaveAiLevel(opt.value)}
                    disabled={isSavingLevel}
                    style={{
                      padding: "10px 8px",
                      borderRadius: "10px",
                      border: active
                        ? "1px solid rgba(96, 165, 250, 0.7)"
                        : "1px solid rgba(255, 255, 255, 0.12)",
                      background: active
                        ? "rgba(59, 130, 246, 0.22)"
                        : "rgba(15, 23, 42, 0.6)",
                      color: active ? "#bfdbfe" : "#cbd5e1",
                      cursor: isSavingLevel ? "wait" : "pointer",
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      gap: "2px",
                    }}
                  >
                    <span style={{ fontSize: "0.86rem", fontWeight: 700 }}>{opt.label}</span>
                    <span style={{ fontSize: "0.68rem", opacity: 0.75 }}>{opt.sub}</span>
                  </button>
                );
              })}
            </div>
            {levelSaveMsg && (
              <span
                style={{
                  fontSize: "0.76rem",
                  fontWeight: 600,
                  color: levelSaveMsg.type === "success" ? "#34d399" : "#f87171",
                }}
              >
                {levelSaveMsg.text}
              </span>
            )}
          </div>
        )}
      </section>

      {/* 3. 共通外部APIキー管理（既存維持） */}
      <section style={sectionCardStyle(isKeysOpen)}>
        <button
          type="button"
          onClick={() => setIsKeysOpen((v) => !v)}
          aria-expanded={isKeysOpen}
          style={sectionHeaderStyle}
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
