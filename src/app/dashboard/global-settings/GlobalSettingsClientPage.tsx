"use client";

import { useState, useRef } from "react";
import Link from "next/link";
import { KeyRound, SlidersHorizontal, Users } from "lucide-react";
import { useAccount } from "@/components/AccountContext";
import { formatAccountLabel } from "@/lib/accountLabel";

export type GlobalAccountItem = {
  id: string;
  handle: string;
  isActive: boolean;
  normalPostEnabled: boolean;
  postingApiProvider: "OFFICIAL" | "TWITTER_APIS" | "TWITTERAPI_IO";
  normalPostOrder: "SEQUENTIAL" | "RANDOM";
  normalPostFluctuation: number;
  hasIndividualTwitterApisKey: boolean;
  hasIndividualTwitterApiIoKey: boolean;
};

type GlobalSettingsClientPageProps = {
  initialHasGlobalTwitterApisKey: boolean;
  initialHasGlobalTwitterApiIoKey: boolean;
  initialAccounts: GlobalAccountItem[];
};

const PROVIDER_LABELS: Record<"OFFICIAL" | "TWITTER_APIS" | "TWITTERAPI_IO", string> = {
  OFFICIAL: "X公式API（標準・BYOK）",
  TWITTER_APIS: "TwitterAPIs（外部API・$0.0016/投稿）",
  TWITTERAPI_IO: "TwitterAPI.io（外部API・$0.0020/投稿）",
};

const ORDER_LABELS: Record<"SEQUENTIAL" | "RANDOM", string> = {
  SEQUENTIAL: "古い順に消化 (SEQUENTIAL)",
  RANDOM: "ランダムに選定 (RANDOM)",
};

export default function GlobalSettingsClientPage({
  initialHasGlobalTwitterApisKey,
  initialHasGlobalTwitterApiIoKey,
  initialAccounts,
}: GlobalSettingsClientPageProps) {
  const { accounts: contextAccounts } = useAccount();
  const formatGlobalAcc = (acc: { id?: string; accountId?: string; handle: string }) => {
    const targetId = acc.id || acc.accountId;
    const ctxAcc = targetId ? contextAccounts.find((a) => a.id === targetId) : undefined;
    return formatAccountLabel({ handle: acc.handle, displayName: ctxAcc?.displayName ?? null });
  };

  // === Block 1: Global API Keys ===
  const [hasGlobalTwitterApisKey, setHasGlobalTwitterApisKey] = useState(
    initialHasGlobalTwitterApisKey
  );
  const [hasGlobalTwitterApiIoKey, setHasGlobalTwitterApiIoKey] = useState(
    initialHasGlobalTwitterApiIoKey
  );
  // Empty on load/reload (never holds plaintext saved keys)
  const [twitterApisInput, setTwitterApisInput] = useState("");
  const [twitterApiIoInput, setTwitterApiIoInput] = useState("");

  const [isSavingGlobalKeys, setIsSavingGlobalKeys] = useState(false);
  const [globalKeySaveMsg, setGlobalKeySaveMsg] = useState<{
    text: string;
    type: "success" | "error";
  } | null>(null);

  const [verifyingProvider, setVerifyingProvider] = useState<
    "TWITTER_APIS" | "TWITTERAPI_IO" | null
  >(null);
  const [twitterApisVerifyMsg, setTwitterApisVerifyMsg] = useState<string | null>(null);
  const [twitterApiIoVerifyMsg, setTwitterApiIoVerifyMsg] = useState<string | null>(null);

  // === Block 2: Bulk Applicable Settings (all unchecked / unchanged by default) ===
  const [bulkNormalPostMode, setBulkNormalPostMode] = useState<
    "UNCHANGED" | "ON" | "OFF"
  >("UNCHANGED");

  const [applyProvider, setApplyProvider] = useState(false);
  const [bulkProvider, setBulkProvider] = useState<
    "OFFICIAL" | "TWITTER_APIS" | "TWITTERAPI_IO"
  >("OFFICIAL");

  const [applyOrder, setApplyOrder] = useState(false);
  const [bulkOrder, setBulkOrder] = useState<"SEQUENTIAL" | "RANDOM">("SEQUENTIAL");

  const [applyFluctuation, setApplyFluctuation] = useState(false);
  const [bulkFluctuation, setBulkFluctuation] = useState<number>(15);

  // === Block 3: Target Accounts (ALL unchecked initially) ===
  const [accounts, setAccounts] = useState<GlobalAccountItem[]>(initialAccounts);
  const [selectedAccountIds, setSelectedAccountIds] = useState<string[]>([]);

  // === Confirmation Modal & Apply Result ===
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [isApplyingBulk, setIsApplyingBulk] = useState(false);
  const isApplyingBulkRef = useRef(false);
  const [applyResult, setApplyResult] = useState<{
    success: boolean;
    totalCount: number;
    successCount: number;
    failedCount: number;
    cancelledJobsCount?: number;
    error?: string;
    results: Array<{ accountId: string; handle: string; success: boolean; cancelledJobsCount?: number; error?: string }>;
  } | null>(null);

  const hasAnyGlobalKeyInput =
    twitterApisInput.trim().length > 0 || twitterApiIoInput.trim().length > 0;
  const changedFieldCount =
    (bulkNormalPostMode !== "UNCHANGED" ? 1 : 0) +
    (applyProvider ? 1 : 0) +
    (applyOrder ? 1 : 0) +
    (applyFluctuation ? 1 : 0);
  const hasAnyBulkFieldChecked = changedFieldCount > 0;
  const canOpenBulkConfirm = selectedAccountIds.length > 0 && hasAnyBulkFieldChecked;

  const isApplyingExternalProvider =
    applyProvider && (bulkProvider === "TWITTER_APIS" || bulkProvider === "TWITTERAPI_IO");

  const handleVerifyGlobalKey = async (provider: "TWITTER_APIS" | "TWITTERAPI_IO") => {
    const isApis = provider === "TWITTER_APIS";
    const inputVal = isApis ? twitterApisInput.trim() : twitterApiIoInput.trim();
    const hasSaved = isApis ? hasGlobalTwitterApisKey : hasGlobalTwitterApiIoKey;
    const setMsg = isApis ? setTwitterApisVerifyMsg : setTwitterApiIoVerifyMsg;

    const hasUnsavedInput = inputVal.length > 0;
    if (!hasUnsavedInput && !hasSaved) {
      setMsg("⚠️ APIキーが入力されていません。");
      return;
    }

    setVerifyingProvider(provider);
    setGlobalKeySaveMsg(null);
    setMsg(
      `${isApis ? "TwitterAPIs" : "TwitterAPI.io"} サーバーへ接続確認中...`
    );

    try {
      const res = await fetch("/api/global-settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: isApis ? "verify_twitter_apis" : "verify_twitterapi_io",
          apiKey: hasUnsavedInput ? inputVal : "configured",
        }),
      });
      const data = await res.json();
      if (data.valid && hasUnsavedInput) {
        setMsg(
          `✅ 接続確認成功。APIキーを記録するには『共通APIキーを保存』を押してください\n${data.message || ""}`.trim()
        );
      } else {
        setMsg(
          data.message ||
            (data.valid ? "✅ APIキー疎通確認に成功しました。" : "❌ 認証に失敗しました。")
        );
      }
    } catch (err: any) {
      setMsg(`❌ 通信エラー: ${err?.message || "接続できませんでした"}`);
    } finally {
      setVerifyingProvider(null);
    }
  };

  const handleSaveGlobalKeys = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hasAnyGlobalKeyInput) {
      setGlobalKeySaveMsg({
        text: "保存する新しいAPIキーを入力してください。",
        type: "error",
      });
      return;
    }

    setIsSavingGlobalKeys(true);
    setGlobalKeySaveMsg(null);

    try {
      const res = await fetch("/api/global-settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(twitterApisInput.trim()
            ? { twitterApisApiKey: twitterApisInput.trim() }
            : {}),
          ...(twitterApiIoInput.trim()
            ? { twitterApiIoApiKey: twitterApiIoInput.trim() }
            : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));

      if (res.ok && data.success) {
        setHasGlobalTwitterApisKey(Boolean(data.hasGlobalTwitterApisKey));
        setHasGlobalTwitterApiIoKey(Boolean(data.hasGlobalTwitterApiIoKey));
        setTwitterApisInput("");
        setTwitterApiIoInput("");
        setTwitterApisVerifyMsg(null);
        setTwitterApiIoVerifyMsg(null);
        setGlobalKeySaveMsg({
          text: "✅ 保存しました",
          type: "success",
        });
      } else {
        setGlobalKeySaveMsg({
          text: `❌ ${data.error || "共通APIキーの保存に失敗しました。"}`,
          type: "error",
        });
      }
    } catch (err: any) {
      setGlobalKeySaveMsg({
        text: `❌ 通信エラー: ${err?.message || "保存できませんでした"}`,
        type: "error",
      });
    } finally {
      setIsSavingGlobalKeys(false);
    }
  };

  const toggleAccount = (id: string) => {
    setSelectedAccountIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleSelectAll = () => {
    setSelectedAccountIds(accounts.map((a) => a.id));
  };

  const handleClearSelection = () => {
    setSelectedAccountIds([]);
  };

  const handleExecuteBulkApply = async () => {
    if (!canOpenBulkConfirm || isApplyingBulkRef.current) return;

    const fields: Record<string, any> = {};
    if (bulkNormalPostMode === "ON") fields.normalPostEnabled = true;
    if (bulkNormalPostMode === "OFF") fields.normalPostEnabled = false;
    if (applyProvider) fields.postingApiProvider = bulkProvider;
    if (applyOrder) fields.normalPostOrder = bulkOrder;
    if (applyFluctuation) fields.normalPostFluctuation = Number(bulkFluctuation);

    isApplyingBulkRef.current = true;
    setIsApplyingBulk(true);
    setApplyResult(null);

    try {
      const res = await fetch("/api/global-settings/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accountIds: selectedAccountIds,
          fields,
        }),
      });
      const data = await res.json().catch(() => ({
        success: false,
        totalCount: selectedAccountIds.length,
        successCount: 0,
        failedCount: selectedAccountIds.length,
        error: "サーバー応答の解析に失敗しました。",
        results: [],
      }));

      setApplyResult({
        success: Boolean(res.ok && data.success && (data.failedCount ?? 0) === 0),
        totalCount: data.totalCount ?? selectedAccountIds.length,
        successCount: data.successCount ?? 0,
        failedCount: data.failedCount ?? selectedAccountIds.length,
        cancelledJobsCount: typeof data.cancelledJobsCount === "number" ? data.cancelledJobsCount : 0,
        error: data.error,
        results: Array.isArray(data.results) ? data.results : [],
      });

      if (res.ok && (data.successCount ?? 0) > 0) {
        // Refresh accounts list from server so displayed state is authoritative
        const refreshRes = await fetch("/api/global-settings").catch(() => null);
        if (refreshRes?.ok) {
          const refreshed = await refreshRes.json().catch(() => null);
          if (refreshed?.accounts) {
            setAccounts(refreshed.accounts);
          }
        }
      }
    } catch (err: any) {
      setApplyResult({
        success: false,
        totalCount: selectedAccountIds.length,
        successCount: 0,
        failedCount: selectedAccountIds.length,
        error: `通信エラーが発生しました: ${err?.message || ""}`,
        results: [],
      });
    } finally {
      isApplyingBulkRef.current = false;
      setIsApplyingBulk(false);
      setShowConfirmModal(false);
    }
  };

  const selectedAccountsList = accounts.filter((a) =>
    selectedAccountIds.includes(a.id)
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
      {/* =================================================================== */}
      {/* ブロック①：共通APIキー管理                                          */}
      {/* =================================================================== */}
      <section
        className="glass-panel"
        style={{
          padding: "16px",
          borderRadius: "16px",
          border: "1px solid rgba(59, 130, 246, 0.3)",
          background: "rgba(15, 23, 42, 0.65)",
        }}
      >
        <h2
          style={{
            margin: "0 0 6px 0",
            fontSize: "18px",
            fontWeight: 700,
            color: "#60a5fa",
            display: "flex",
            alignItems: "center",
            gap: "8px",
          }}
        >
          <KeyRound size={20} color="#60a5fa" style={{ flexShrink: 0 }} />
          共通APIキー管理
        </h2>
        <p style={{ margin: "0 0 18px 0", fontSize: "0.82rem", color: "#94a3b8", lineHeight: "1.5" }}>
          ログインユーザー単位で外部APIキーを暗号化保存します。個別APIキーが未設定のアカウントから共通利用できます。
          （個別APIキーが登録済みのアカウントでは個別キーが優先されます。共通キーを保存しても各アカウントの使用APIは自動変更されません。）
        </p>

        <form onSubmit={handleSaveGlobalKeys} style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
          {/* TwitterAPIs Global Key */}
          <div style={{ background: "rgba(0,0,0,0.22)", padding: "14px", borderRadius: "8px", border: "1px solid rgba(255,255,255,0.08)" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "8px", marginBottom: "8px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                <label style={{ fontSize: "0.9rem", fontWeight: "bold", color: "#e2e8f0" }}>
                  TwitterAPIs APIキー
                </label>
                <span
                  style={{
                    fontSize: "0.72rem",
                    fontWeight: "bold",
                    padding: "2px 8px",
                    borderRadius: "9999px",
                    background: hasGlobalTwitterApisKey ? "rgba(34, 197, 94, 0.18)" : "rgba(148, 163, 184, 0.18)",
                    color: hasGlobalTwitterApisKey ? "#86efac" : "#cbd5e1",
                    border: `1px solid ${hasGlobalTwitterApisKey ? "rgba(34, 197, 94, 0.35)" : "rgba(148, 163, 184, 0.3)"}`,
                  }}
                >
                  {hasGlobalTwitterApisKey ? "登録済み" : "未設定"}
                </span>
                {twitterApisInput.trim().length > 0 && (
                  <span
                    style={{
                      fontSize: "0.72rem",
                      fontWeight: "bold",
                      padding: "2px 8px",
                      borderRadius: "9999px",
                      background: "rgba(234, 179, 8, 0.18)",
                      color: "#fde047",
                      border: "1px solid rgba(234, 179, 8, 0.35)",
                    }}
                  >
                    未保存の入力あり
                  </span>
                )}
              </div>

              <button
                type="button"
                disabled={verifyingProvider !== null}
                onClick={() => handleVerifyGlobalKey("TWITTER_APIS")}
                style={{
                  padding: "6px 14px",
                  borderRadius: "6px",
                  background: verifyingProvider !== null ? "rgba(255,255,255,0.05)" : "rgba(255,255,255,0.1)",
                  color: verifyingProvider !== null ? "#94a3b8" : "#e2e8f0",
                  border: "1px solid rgba(255,255,255,0.2)",
                  fontSize: "0.82rem",
                  cursor: verifyingProvider !== null ? "not-allowed" : "pointer",
                }}
              >
                {verifyingProvider === "TWITTER_APIS" ? "確認中..." : "接続確認"}
              </button>
            </div>

            <input
              type="password"
              value={twitterApisInput}
              onChange={(e) => {
                setTwitterApisInput(e.target.value);
                setTwitterApisVerifyMsg(null);
                setGlobalKeySaveMsg(null);
              }}
              placeholder={
                hasGlobalTwitterApisKey
                  ? "登録済み（更新する場合のみ新しいAPIキーを入力）"
                  : "TwitterAPIs 共通APIキーを入力"
              }
              style={{
                width: "100%",
                padding: "10px",
                borderRadius: "6px",
                background: "rgba(255,255,255,0.08)",
                color: "white",
                border: "1px solid rgba(255,255,255,0.15)",
                fontSize: "0.9rem",
              }}
            />

            {twitterApisVerifyMsg && (
              <div
                style={{
                  marginTop: "10px",
                  fontSize: "0.8rem",
                  whiteSpace: "pre-line",
                  color: twitterApisVerifyMsg.includes("✅")
                    ? "#86efac"
                    : twitterApisVerifyMsg.includes("⚠️")
                    ? "#fde047"
                    : "#fca5a5",
                  background: twitterApisVerifyMsg.includes("✅")
                    ? "rgba(34, 197, 94, 0.1)"
                    : twitterApisVerifyMsg.includes("⚠️")
                    ? "rgba(234, 179, 8, 0.1)"
                    : "rgba(239, 68, 68, 0.1)",
                  padding: "8px 12px",
                  borderRadius: "6px",
                  border: `1px solid ${
                    twitterApisVerifyMsg.includes("✅")
                      ? "rgba(34, 197, 94, 0.25)"
                      : twitterApisVerifyMsg.includes("⚠️")
                      ? "rgba(234, 179, 8, 0.25)"
                      : "rgba(239, 68, 68, 0.25)"
                  }`,
                  lineHeight: "1.5",
                }}
              >
                {twitterApisVerifyMsg}
              </div>
            )}
          </div>

          {/* TwitterAPI.io Global Key */}
          <div style={{ background: "rgba(0,0,0,0.22)", padding: "14px", borderRadius: "8px", border: "1px solid rgba(255,255,255,0.08)" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "8px", marginBottom: "8px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                <label style={{ fontSize: "0.9rem", fontWeight: "bold", color: "#e2e8f0" }}>
                  TwitterAPI.io APIキー
                </label>
                <span
                  style={{
                    fontSize: "0.72rem",
                    fontWeight: "bold",
                    padding: "2px 8px",
                    borderRadius: "9999px",
                    background: hasGlobalTwitterApiIoKey ? "rgba(34, 197, 94, 0.18)" : "rgba(148, 163, 184, 0.18)",
                    color: hasGlobalTwitterApiIoKey ? "#86efac" : "#cbd5e1",
                    border: `1px solid ${hasGlobalTwitterApiIoKey ? "rgba(34, 197, 94, 0.35)" : "rgba(148, 163, 184, 0.3)"}`,
                  }}
                >
                  {hasGlobalTwitterApiIoKey ? "登録済み" : "未設定"}
                </span>
                {twitterApiIoInput.trim().length > 0 && (
                  <span
                    style={{
                      fontSize: "0.72rem",
                      fontWeight: "bold",
                      padding: "2px 8px",
                      borderRadius: "9999px",
                      background: "rgba(234, 179, 8, 0.18)",
                      color: "#fde047",
                      border: "1px solid rgba(234, 179, 8, 0.35)",
                    }}
                  >
                    未保存の入力あり
                  </span>
                )}
              </div>

              <button
                type="button"
                disabled={verifyingProvider !== null}
                onClick={() => handleVerifyGlobalKey("TWITTERAPI_IO")}
                style={{
                  padding: "6px 14px",
                  borderRadius: "6px",
                  background: verifyingProvider !== null ? "rgba(255,255,255,0.05)" : "rgba(255,255,255,0.1)",
                  color: verifyingProvider !== null ? "#94a3b8" : "#e2e8f0",
                  border: "1px solid rgba(255,255,255,0.2)",
                  fontSize: "0.82rem",
                  cursor: verifyingProvider !== null ? "not-allowed" : "pointer",
                }}
              >
                {verifyingProvider === "TWITTERAPI_IO" ? "確認中..." : "接続確認"}
              </button>
            </div>

            <input
              type="password"
              value={twitterApiIoInput}
              onChange={(e) => {
                setTwitterApiIoInput(e.target.value);
                setTwitterApiIoVerifyMsg(null);
                setGlobalKeySaveMsg(null);
              }}
              placeholder={
                hasGlobalTwitterApiIoKey
                  ? "登録済み（更新する場合のみ新しいAPIキーを入力）"
                  : "TwitterAPI.io 共通APIキーを入力"
              }
              style={{
                width: "100%",
                padding: "10px",
                borderRadius: "6px",
                background: "rgba(255,255,255,0.08)",
                color: "white",
                border: "1px solid rgba(255,255,255,0.15)",
                fontSize: "0.9rem",
              }}
            />

            {twitterApiIoVerifyMsg && (
              <div
                style={{
                  marginTop: "10px",
                  fontSize: "0.8rem",
                  whiteSpace: "pre-line",
                  color: twitterApiIoVerifyMsg.includes("✅")
                    ? "#86efac"
                    : twitterApiIoVerifyMsg.includes("⚠️")
                    ? "#fde047"
                    : "#fca5a5",
                  background: twitterApiIoVerifyMsg.includes("✅")
                    ? "rgba(34, 197, 94, 0.1)"
                    : twitterApiIoVerifyMsg.includes("⚠️")
                    ? "rgba(234, 179, 8, 0.1)"
                    : "rgba(239, 68, 68, 0.1)",
                  padding: "8px 12px",
                  borderRadius: "6px",
                  border: `1px solid ${
                    twitterApiIoVerifyMsg.includes("✅")
                      ? "rgba(34, 197, 94, 0.25)"
                      : twitterApiIoVerifyMsg.includes("⚠️")
                      ? "rgba(234, 179, 8, 0.25)"
                      : "rgba(239, 68, 68, 0.25)"
                  }`,
                  lineHeight: "1.5",
                }}
              >
                {twitterApiIoVerifyMsg}
              </div>
            )}
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "12px" }}>
            <button
              type="submit"
              disabled={isSavingGlobalKeys || !hasAnyGlobalKeyInput}
              className="btn btn-primary"
              style={{
                padding: "10px 20px",
                fontSize: "0.95rem",
                fontWeight: "bold",
                background:
                  isSavingGlobalKeys || !hasAnyGlobalKeyInput
                    ? "rgba(100, 116, 139, 0.35)"
                    : "linear-gradient(135deg, #3b82f6, #6366f1)",
                color: isSavingGlobalKeys || !hasAnyGlobalKeyInput ? "#94a3b8" : "#fff",
                border: "none",
                borderRadius: "8px",
                cursor: isSavingGlobalKeys || !hasAnyGlobalKeyInput ? "not-allowed" : "pointer",
              }}
            >
              {isSavingGlobalKeys ? "保存中..." : "共通APIキーを保存"}
            </button>

            {globalKeySaveMsg && (
              <span
                style={{
                  fontSize: "0.88rem",
                  fontWeight: "bold",
                  color: globalKeySaveMsg.type === "success" ? "#34d399" : "#f87171",
                }}
              >
                {globalKeySaveMsg.text}
              </span>
            )}
          </div>
        </form>
      </section>

      {/* =================================================================== */}
      {/* ブロック②：一括適用する設定                                        */}
      {/* =================================================================== */}
      <section
        className="glass-panel"
        style={{
          padding: "16px",
          borderRadius: "16px",
          border: "1px solid rgba(59, 130, 246, 0.35)",
          background: "rgba(15, 23, 42, 0.65)",
        }}
      >
        <h2
          style={{
            margin: "0 0 6px 0",
            fontSize: "18px",
            fontWeight: 700,
            color: "#60a5fa",
            display: "flex",
            alignItems: "center",
            gap: "8px",
          }}
        >
          <SlidersHorizontal size={20} color="#60a5fa" style={{ flexShrink: 0 }} />
          一括適用する設定
        </h2>
        <p style={{ margin: "0 0 16px 0", fontSize: "0.82rem", color: "#94a3b8", lineHeight: "1.5" }}>
          変更を指定した項目だけが選択アカウントへ適用されます。指定していない項目や、アカウント稼働状態（isActive）・投稿時刻・投稿種別・CSVストック・既存予約Jobは変更されません。
        </p>

        <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
          {/* 0. 自動投稿 一括ON／OFF（normalPostEnabledのみ変更・isActiveは不変） */}
          <div
            style={{
              background: "rgba(0,0,0,0.22)",
              padding: "14px",
              borderRadius: "8px",
              border:
                bulkNormalPostMode !== "UNCHANGED"
                  ? bulkNormalPostMode === "ON"
                    ? "1px solid rgba(16, 185, 129, 0.55)"
                    : "1px solid rgba(239, 68, 68, 0.55)"
                  : "1px solid rgba(255,255,255,0.08)",
            }}
          >
            <div style={{ fontWeight: "bold", fontSize: "0.92rem", color: "#f8fafc", marginBottom: "10px" }}>
              自動投稿 一括ON／OFF
            </div>

            <div style={{ display: "flex", gap: "16px", flexWrap: "wrap" }}>
              <label style={{ display: "inline-flex", alignItems: "center", gap: "8px", cursor: "pointer", fontSize: "0.88rem", color: "#e2e8f0" }}>
                <input
                  type="radio"
                  name="bulkNormalPostMode"
                  value="UNCHANGED"
                  checked={bulkNormalPostMode === "UNCHANGED"}
                  onChange={() => setBulkNormalPostMode("UNCHANGED")}
                  style={{ accentColor: "#94a3b8", width: "16px", height: "16px", cursor: "pointer" }}
                />
                <span>変更しない</span>
              </label>

              <label style={{ display: "inline-flex", alignItems: "center", gap: "8px", cursor: "pointer", fontSize: "0.88rem", color: "#86efac", fontWeight: bulkNormalPostMode === "ON" ? "bold" : "normal" }}>
                <input
                  type="radio"
                  name="bulkNormalPostMode"
                  value="ON"
                  checked={bulkNormalPostMode === "ON"}
                  onChange={() => setBulkNormalPostMode("ON")}
                  style={{ accentColor: "#10b981", width: "16px", height: "16px", cursor: "pointer" }}
                />
                <span>選択したアカウントを一括ON</span>
              </label>

              <label style={{ display: "inline-flex", alignItems: "center", gap: "8px", cursor: "pointer", fontSize: "0.88rem", color: "#fca5a5", fontWeight: bulkNormalPostMode === "OFF" ? "bold" : "normal" }}>
                <input
                  type="radio"
                  name="bulkNormalPostMode"
                  value="OFF"
                  checked={bulkNormalPostMode === "OFF"}
                  onChange={() => setBulkNormalPostMode("OFF")}
                  style={{ accentColor: "#ef4444", width: "16px", height: "16px", cursor: "pointer" }}
                />
                <span>選択したアカウントを一括OFF</span>
              </label>
            </div>

            <p style={{ margin: "8px 0 0 0", fontSize: "0.76rem", color: "#94a3b8", lineHeight: "1.45" }}>
              ※通常自動投稿（normalPostEnabled）のみ変更します。アカウント全体の稼働状態（isActive）や既存ストック・投稿時刻は変更されず、ON変更による即時投稿も行われません。
            </p>
          </div>

          {/* 1. 使用する投稿API */}
          <div
            style={{
              background: "rgba(0,0,0,0.22)",
              padding: "14px",
              borderRadius: "8px",
              border: applyProvider
                ? "1px solid rgba(59, 130, 246, 0.5)"
                : "1px solid rgba(255,255,255,0.08)",
            }}
          >
            <label style={{ display: "flex", alignItems: "center", gap: "10px", cursor: "pointer", marginBottom: "10px" }}>
              <input
                type="checkbox"
                checked={applyProvider}
                onChange={(e) => setApplyProvider(e.target.checked)}
                style={{ width: "17px", height: "17px", accentColor: "#3b82f6", cursor: "pointer" }}
              />
              <span style={{ fontWeight: "bold", fontSize: "0.92rem", color: "#f8fafc" }}>
                この項目を一括適用する：使用する投稿API
              </span>
            </label>

            <div
              style={{
                display: "flex",
                gap: "16px",
                flexWrap: "wrap",
                opacity: applyProvider ? 1 : 0.45,
                pointerEvents: applyProvider ? "auto" : "none",
              }}
            >
              {(["OFFICIAL", "TWITTER_APIS", "TWITTERAPI_IO"] as const).map((prov) => (
                <label
                  key={prov}
                  style={{ display: "inline-flex", alignItems: "center", gap: "8px", cursor: "pointer", fontSize: "0.88rem", color: "#f8fafc" }}
                >
                  <input
                    type="radio"
                    name="bulkPostingApiProvider"
                    value={prov}
                    checked={bulkProvider === prov}
                    onChange={() => setBulkProvider(prov)}
                    disabled={!applyProvider}
                    style={{ accentColor: "#3b82f6", width: "16px", height: "16px" }}
                  />
                  <span>{PROVIDER_LABELS[prov]}</span>
                </label>
              ))}
            </div>
          </div>

          {/* 2. 投稿順序 */}
          <div
            style={{
              background: "rgba(0,0,0,0.22)",
              padding: "14px",
              borderRadius: "8px",
              border: applyOrder
                ? "1px solid rgba(59, 130, 246, 0.5)"
                : "1px solid rgba(255,255,255,0.08)",
            }}
          >
            <label style={{ display: "flex", alignItems: "center", gap: "10px", cursor: "pointer", marginBottom: "10px" }}>
              <input
                type="checkbox"
                checked={applyOrder}
                onChange={(e) => setApplyOrder(e.target.checked)}
                style={{ width: "17px", height: "17px", accentColor: "#3b82f6", cursor: "pointer" }}
              />
              <span style={{ fontWeight: "bold", fontSize: "0.92rem", color: "#f8fafc" }}>
                この項目を一括適用する：投稿順序
              </span>
            </label>

            <select
              value={bulkOrder}
              onChange={(e) => setBulkOrder(e.target.value as "SEQUENTIAL" | "RANDOM")}
              disabled={!applyOrder}
              style={{
                width: "100%",
                maxWidth: "320px",
                padding: "8px 12px",
                borderRadius: "6px",
                background: "rgba(0, 0, 0, 0.35)",
                border: "1px solid rgba(255, 255, 255, 0.15)",
                color: "#fff",
                fontSize: "0.9rem",
                opacity: applyOrder ? 1 : 0.45,
              }}
            >
              <option value="SEQUENTIAL">{ORDER_LABELS.SEQUENTIAL}</option>
              <option value="RANDOM">{ORDER_LABELS.RANDOM}</option>
            </select>
          </div>

          {/* 3. 投稿時刻の揺らぎ */}
          <div
            style={{
              background: "rgba(0,0,0,0.22)",
              padding: "14px",
              borderRadius: "8px",
              border: applyFluctuation
                ? "1px solid rgba(59, 130, 246, 0.5)"
                : "1px solid rgba(255,255,255,0.08)",
            }}
          >
            <label style={{ display: "flex", alignItems: "center", gap: "10px", cursor: "pointer", marginBottom: "10px" }}>
              <input
                type="checkbox"
                checked={applyFluctuation}
                onChange={(e) => setApplyFluctuation(e.target.checked)}
                style={{ width: "17px", height: "17px", accentColor: "#3b82f6", cursor: "pointer" }}
              />
              <span style={{ fontWeight: "bold", fontSize: "0.92rem", color: "#f8fafc" }}>
                この項目を一括適用する：投稿時刻の揺らぎ
              </span>
            </label>

            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                opacity: applyFluctuation ? 1 : 0.45,
              }}
            >
              <span style={{ color: "#94a3b8" }}>±</span>
              <input
                type="number"
                min={0}
                max={120}
                value={bulkFluctuation}
                onChange={(e) => setBulkFluctuation(Number(e.target.value))}
                disabled={!applyFluctuation}
                style={{
                  width: "100px",
                  padding: "8px 12px",
                  borderRadius: "6px",
                  background: "rgba(0, 0, 0, 0.35)",
                  border: "1px solid rgba(255, 255, 255, 0.15)",
                  color: "#fff",
                  fontSize: "0.9rem",
                }}
              />
              <span style={{ color: "#94a3b8", fontSize: "0.88rem" }}>分（前後ランダム）</span>
            </div>
          </div>
        </div>
      </section>

      {/* =================================================================== */}
      {/* ブロック③：適用対象アカウント                                        */}
      {/* =================================================================== */}
      <section
        className="glass-panel"
        style={{
          padding: "22px",
          borderRadius: "12px",
          border: "1px solid rgba(16, 185, 129, 0.3)",
          background: "rgba(15, 23, 42, 0.65)",
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: "10px",
            marginBottom: "12px",
          }}
        >
          <h2 style={{ margin: 0, fontSize: "18px", fontWeight: 700, color: "#34d399", display: "flex", alignItems: "center", gap: "8px" }}>
            <Users size={20} color="#34d399" style={{ flexShrink: 0 }} />
            適用対象アカウント（選択中: {selectedAccountIds.length} / {accounts.length} 件）
          </h2>

          <div style={{ display: "flex", gap: "8px" }}>
            <button
              type="button"
              onClick={handleSelectAll}
              disabled={accounts.length === 0}
              style={{
                padding: "6px 12px",
                borderRadius: "6px",
                background: "rgba(255,255,255,0.1)",
                color: "#e2e8f0",
                border: "1px solid rgba(255,255,255,0.2)",
                fontSize: "0.82rem",
                cursor: accounts.length === 0 ? "not-allowed" : "pointer",
              }}
            >
              すべて選択
            </button>
            <button
              type="button"
              onClick={handleClearSelection}
              disabled={selectedAccountIds.length === 0}
              style={{
                padding: "6px 12px",
                borderRadius: "6px",
                background: "rgba(255,255,255,0.06)",
                color: selectedAccountIds.length === 0 ? "#64748b" : "#cbd5e1",
                border: "1px solid rgba(255,255,255,0.15)",
                fontSize: "0.82rem",
                cursor: selectedAccountIds.length === 0 ? "not-allowed" : "pointer",
              }}
            >
              選択解除
            </button>
          </div>
        </div>

        {accounts.length === 0 ? (
          <div style={{ padding: "16px", textAlign: "center", color: "#94a3b8", fontSize: "0.9rem" }}>
            登録済みアカウントがありません。
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "8px", marginBottom: "18px" }}>
            {accounts.map((acc) => {
              const checked = selectedAccountIds.includes(acc.id);
              return (
                <label
                  key={acc.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    flexWrap: "wrap",
                    gap: "10px",
                    padding: "12px 14px",
                    borderRadius: "8px",
                    background: checked ? "rgba(16, 185, 129, 0.12)" : "rgba(0,0,0,0.22)",
                    border: checked
                      ? "1px solid rgba(16, 185, 129, 0.45)"
                      : "1px solid rgba(255,255,255,0.08)",
                    cursor: "pointer",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleAccount(acc.id)}
                      style={{ width: "17px", height: "17px", accentColor: "#10b981", cursor: "pointer" }}
                    />
                    <div>
                      <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                        <span style={{ fontWeight: "bold", color: "#f8fafc", fontSize: "0.95rem" }}>
                          {formatGlobalAcc(acc)}
                        </span>
                        <span
                          style={{
                            fontSize: "0.72rem",
                            fontWeight: "bold",
                            padding: "2px 8px",
                            borderRadius: "9999px",
                            background: acc.normalPostEnabled
                              ? "rgba(16, 185, 129, 0.18)"
                              : "rgba(148, 163, 184, 0.18)",
                            color: acc.normalPostEnabled ? "#34d399" : "#cbd5e1",
                            border: `1px solid ${
                              acc.normalPostEnabled
                                ? "rgba(16, 185, 129, 0.4)"
                                : "rgba(148, 163, 184, 0.3)"
                            }`,
                          }}
                        >
                          {acc.normalPostEnabled ? "自動投稿 ON" : "自動投稿 OFF"}
                        </span>
                      </div>
                      <div style={{ fontSize: "0.76rem", color: "#94a3b8", marginTop: "2px" }}>
                        現在API: {acc.postingApiProvider} ／ 順序: {acc.normalPostOrder} ／ 揺らぎ: ±{acc.normalPostFluctuation}分
                      </div>
                    </div>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                    {(acc.hasIndividualTwitterApisKey || acc.hasIndividualTwitterApiIoKey) && (
                      <span
                        style={{
                          fontSize: "0.72rem",
                          padding: "2px 8px",
                          borderRadius: "9999px",
                          background: "rgba(34, 197, 94, 0.15)",
                          color: "#86efac",
                          border: "1px solid rgba(34, 197, 94, 0.3)",
                        }}
                      >
                        個別キーあり
                      </span>
                    )}
                    <Link
                      href={`/dashboard/settings/${acc.id}`}
                      onClick={(e) => e.stopPropagation()}
                      style={{
                        fontSize: "0.78rem",
                        color: "#93c5fd",
                        textDecoration: "underline",
                      }}
                    >
                      個別設定 →
                    </Link>
                  </div>
                </label>
              );
            })}
          </div>
        )}

        <button
          type="button"
          disabled={!canOpenBulkConfirm || isApplyingBulk}
          onClick={() => {
            setApplyResult(null);
            setShowConfirmModal(true);
          }}
          style={{
            width: "100%",
            padding: "14px",
            fontSize: "1rem",
            fontWeight: "bold",
            borderRadius: "8px",
            border: "none",
            background:
              !canOpenBulkConfirm || isApplyingBulk
                ? "rgba(100, 116, 139, 0.35)"
                : "linear-gradient(135deg, #10b981, #059669)",
            color: !canOpenBulkConfirm || isApplyingBulk ? "#94a3b8" : "#fff",
            cursor: !canOpenBulkConfirm || isApplyingBulk ? "not-allowed" : "pointer",
          }}
        >
          選択したアカウントに適用
        </button>

        {!canOpenBulkConfirm && (
          <p style={{ margin: "8px 0 0 0", fontSize: "0.78rem", color: "#94a3b8", textAlign: "center" }}>
            ※「一括適用する設定」を1項目以上チェックし、「適用対象アカウント」を1件以上選択すると適用できます。
          </p>
        )}

        {/* Result Banner */}
        {applyResult && (
          <div
            style={{
              marginTop: "16px",
              padding: "14px",
              borderRadius: "8px",
              background: applyResult.success
                ? "rgba(34, 197, 94, 0.12)"
                : "rgba(239, 68, 68, 0.12)",
              border: `1px solid ${
                applyResult.success
                  ? "rgba(34, 197, 94, 0.35)"
                  : "rgba(239, 68, 68, 0.35)"
              }`,
              fontSize: "0.85rem",
              lineHeight: "1.6",
            }}
          >
            <div
              style={{
                fontWeight: "bold",
                color: applyResult.success ? "#86efac" : "#fca5a5",
                marginBottom: "6px",
              }}
            >
              {applyResult.success
                ? `✅ 一括適用が完了しました（対象: ${applyResult.totalCount}件 / 成功: ${applyResult.successCount}件 / 失敗: ${applyResult.failedCount}件）`
                : applyResult.successCount > 0
                ? `⚠️ 一部アカウントの適用に失敗しました（対象: ${applyResult.totalCount}件 / 成功: ${applyResult.successCount}件 / 失敗: ${applyResult.failedCount}件）`
                : `❌ 一括適用でエラーが発生しました（対象: ${applyResult.totalCount}件 / 成功: ${applyResult.successCount}件 / 失敗: ${applyResult.failedCount}件）`}
            </div>
            {(applyResult.cancelledJobsCount ?? 0) > 0 && (
              <div style={{ color: "#cbd5e1", fontSize: "0.8rem", marginBottom: "6px" }}>
                未着手の自動投稿予約ジョブ {applyResult.cancelledJobsCount}件 を安全にキャンセルしました。
              </div>
            )}
            {applyResult.error && (
              <div style={{ color: "#fca5a5", marginBottom: "6px" }}>
                {applyResult.error}
              </div>
            )}
            {applyResult.failedCount > 0 && applyResult.results.length > 0 && (
              <ul style={{ margin: "6px 0 0 18px", padding: 0, color: "#fca5a5" }}>
                {applyResult.results
                  .filter((r) => !r.success)
                  .map((r) => (
                    <li key={r.accountId}>
                      {formatGlobalAcc(r)}: {r.error || "更新失敗"}
                    </li>
                  ))}
              </ul>
            )}
          </div>
        )}
      </section>

      {/* =================================================================== */}
      {/* 一括適用前 確認モーダル                                              */}
      {/* =================================================================== */}
      {showConfirmModal && (
        <div
          role="dialog"
          aria-modal="true"
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0, 0, 0, 0.72)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "16px",
            zIndex: 1000,
          }}
        >
          <div
            style={{
              width: "100%",
              maxWidth: "540px",
              background: "#0f172a",
              border: "1px solid rgba(255,255,255,0.18)",
              borderRadius: "12px",
              padding: "22px",
              color: "#f8fafc",
              boxShadow: "0 20px 50px rgba(0,0,0,0.6)",
            }}
          >
            <h3 style={{ margin: "0 0 14px 0", fontSize: "1.1rem", fontWeight: "bold", color: "#f8fafc" }}>
              一括適用の内容を確認してください
            </h3>

            <div style={{ marginBottom: "14px", fontSize: "0.86rem" }}>
              <div style={{ color: "#94a3b8", marginBottom: "4px" }}>
                対象アカウント（{selectedAccountsList.length}件）:
              </div>
              <div
                style={{
                  background: "rgba(255,255,255,0.05)",
                  padding: "8px 12px",
                  borderRadius: "6px",
                  lineHeight: "1.6",
                }}
              >
                {selectedAccountsList.map((a) => formatGlobalAcc(a)).join("、")}
              </div>
            </div>

            <div style={{ marginBottom: "16px", fontSize: "0.86rem" }}>
              <div style={{ color: "#94a3b8", marginBottom: "4px" }}>
                変更する設定項目（{changedFieldCount}項目）と適用後の値:
              </div>
              <ul
                style={{
                  margin: 0,
                  padding: "8px 12px 8px 26px",
                  background: "rgba(255,255,255,0.05)",
                  borderRadius: "6px",
                  lineHeight: "1.7",
                }}
              >
                {bulkNormalPostMode !== "UNCHANGED" && (
                  <li>
                    自動投稿 一括ON／OFF:{" "}
                    <strong style={{ color: bulkNormalPostMode === "ON" ? "#34d399" : "#f87171" }}>
                      {bulkNormalPostMode === "ON"
                        ? "一括ON（自動投稿を有効化）"
                        : "一括OFF（自動投稿を停止）"}
                    </strong>
                  </li>
                )}
                {applyProvider && (
                  <li>
                    使用する投稿API: <strong>{PROVIDER_LABELS[bulkProvider]}</strong>
                  </li>
                )}
                {applyOrder && (
                  <li>
                    投稿順序: <strong>{ORDER_LABELS[bulkOrder]}</strong>
                  </li>
                )}
                {applyFluctuation && (
                  <li>
                    投稿時刻の揺らぎ: <strong>±{bulkFluctuation}分</strong>
                  </li>
                )}
              </ul>
            </div>

            {isApplyingExternalProvider && (
              <div
                style={{
                  marginBottom: "16px",
                  padding: "12px",
                  borderRadius: "8px",
                  background: "rgba(245, 158, 11, 0.14)",
                  border: "1px solid rgba(245, 158, 11, 0.45)",
                  color: "#fde68a",
                  fontSize: "0.84rem",
                  lineHeight: "1.55",
                  fontWeight: "bold",
                }}
              >
                ⚠️ TwitterAPIs／TwitterAPI.ioは現在、外部API実投稿が安全ガードにより停止されています。切り替えたアカウントの通常自動投稿が停止する可能性があります。
              </div>
            )}

            <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px" }}>
              <button
                type="button"
                disabled={isApplyingBulk}
                onClick={() => setShowConfirmModal(false)}
                style={{
                  padding: "10px 18px",
                  borderRadius: "8px",
                  background: "rgba(255,255,255,0.1)",
                  color: "#e2e8f0",
                  border: "1px solid rgba(255,255,255,0.2)",
                  fontSize: "0.9rem",
                  cursor: isApplyingBulk ? "not-allowed" : "pointer",
                }}
              >
                キャンセル
              </button>
              <button
                type="button"
                disabled={isApplyingBulk}
                onClick={handleExecuteBulkApply}
                style={{
                  padding: "10px 18px",
                  borderRadius: "8px",
                  background: isApplyingBulk
                    ? "rgba(100, 116, 139, 0.4)"
                    : "linear-gradient(135deg, #10b981, #059669)",
                  color: "#fff",
                  border: "none",
                  fontSize: "0.9rem",
                  fontWeight: "bold",
                  cursor: isApplyingBulk ? "not-allowed" : "pointer",
                }}
              >
                {isApplyingBulk ? "適用中..." : "この内容で一括適用"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
