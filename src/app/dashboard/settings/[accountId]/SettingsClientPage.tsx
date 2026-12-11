"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import ScheduleSettingsPanel from "./ScheduleSettingsPanel";
import TwitterApisKowaiTestPanel from "./TwitterApisKowaiTestPanel";

type SettingsClientPageProps = {
  account: any;
  accountId: string;
  stockSummary?: {
    unposted: number;
    total: number;
  };
};

export default function SettingsClientPage({
  account,
  accountId,
  stockSummary = { unposted: 0, total: 0 },
}: SettingsClientPageProps) {
  const router = useRouter();
  const [isLoading, setIsLoading] = useState(false);
  const [saveSuccessMessage, setSaveSuccessMessage] = useState<string | null>(null);

  // Core Account States
  const [isActive, setIsActive] = useState(account?.isActive ?? true);
  const [dailyApiLimit, setDailyApiLimit] = useState(account?.dailyApiLimit?.toString() || "45");
  const [lineNotifyToken, setLineNotifyToken] = useState(account?.lineNotifyToken || "");

  // API Provider Selection (Phase 8-24: Official X API vs TwitterAPIs vs TwitterAPI.io)
  const [postingApiProvider, setPostingApiProvider] = useState<"OFFICIAL" | "TWITTER_APIS" | "TWITTERAPI_IO">(
    (account?.postingApiProvider as any) || "OFFICIAL"
  );
  const [hasSavedTwitterApisKey, setHasSavedTwitterApisKey] = useState<boolean>(
    Boolean(account?.twitterApisApiKey)
  );
  const [hasSavedTwitterApiIoKey, setHasSavedTwitterApiIoKey] = useState<boolean>(
    Boolean((account as any)?.twitterApiIoApiKey)
  );
  const [hasGlobalTwitterApisKey, setHasGlobalTwitterApisKey] = useState<boolean>(
    Boolean((account as any)?.hasGlobalTwitterApisKey)
  );
  const [hasGlobalTwitterApiIoKey, setHasGlobalTwitterApiIoKey] = useState<boolean>(
    Boolean((account as any)?.hasGlobalTwitterApiIoKey)
  );
  // Holds only unsaved new API key input (never stores "configured" placeholder)
  const [twitterApisApiKey, setTwitterApisApiKey] = useState<string>("");
  const [twitterApiIoApiKey, setTwitterApiIoApiKey] = useState<string>("");
  const [connectionTestMsg, setConnectionTestMsg] = useState<string | null>(null);
  const [apiKeySavedNotice, setApiKeySavedNotice] = useState<string | null>(null);
  const [isVerifyingApi, setIsVerifyingApi] = useState(false);

  // Monthly 3-item usage metrics (Phase 8-21)
  const [monthlyStats, setMonthlyStats] = useState<{
    successCount: number;
    failedCount: number;
    estimatedCost: string;
    provider?: string;
  }>(account?.monthlyStats || {
    successCount: 0,
    failedCount: 0,
    estimatedCost: "公式BYOK（X社直接請求）",
  });

  // Optional: Auto-reply / Affiliate states
  const [autoReplyEnabled, setAutoReplyEnabled] = useState(Boolean(account?.autoReplyEnabled));
  const [replyTemplate, setReplyTemplate] = useState(account?.replyTemplate || "");
  const [replyThreshold, setReplyThreshold] = useState(account?.replyThreshold?.toString() || "1000");
  const [selfReplyMode, setSelfReplyMode] = useState(account?.selfReplyMode || "NOTIFY_ONLY");
  const [replyMediaUrl, setReplyMediaUrl] = useState(account?.replyMediaUrl || "");

  // Legacy / Paused Features: Preserved in state for DB integrity and future reactivation
  const [postIntervalMin, setPostIntervalMin] = useState(account?.postIntervalMin?.toString() || "60");
  const [postIntervalMax, setPostIntervalMax] = useState(account?.postIntervalMax?.toString() || "120");
  const [postStartHour, setPostStartHour] = useState(account?.postStartHour?.toString() || "9");
  const [postEndHour, setPostEndHour] = useState(account?.postEndHour?.toString() || "23");
  const [proxyUrl, setProxyUrl] = useState(account?.proxyUrl || "");
  const [qrtCommentMode, setQrtCommentMode] = useState(account?.qrtCommentMode || "AI");
  const [qrtPostOrder, setQrtPostOrder] = useState(account?.qrtPostOrder || "RANDOM");

  // States for 1-off manual test post
  const [testPostText, setTestPostText] = useState("X-Driver 接続テスト");
  const [testQuoteTweetId, setTestQuoteTweetId] = useState("");
  const [testApprovalToken, setTestApprovalToken] = useState("");
  const [isTestPosting, setIsTestPosting] = useState(false);
  const [testPostStatus, setTestPostStatus] = useState<"idle" | "posting" | "success" | "unknown" | "error">("idle");
  const [testPostResult, setTestPostResult] = useState<{ tweetId?: string; tweetUrl?: string; message?: string; isQuote?: boolean; estimatedCostUsd?: number }>({});

  const isWithUrl = /https?:\/\//i.test(testPostText);
  const currentCostEstimate = testQuoteTweetId.trim()
    ? "$0.015 (引用投稿・保留中)"
    : isWithUrl
    ? "$0.200 (URL付通常投稿・概算)"
    : "$0.015 (通常投稿・概算)";

  // Optional client-side sync if account updates
  useEffect(() => {
    if (!accountId) return;
    setTwitterApisApiKey("");
    setTwitterApiIoApiKey("");
    setConnectionTestMsg(null);
    setApiKeySavedNotice(null);
    setSaveSuccessMessage(null);
    fetch(`/api/accounts/${accountId}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && !data.error) {
          setIsActive(data.isActive ?? true);
          setDailyApiLimit(data.dailyApiLimit?.toString() || "45");
          setLineNotifyToken(data.lineNotifyToken || "");
          setAutoReplyEnabled(Boolean(data.autoReplyEnabled));
          setReplyTemplate(data.replyTemplate || "");
          setReplyThreshold(data.replyThreshold?.toString() || "1000");
          setSelfReplyMode(data.selfReplyMode || "NOTIFY_ONLY");
          setReplyMediaUrl(data.replyMediaUrl || "");
          setPostIntervalMin(data.postIntervalMin?.toString() || "60");
          setPostIntervalMax(data.postIntervalMax?.toString() || "120");
          setPostStartHour(data.postStartHour?.toString() || "9");
          setPostEndHour(data.postEndHour?.toString() || "23");
          setProxyUrl(data.proxyUrl || "");
          setQrtCommentMode(data.qrtCommentMode || "AI");
          setQrtPostOrder(data.qrtPostOrder || "RANDOM");
          if (data.postingApiProvider) setPostingApiProvider(data.postingApiProvider);
          setHasSavedTwitterApisKey(Boolean(data.twitterApisApiKey));
          setHasSavedTwitterApiIoKey(Boolean(data.twitterApiIoApiKey));
          if (data.hasGlobalTwitterApisKey !== undefined) {
            setHasGlobalTwitterApisKey(Boolean(data.hasGlobalTwitterApisKey));
          }
          if (data.hasGlobalTwitterApiIoKey !== undefined) {
            setHasGlobalTwitterApiIoKey(Boolean(data.hasGlobalTwitterApiIoKey));
          }
          if (data.monthlyStats) setMonthlyStats(data.monthlyStats);
        }
      })
      .catch((err) => console.error(err));
  }, [accountId]);

  const handleTestPost = async () => {
    if (!testPostText.trim()) {
      alert("投稿本文を入力してください。");
      return;
    }
    if (testPostText.trim().length > 280) {
      alert("投稿本文は280文字以内で入力してください。");
      return;
    }

    if (testQuoteTweetId.trim()) {
      alert("現在、自動引用および引用投稿は保留されています。引用ツイートIDを空欄にして通常投稿テストを行ってください。");
      return;
    }

    const confirmed = window.confirm(
      `Xへ実際に1件だけテスト投稿します。よろしいですか？\n\n` +
      `種別: 【通常テキスト投稿】\n` +
      `想定コスト: ${currentCostEstimate}\n\n` +
      `投稿本文:\n${testPostText.trim()}`
    );
    if (!confirmed) return;

    setIsTestPosting(true);
    setTestPostStatus("posting");
    setTestPostResult({});

    const idempotencyKey = `test_${accountId}_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

    try {
      const res = await fetch(`/api/accounts/${accountId}/test-post`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: testPostText.trim(),
          approvalToken: testApprovalToken.trim() || undefined,
          idempotencyKey,
        }),
      });

      const data = await res.json();
      if (res.ok && data.success) {
        setTestPostStatus("success");
        setTestPostResult({
          tweetId: data.tweetId,
          tweetUrl: data.tweetUrl,
          message: "✓ X通常投稿テスト成功",
          isQuote: false,
          estimatedCostUsd: data.estimatedCostUsd,
        });
      } else if (data.outcomeStatus === "UNKNOWN") {
        setTestPostStatus("unknown");
        setTestPostResult({
          message: "⚠️ 状態不明（API応答なし/タイムアウト）",
          tweetUrl: undefined,
          estimatedCostUsd: data.estimatedCostUsd,
        });
      } else {
        setTestPostStatus("error");
        setTestPostResult({
          message: data.errorMessage || "テスト投稿に失敗しました。",
          estimatedCostUsd: data.estimatedCostUsd,
        });
      }
    } catch (err) {
      setTestPostStatus("error");
      setTestPostResult({
        message: "通信エラーが発生しました。",
      });
    } finally {
      setIsTestPosting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setSaveSuccessMessage(null);
    setApiKeySavedNotice(null);

    const trimmedTwitterApisKey = twitterApisApiKey.trim();
    const trimmedTwitterApiIoKey = twitterApiIoApiKey.trim();
    const didSubmitNewApiKey = trimmedTwitterApisKey.length > 0 || trimmedTwitterApiIoKey.length > 0;

    try {
      const res = await fetch(`/api/accounts/${accountId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          isActive,
          dailyApiLimit,
          lineNotifyToken,
          postingApiProvider,
          twitterApisApiKey: trimmedTwitterApisKey
            ? trimmedTwitterApisKey
            : hasSavedTwitterApisKey
            ? "configured"
            : undefined,
          twitterApiIoApiKey: trimmedTwitterApiIoKey
            ? trimmedTwitterApiIoKey
            : hasSavedTwitterApiIoKey
            ? "configured"
            : undefined,
          // Preserved fields to protect existing DB values
          autoReplyEnabled,
          replyTemplate,
          replyThreshold,
          selfReplyMode,
          replyMediaUrl,
          postIntervalMin,
          postIntervalMax,
          postStartHour,
          postEndHour,
          proxyUrl,
          qrtCommentMode,
          qrtPostOrder,
        }),
      });

      if (res.ok) {
        const savedData = await res.json().catch(() => null);
        if (savedData && !savedData.error) {
          setHasSavedTwitterApisKey(Boolean(savedData.twitterApisApiKey));
          setHasSavedTwitterApiIoKey(Boolean(savedData.twitterApiIoApiKey));
        } else if (didSubmitNewApiKey) {
          if (trimmedTwitterApisKey) setHasSavedTwitterApisKey(true);
          if (trimmedTwitterApiIoKey) setHasSavedTwitterApiIoKey(true);
        }
        setTwitterApisApiKey("");
        setTwitterApiIoApiKey("");

        if (didSubmitNewApiKey) {
          setSaveSuccessMessage("✓ APIキーを保存しました");
          setApiKeySavedNotice("✅ APIキーを保存しました");
          setConnectionTestMsg(null);
        } else {
          setSaveSuccessMessage("✓ アカウント基本設定を保存しました");
        }
        router.refresh();
      } else {
        alert("設定の保存に失敗しました");
      }
    } catch (error) {
      console.error(error);
      alert("エラーが発生しました");
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <>
      {/* 1. 投稿ストック・予約運行 サマリーカード */}
      <div
        className="glass-panel"
        style={{
          marginBottom: "20px",
          background: "linear-gradient(135deg, rgba(30, 41, 59, 0.7), rgba(15, 23, 42, 0.7))",
          border: "1px solid rgba(59, 130, 246, 0.3)",
          padding: "20px",
          borderRadius: "12px",
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "12px", marginBottom: "12px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <span style={{ fontSize: "1.3rem" }}>📝</span>
            <div>
              <div style={{ fontSize: "0.85rem", color: "#94a3b8" }}>自動投稿ストック残数</div>
              <div style={{ fontSize: "1.4rem", fontWeight: "bold", color: "#f8fafc" }}>
                {stockSummary.unposted} <span style={{ fontSize: "0.9rem", color: "#94a3b8", fontWeight: "normal" }}>件 （全 {stockSummary.total} 件）</span>
              </div>
            </div>
          </div>

          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            <Link
              href={`/dashboard/accounts/${accountId}/stock`}
              className="btn"
              style={{
                background: "rgba(16, 185, 129, 0.15)",
                color: "#34d399",
                border: "1px solid rgba(16, 185, 129, 0.3)",
                padding: "8px 14px",
                borderRadius: "6px",
                fontSize: "0.85rem",
                fontWeight: "bold",
                textDecoration: "none",
              }}
            >
              ＋ ストック追加・CSVインポート
            </Link>
            <Link
              href={`/dashboard/accounts/${accountId}/queue`}
              className="btn"
              style={{
                background: "rgba(245, 158, 11, 0.15)",
                color: "#fbbf24",
                border: "1px solid rgba(245, 158, 11, 0.3)",
                padding: "8px 14px",
                borderRadius: "6px",
                fontSize: "0.85rem",
                fontWeight: "bold",
                textDecoration: "none",
              }}
            >
              🚀 予約Job確認・キュー運行
            </Link>
            <Link
              href={`/dashboard/accounts/${accountId}/logs`}
              className="btn"
              style={{
                background: "rgba(148, 163, 184, 0.15)",
                color: "#cbd5e1",
                border: "1px solid rgba(148, 163, 184, 0.3)",
                padding: "8px 14px",
                borderRadius: "6px",
                fontSize: "0.85rem",
                textDecoration: "none",
              }}
            >
              📋 投稿履歴ログ
            </Link>
          </div>
        </div>
        <p style={{ fontSize: "0.8rem", color: "#64748b", margin: 0 }}>
          ※CSV取り込み時に設定したスレッド返信（返信1〜3）は、自動投稿時に自動的にツリー形式で連続投稿されます。
        </p>
      </div>

      {/* 2. 【主要機能】統合スケジュール管理パネル (24時間グリッド・JST基準・自動投稿ON/OFF・揺らぎ) */}
      <ScheduleSettingsPanel accountId={accountId} />

      {/* 3. アカウント基本稼働・安全性設定フォーム */}
      <div className="glass-panel" style={{ marginBottom: "24px" }}>
        <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: "1px solid rgba(255,255,255,0.08)", paddingBottom: "12px" }}>
            <h3 style={{ margin: 0, fontSize: "1.1rem", color: "#60a5fa", display: "flex", alignItems: "center", gap: "8px" }}>
              🛡️ アカウント基本稼働 ＆ API安全ガード
            </h3>
            {saveSuccessMessage && (
              <span style={{ fontSize: "0.85rem", color: "#34d399", fontWeight: "bold" }}>
                {saveSuccessMessage}
              </span>
            )}
          </div>

          {/* アカウント稼働状態 */}
          <div style={{ background: "rgba(0,0,0,0.2)", padding: "16px", borderRadius: "8px" }}>
            <label style={{ display: "block", marginBottom: "8px", fontSize: "0.9rem", fontWeight: "bold", color: "#e2e8f0" }}>
              アカウント全体の稼働状態
            </label>
            <button
              type="button"
              onClick={() => setIsActive(!isActive)}
              style={{
                width: "100%",
                padding: "12px",
                borderRadius: "6px",
                border: "none",
                background: isActive ? "rgba(16, 185, 129, 0.2)" : "rgba(239, 68, 68, 0.2)",
                color: isActive ? "#34d399" : "#f87171",
                fontWeight: "bold",
                fontSize: "1rem",
                cursor: "pointer",
                transition: "all 0.2s",
              }}
            >
              {isActive ? "● アカウント稼働中 (ACTIVE)" : "○ アカウント停止中 (STOPPED)"}
            </button>
            <p style={{ fontSize: "0.8rem", color: "var(--text-muted)", marginTop: "6px" }}>
              停止中は、日次スケジュールCronや自動投稿Workerの対象から安全に除外されます。
            </p>
          </div>

          {/* 使用する投稿API（Phase 8-21: X公式API / TwitterAPIs） */}
          <div style={{ background: "rgba(0,0,0,0.2)", padding: "16px", borderRadius: "8px", border: "1px solid rgba(255,255,255,0.08)" }}>
            <label style={{ display: "block", marginBottom: "12px", fontSize: "0.95rem", fontWeight: "bold", color: "#e2e8f0" }}>
              使用する投稿API
            </label>

            <div style={{ display: "flex", gap: "20px", flexWrap: "wrap", marginBottom: "14px" }}>
              <label style={{ display: "inline-flex", alignItems: "center", gap: "8px", cursor: "pointer", color: "#f8fafc", fontSize: "0.9rem" }}>
                <input
                  type="radio"
                  name="postingApiProvider"
                  value="OFFICIAL"
                  checked={postingApiProvider === "OFFICIAL"}
                  onChange={() => {
                    setPostingApiProvider("OFFICIAL");
                    setConnectionTestMsg(null);
                    setApiKeySavedNotice(null);
                  }}
                  style={{ accentColor: "#3b82f6", width: "16px", height: "16px", cursor: "pointer" }}
                />
                <span style={{ fontWeight: postingApiProvider === "OFFICIAL" ? "bold" : "normal" }}>
                  X公式API（標準・BYOK）
                </span>
              </label>

              <label style={{ display: "inline-flex", alignItems: "center", gap: "8px", cursor: "pointer", color: "#f8fafc", fontSize: "0.9rem" }}>
                <input
                  type="radio"
                  name="postingApiProvider"
                  value="TWITTER_APIS"
                  checked={postingApiProvider === "TWITTER_APIS"}
                  onChange={() => {
                    setPostingApiProvider("TWITTER_APIS");
                    setConnectionTestMsg(null);
                    setApiKeySavedNotice(null);
                  }}
                  style={{ accentColor: "#3b82f6", width: "16px", height: "16px", cursor: "pointer" }}
                />
                <span style={{ fontWeight: postingApiProvider === "TWITTER_APIS" ? "bold" : "normal" }}>
                  TwitterAPIs（外部API・$0.0016/投稿）
                </span>
              </label>

              <label style={{ display: "inline-flex", alignItems: "center", gap: "8px", cursor: "pointer", color: "#f8fafc", fontSize: "0.9rem" }}>
                <input
                  type="radio"
                  name="postingApiProvider"
                  value="TWITTERAPI_IO"
                  checked={postingApiProvider === "TWITTERAPI_IO"}
                  onChange={() => {
                    setPostingApiProvider("TWITTERAPI_IO");
                    setConnectionTestMsg(null);
                    setApiKeySavedNotice(null);
                  }}
                  style={{ accentColor: "#3b82f6", width: "16px", height: "16px", cursor: "pointer" }}
                />
                <span style={{ fontWeight: postingApiProvider === "TWITTERAPI_IO" ? "bold" : "normal" }}>
                  TwitterAPI.io（外部API・$0.0020/投稿）
                </span>
              </label>
            </div>

            {/* アカウント別 3項目ステータス表示（APIキー接続状態 / 投稿認証状態 / 自動投稿利用可否） */}
            {(() => {
              const hasOfficialByok = Boolean(
                account?.apiKey && account?.apiSecret && account?.accessToken && account?.accessSecret
              );
              const apiKeyStateLabel =
                postingApiProvider === "OFFICIAL"
                  ? hasOfficialByok
                    ? "公式BYOK設定済み"
                    : "公式BYOK未設定"
                  : postingApiProvider === "TWITTER_APIS"
                  ? hasSavedTwitterApisKey
                    ? "個別APIキー登録済み"
                    : hasGlobalTwitterApisKey
                    ? "共通APIキー利用中（再入力不要）"
                    : "APIキー未登録"
                  : hasSavedTwitterApiIoKey
                  ? "個別APIキー登録済み"
                  : hasGlobalTwitterApiIoKey
                  ? "共通APIキー利用中（再入力不要）"
                  : "APIキー未登録";

              const writeAuthStateLabel =
                postingApiProvider === "OFFICIAL"
                  ? hasOfficialByok
                    ? "公式OAuth（BYOK）認証済み"
                    : "未設定（公式認証キー不足）"
                  : postingApiProvider === "TWITTER_APIS"
                  ? "未認証（公式OAuth非対応・Cookie方式のためガード中）"
                  : "未認証（公式OAuth非対応・Cookie＋プロキシ方式のためガード中）";

              const canAutoPostNow = postingApiProvider === "OFFICIAL" && hasOfficialByok;
              const autoPostLabel =
                postingApiProvider === "OFFICIAL"
                  ? hasOfficialByok
                    ? "✅ 自動投稿利用可能（X公式API）"
                    : "⚠️ 自動投稿不可（公式BYOKキー未設定）"
                  : "🚫 自動投稿利用不可（実投稿未対応・安全ガード中）";

              return (
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
                    gap: "8px",
                    marginBottom: "12px",
                    padding: "10px 12px",
                    borderRadius: "6px",
                    background: "rgba(255, 255, 255, 0.03)",
                    border: "1px solid rgba(255, 255, 255, 0.08)",
                    fontSize: "0.78rem",
                    lineHeight: "1.45",
                  }}
                >
                  <div>
                    <div style={{ color: "#94a3b8", fontSize: "0.72rem" }}>APIキー接続状態</div>
                    <div style={{ color: "#e2e8f0", fontWeight: "bold", marginTop: "2px" }}>
                      {apiKeyStateLabel}
                    </div>
                  </div>
                  <div>
                    <div style={{ color: "#94a3b8", fontSize: "0.72rem" }}>投稿認証状態</div>
                    <div
                      style={{
                        color: canAutoPostNow ? "#86efac" : "#fde047",
                        fontWeight: "bold",
                        marginTop: "2px",
                      }}
                    >
                      {writeAuthStateLabel}
                    </div>
                  </div>
                  <div>
                    <div style={{ color: "#94a3b8", fontSize: "0.72rem" }}>自動投稿利用可否</div>
                    <div
                      style={{
                        color: canAutoPostNow ? "#34d399" : "#f87171",
                        fontWeight: "bold",
                        marginTop: "2px",
                      }}
                    >
                      {autoPostLabel}
                    </div>
                  </div>
                </div>
              );
            })()}

            {postingApiProvider === "OFFICIAL" ? (
              <div style={{ fontSize: "0.82rem", color: "#94a3b8", lineHeight: "1.5", background: "rgba(59, 130, 246, 0.08)", padding: "10px 14px", borderRadius: "6px", border: "1px solid rgba(59, 130, 246, 0.2)" }}>
                ✅ 既存のX Developer Portal認証情報（API Key / Access Token）を使用します。
              </div>
            ) : postingApiProvider === "TWITTER_APIS" ? (
              <div style={{ display: "flex", flexDirection: "column", gap: "12px", marginTop: "10px" }}>
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "6px", flexWrap: "wrap" }}>
                    <label style={{ fontSize: "0.85rem", color: "#e2e8f0" }}>
                      TwitterAPIs APIキー（個別設定）
                    </label>
                    <span
                      style={{
                        fontSize: "0.72rem",
                        fontWeight: "bold",
                        padding: "2px 8px",
                        borderRadius: "9999px",
                        background: hasSavedTwitterApisKey
                          ? "rgba(34, 197, 94, 0.18)"
                          : hasGlobalTwitterApisKey
                          ? "rgba(59, 130, 246, 0.18)"
                          : "rgba(148, 163, 184, 0.18)",
                        color: hasSavedTwitterApisKey
                          ? "#86efac"
                          : hasGlobalTwitterApisKey
                          ? "#93c5fd"
                          : "#cbd5e1",
                        border: `1px solid ${
                          hasSavedTwitterApisKey
                            ? "rgba(34, 197, 94, 0.35)"
                            : hasGlobalTwitterApisKey
                            ? "rgba(59, 130, 246, 0.35)"
                            : "rgba(148, 163, 184, 0.3)"
                        }`,
                      }}
                    >
                      {hasSavedTwitterApisKey
                        ? "個別APIキーを使用"
                        : hasGlobalTwitterApisKey
                        ? "共通APIキーを使用"
                        : "APIキー未登録"}
                    </span>
                    <span
                      style={{
                        fontSize: "0.72rem",
                        padding: "2px 8px",
                        borderRadius: "9999px",
                        background: hasSavedTwitterApisKey ? "rgba(34, 197, 94, 0.1)" : "rgba(148, 163, 184, 0.1)",
                        color: hasSavedTwitterApisKey ? "#86efac" : "#94a3b8",
                        border: `1px solid ${hasSavedTwitterApisKey ? "rgba(34, 197, 94, 0.25)" : "rgba(148, 163, 184, 0.2)"}`,
                      }}
                    >
                      個別キー: {hasSavedTwitterApisKey ? "登録済み" : "未設定"}
                    </span>
                    {twitterApisApiKey.trim().length > 0 && (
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
                  <input
                    type="password"
                    value={twitterApisApiKey}
                    onChange={(e) => {
                      setTwitterApisApiKey(e.target.value);
                      setConnectionTestMsg(null);
                      setApiKeySavedNotice(null);
                    }}
                    placeholder={
                      hasSavedTwitterApisKey
                        ? "個別APIキー登録済み（変更する場合のみ新しいAPIキーを入力）"
                        : hasGlobalTwitterApisKey
                        ? "共通APIキーを利用中（このアカウント専用に上書きする場合のみ入力）"
                        : "TwitterAPIs API Key を入力（または一括設定で共通キーを登録）"
                    }
                    style={{ width: "100%", padding: "10px", borderRadius: "6px", background: "rgba(255,255,255,0.08)", color: "white", border: "1px solid rgba(255,255,255,0.15)", fontSize: "0.9rem" }}
                  />
                </div>

                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "10px" }}>
                  <div style={{ fontSize: "0.82rem" }}>
                    <span style={{ color: "var(--text-muted)" }}>接続状態: </span>
                    <span style={{ color: "#ef4444", fontWeight: "bold" }}>🚫 投稿利用不可（Write Session未認証・安全ガード中）</span>
                  </div>

                  <button
                    type="button"
                    disabled={isVerifyingApi}
                    onClick={async () => {
                      const hasUnsavedInput = twitterApisApiKey.trim().length > 0;
                      if (!hasUnsavedInput && !hasSavedTwitterApisKey && !hasGlobalTwitterApisKey) {
                        setConnectionTestMsg("⚠️ APIキー未登録です。個別キーを入力するか、一括設定で共通キーを登録してください。");
                        return;
                      }
                      setIsVerifyingApi(true);
                      setApiKeySavedNotice(null);
                      setConnectionTestMsg("TwitterAPIs サーバーへ接続確認中...");
                      try {
                        const res = await fetch(`/api/accounts/${accountId}`, {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            action: "verify_twitter_apis",
                            apiKey: hasUnsavedInput ? twitterApisApiKey.trim() : "configured",
                          }),
                        });
                        const data = await res.json();
                        if (data.valid && hasUnsavedInput) {
                          setConnectionTestMsg(
                            `✅ 接続確認成功。APIキーを記録するには『設定を保存』を押してください\n${data.message || ""}`.trim()
                          );
                        } else {
                          setConnectionTestMsg(data.message || (data.valid ? "✅ APIキー疎通確認に成功しました。" : "❌ 認証に失敗しました。"));
                        }
                      } catch (err: any) {
                        setConnectionTestMsg(`❌ 通信エラー: ${err?.message || "接続できませんでした"}`);
                      } finally {
                        setIsVerifyingApi(false);
                      }
                    }}
                    style={{
                      padding: "6px 14px",
                      borderRadius: "6px",
                      background: isVerifyingApi ? "rgba(255, 255, 255, 0.05)" : "rgba(255, 255, 255, 0.1)",
                      color: isVerifyingApi ? "#94a3b8" : "#e2e8f0",
                      border: "1px solid rgba(255, 255, 255, 0.2)",
                      fontSize: "0.82rem",
                      cursor: isVerifyingApi ? "not-allowed" : "pointer",
                    }}
                  >
                    {isVerifyingApi ? "確認中..." : "接続確認"}
                  </button>
                </div>

                {apiKeySavedNotice && (
                  <div style={{ fontSize: "0.82rem", fontWeight: "bold", color: "#86efac", background: "rgba(34, 197, 94, 0.15)", padding: "8px 12px", borderRadius: "6px", border: "1px solid rgba(34, 197, 94, 0.35)", lineHeight: "1.5" }}>
                    {apiKeySavedNotice}
                  </div>
                )}

                {connectionTestMsg && (
                  <div style={{ fontSize: "0.8rem", whiteSpace: "pre-line", color: connectionTestMsg.includes("✅") ? "#86efac" : connectionTestMsg.includes("⚠️") ? "#fde047" : "#fca5a5", background: connectionTestMsg.includes("✅") ? "rgba(34, 197, 94, 0.1)" : connectionTestMsg.includes("⚠️") ? "rgba(234, 179, 8, 0.1)" : "rgba(239, 68, 68, 0.1)", padding: "8px 12px", borderRadius: "6px", border: `1px solid ${connectionTestMsg.includes("✅") ? "rgba(34, 197, 94, 0.25)" : connectionTestMsg.includes("⚠️") ? "rgba(234, 179, 8, 0.25)" : "rgba(239, 68, 68, 0.25)"}`, lineHeight: "1.5" }}>
                    {connectionTestMsg}
                  </div>
                )}

                <div style={{ fontSize: "0.78rem", color: "#cbd5e1", lineHeight: "1.5", background: "rgba(245, 158, 11, 0.08)", padding: "10px 14px", borderRadius: "6px", border: "1px solid rgba(245, 158, 11, 0.25)" }}>
                  ⚠️ <strong>【安全・規約上の重要告知】</strong><br />
                  TwitterAPIs等の非公式APIは、XのログインCookie等のセッション情報を第三者へ預託する方式を採用しています。アカウント乗っ取りおよびX利用規約違反によるアカウント凍結リスクを防ぐため、認証情報の暗号化分離基準が確立されるまで、実投稿機能は未有効化（安全待機）となっています。
                </div>
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: "12px", marginTop: "10px" }}>
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "6px", flexWrap: "wrap" }}>
                    <label style={{ fontSize: "0.85rem", color: "#e2e8f0" }}>
                      TwitterAPI.io APIキー（個別設定）
                    </label>
                    <span
                      style={{
                        fontSize: "0.72rem",
                        fontWeight: "bold",
                        padding: "2px 8px",
                        borderRadius: "9999px",
                        background: hasSavedTwitterApiIoKey
                          ? "rgba(34, 197, 94, 0.18)"
                          : hasGlobalTwitterApiIoKey
                          ? "rgba(59, 130, 246, 0.18)"
                          : "rgba(148, 163, 184, 0.18)",
                        color: hasSavedTwitterApiIoKey
                          ? "#86efac"
                          : hasGlobalTwitterApiIoKey
                          ? "#93c5fd"
                          : "#cbd5e1",
                        border: `1px solid ${
                          hasSavedTwitterApiIoKey
                            ? "rgba(34, 197, 94, 0.35)"
                            : hasGlobalTwitterApiIoKey
                            ? "rgba(59, 130, 246, 0.35)"
                            : "rgba(148, 163, 184, 0.3)"
                        }`,
                      }}
                    >
                      {hasSavedTwitterApiIoKey
                        ? "個別APIキーを使用"
                        : hasGlobalTwitterApiIoKey
                        ? "共通APIキーを使用"
                        : "APIキー未登録"}
                    </span>
                    <span
                      style={{
                        fontSize: "0.72rem",
                        padding: "2px 8px",
                        borderRadius: "9999px",
                        background: hasSavedTwitterApiIoKey ? "rgba(34, 197, 94, 0.1)" : "rgba(148, 163, 184, 0.1)",
                        color: hasSavedTwitterApiIoKey ? "#86efac" : "#94a3b8",
                        border: `1px solid ${hasSavedTwitterApiIoKey ? "rgba(34, 197, 94, 0.25)" : "rgba(148, 163, 184, 0.2)"}`,
                      }}
                    >
                      個別キー: {hasSavedTwitterApiIoKey ? "登録済み" : "未設定"}
                    </span>
                    {twitterApiIoApiKey.trim().length > 0 && (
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
                  <input
                    type="password"
                    value={twitterApiIoApiKey}
                    onChange={(e) => {
                      setTwitterApiIoApiKey(e.target.value);
                      setConnectionTestMsg(null);
                      setApiKeySavedNotice(null);
                    }}
                    placeholder={
                      hasSavedTwitterApiIoKey
                        ? "個別APIキー登録済み（変更する場合のみ新しいAPIキーを入力）"
                        : hasGlobalTwitterApiIoKey
                        ? "共通APIキーを利用中（このアカウント専用に上書きする場合のみ入力）"
                        : "TwitterAPI.io API Key を入力（または一括設定で共通キーを登録）"
                    }
                    style={{ width: "100%", padding: "10px", borderRadius: "6px", background: "rgba(255,255,255,0.08)", color: "white", border: "1px solid rgba(255,255,255,0.15)", fontSize: "0.9rem" }}
                  />
                </div>

                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "10px" }}>
                  <div style={{ fontSize: "0.82rem" }}>
                    <span style={{ color: "var(--text-muted)" }}>接続状態: </span>
                    <span style={{ color: "#ef4444", fontWeight: "bold" }}>🚫 投稿利用不可（Write Session未認証・安全ガード中）</span>
                  </div>

                  <button
                    type="button"
                    disabled={isVerifyingApi}
                    onClick={async () => {
                      const hasUnsavedInput = twitterApiIoApiKey.trim().length > 0;
                      if (!hasUnsavedInput && !hasSavedTwitterApiIoKey && !hasGlobalTwitterApiIoKey) {
                        setConnectionTestMsg("⚠️ APIキー未登録です。個別キーを入力するか、一括設定で共通キーを登録してください。");
                        return;
                      }
                      setIsVerifyingApi(true);
                      setApiKeySavedNotice(null);
                      setConnectionTestMsg("TwitterAPI.io サーバーへ接続確認中...");
                      try {
                        const res = await fetch(`/api/accounts/${accountId}`, {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            action: "verify_twitterapi_io",
                            apiKey: hasUnsavedInput ? twitterApiIoApiKey.trim() : "configured",
                          }),
                        });
                        const data = await res.json();
                        if (data.valid && hasUnsavedInput) {
                          setConnectionTestMsg(
                            `✅ 接続確認成功。APIキーを記録するには『設定を保存』を押してください\n${data.message || ""}`.trim()
                          );
                        } else {
                          setConnectionTestMsg(data.message || (data.valid ? "✅ APIキー疎通確認に成功しました。" : "❌ 認証に失敗しました。"));
                        }
                      } catch (err: any) {
                        setConnectionTestMsg(`❌ 通信エラー: ${err?.message || "接続できませんでした"}`);
                      } finally {
                        setIsVerifyingApi(false);
                      }
                    }}
                    style={{
                      padding: "6px 14px",
                      borderRadius: "6px",
                      background: isVerifyingApi ? "rgba(255, 255, 255, 0.05)" : "rgba(255, 255, 255, 0.1)",
                      color: isVerifyingApi ? "#94a3b8" : "#e2e8f0",
                      border: "1px solid rgba(255, 255, 255, 0.2)",
                      fontSize: "0.82rem",
                      cursor: isVerifyingApi ? "not-allowed" : "pointer",
                    }}
                  >
                    {isVerifyingApi ? "確認中..." : "接続確認"}
                  </button>
                </div>

                {apiKeySavedNotice && (
                  <div style={{ fontSize: "0.82rem", fontWeight: "bold", color: "#86efac", background: "rgba(34, 197, 94, 0.15)", padding: "8px 12px", borderRadius: "6px", border: "1px solid rgba(34, 197, 94, 0.35)", lineHeight: "1.5" }}>
                    {apiKeySavedNotice}
                  </div>
                )}

                {connectionTestMsg && (
                  <div style={{ fontSize: "0.8rem", whiteSpace: "pre-line", color: connectionTestMsg.includes("✅") ? "#86efac" : connectionTestMsg.includes("⚠️") ? "#fde047" : "#fca5a5", background: connectionTestMsg.includes("✅") ? "rgba(34, 197, 94, 0.1)" : connectionTestMsg.includes("⚠️") ? "rgba(234, 179, 8, 0.1)" : "rgba(239, 68, 68, 0.1)", padding: "8px 12px", borderRadius: "6px", border: `1px solid ${connectionTestMsg.includes("✅") ? "rgba(34, 197, 94, 0.25)" : connectionTestMsg.includes("⚠️") ? "rgba(234, 179, 8, 0.25)" : "rgba(239, 68, 68, 0.25)"}`, lineHeight: "1.5" }}>
                    {connectionTestMsg}
                  </div>
                )}

                <div style={{ fontSize: "0.78rem", color: "#cbd5e1", lineHeight: "1.5", background: "rgba(245, 158, 11, 0.08)", padding: "10px 14px", borderRadius: "6px", border: "1px solid rgba(245, 158, 11, 0.25)" }}>
                  ⚠️ <strong>【安全・規約上の重要告知】</strong><br />
                  TwitterAPI.io等の非公式APIは、XのログインCookie等のセッション情報を第三者へ預託する方式を採用しています。アカウント乗っ取りおよびX利用規約違反によるアカウント凍結リスクを防ぐため、認証情報の暗号化分離基準が確立されるまで、実投稿機能は未有効化（安全待機）となっています。
                </div>
              </div>
            )}
          </div>

          {/* 今月のAPI利用実績（3項目のみ） */}
          <div style={{ background: "rgba(0,0,0,0.2)", padding: "16px", borderRadius: "8px", border: "1px solid rgba(255,255,255,0.08)" }}>
            <div style={{ fontSize: "0.9rem", fontWeight: "bold", color: "#e2e8f0", marginBottom: "12px" }}>
              📊 今月のAPI利用実績
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: "12px" }}>
              <div style={{ background: "rgba(255,255,255,0.04)", padding: "12px", borderRadius: "8px", border: "1px solid rgba(255,255,255,0.06)" }}>
                <div style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>今月の投稿成功件数</div>
                <div style={{ fontSize: "1.3rem", fontWeight: "bold", color: "#34d399", marginTop: "4px" }}>
                  {monthlyStats.successCount} <span style={{ fontSize: "0.8rem", color: "var(--text-muted)", fontWeight: "normal" }}>件</span>
                </div>
              </div>

              <div style={{ background: "rgba(255,255,255,0.04)", padding: "12px", borderRadius: "8px", border: "1px solid rgba(255,255,255,0.06)" }}>
                <div style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>今月の失敗件数</div>
                <div style={{ fontSize: "1.3rem", fontWeight: "bold", color: monthlyStats.failedCount > 0 ? "#f87171" : "var(--text-muted)", marginTop: "4px" }}>
                  {monthlyStats.failedCount} <span style={{ fontSize: "0.8rem", color: "var(--text-muted)", fontWeight: "normal" }}>件</span>
                </div>
              </div>

              <div style={{ background: "rgba(255,255,255,0.04)", padding: "12px", borderRadius: "8px", border: "1px solid rgba(255,255,255,0.06)" }}>
                <div style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>API利用料金の概算</div>
                <div style={{ fontSize: "1.05rem", fontWeight: "bold", color: "#60a5fa", marginTop: "6px", wordBreak: "break-word" }}>
                  {monthlyStats.estimatedCost}
                </div>
                <div style={{ fontSize: "0.7rem", color: "#94a3b8", marginTop: "4px" }}>
                  {postingApiProvider === "TWITTER_APIS"
                    ? "※1投稿あたり$0.0016換算"
                    : postingApiProvider === "TWITTERAPI_IO"
                    ? "※1投稿あたり$0.0020換算（詳細料金表基準）"
                    : "※公式Xデベロッパー直接請求"}
                </div>
              </div>
            </div>
          </div>

          {/* 【詳細設定】誤作動・連続送信防止リミット（安全上限） */}
          <details style={{ background: "rgba(0,0,0,0.15)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: "8px", padding: "14px" }}>
            <summary style={{ cursor: "pointer", fontWeight: "bold", color: "#94a3b8", fontSize: "0.95rem" }}>
              🛡️ 【詳細設定】誤作動・連続送信防止リミット（安全上限）
            </summary>
            <div style={{ marginTop: "14px", display: "flex", flexDirection: "column", gap: "10px" }}>
              <p style={{ fontSize: "0.82rem", color: "#94a3b8", lineHeight: "1.5", margin: 0 }}>
                ※通常の投稿回数は上の「投稿時間設定」グリッドで決定されます。<br />
                この安全上限は、万が一のシステムループや誤作動による大量送信・意図しないAPI課金を物理的に遮断するための安全装置（サーキットブレーカー）です。
              </p>
              <div style={{ display: "flex", alignItems: "center", gap: "12px", marginTop: "4px" }}>
                <label style={{ fontSize: "0.85rem", color: "#e2e8f0", whiteSpace: "nowrap" }}>
                  緊急停止上限:
                </label>
                <input
                  type="number"
                  value={dailyApiLimit}
                  onChange={(e) => setDailyApiLimit(e.target.value)}
                  min="1"
                  max="100"
                  style={{ width: "90px", padding: "8px 12px", borderRadius: "6px", background: "rgba(255,255,255,0.08)", color: "white", border: "1px solid rgba(255,255,255,0.15)", fontSize: "0.9rem" }}
                />
                <span style={{ fontSize: "0.85rem", color: "var(--text-muted)" }}>回 / 日</span>
              </div>
            </div>
          </details>

          {/* LINE連携（バズ通知用） */}
          <div style={{ background: "rgba(0,0,0,0.2)", padding: "16px", borderRadius: "8px" }}>
            <label style={{ display: "block", marginBottom: "8px", fontSize: "0.9rem", color: "#e2e8f0" }}>
              LINEユーザーID（バズ発生時の通知受信用）
            </label>
            <input
              type="text"
              value={lineNotifyToken}
              onChange={(e) => setLineNotifyToken(e.target.value)}
              placeholder="U123456789abcdef... (未設定時は空欄)"
              style={{ width: "100%", padding: "10px", borderRadius: "6px", background: "rgba(255,255,255,0.1)", color: "white", border: "none" }}
            />
            <p style={{ fontSize: "0.8rem", color: "var(--text-muted)", marginTop: "6px", margin: 0 }}>
              公式LINE Bot連携用IDです。登録すると投稿の反響通知を受信できます（任意）。
            </p>
          </div>

          {/* 4. 【オプション】追撃自己リプライ設定（アフィリエイト連携） - 折りたたみ */}
          <details style={{ background: "rgba(0,0,0,0.15)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: "8px", padding: "14px" }}>
            <summary style={{ cursor: "pointer", fontWeight: "bold", color: "#a78bfa", fontSize: "0.95rem" }}>
              🎯 【オプション】バズ時の自己リプライ設定（アフィリエイト連携）
            </summary>
            <div style={{ marginTop: "14px", display: "flex", flexDirection: "column", gap: "14px" }}>
              <p style={{ fontSize: "0.8rem", color: "#94a3b8", lineHeight: "1.5", margin: 0 }}>
                ※CSV取り込みによる通常のツリー返信（スレッド投稿）とは異なり、自分の通常投稿がいいね数を獲得してバズった際に、自動で追加リプライ（アフィリエイトリンク等）をぶら下げる収益化オプションです。
              </p>

              <label style={{ display: "flex", alignItems: "center", gap: "10px", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={autoReplyEnabled}
                  onChange={(e) => setAutoReplyEnabled(e.target.checked)}
                  style={{ width: "18px", height: "18px", accentColor: "#a78bfa" }}
                />
                <span>自動自己リプライ機能を有効にする</span>
              </label>

              {autoReplyEnabled && (
                <>
                  <div>
                    <label style={{ display: "block", marginBottom: "6px", fontSize: "0.85rem" }}>発動基準 (いいね数)</label>
                    <input
                      type="number"
                      value={replyThreshold}
                      onChange={(e) => setReplyThreshold(e.target.value)}
                      min="1"
                      style={{ width: "100%", padding: "8px 10px", borderRadius: "6px", background: "rgba(255,255,255,0.1)", color: "white", border: "none" }}
                    />
                  </div>

                  <div>
                    <label style={{ display: "block", marginBottom: "6px", fontSize: "0.85rem" }}>発動アクション</label>
                    <select
                      value={selfReplyMode}
                      onChange={(e) => setSelfReplyMode(e.target.value)}
                      style={{ width: "100%", padding: "8px 10px", borderRadius: "6px", background: "rgba(255,255,255,0.1)", color: "white", border: "none" }}
                    >
                      <option value="NOTIFY_ONLY" style={{ background: "#222" }}>LINE通知のみ送信（手動でリプする）</option>
                      <option value="AUTO_POST" style={{ background: "#222" }}>自動で自己リプライを投稿する（自動アフィリ）</option>
                      <option value="BOTH" style={{ background: "#222" }}>LINE通知 ＆ 自動で自己リプライの両方</option>
                    </select>
                  </div>

                  <div>
                    <label style={{ display: "block", marginBottom: "6px", fontSize: "0.85rem" }}>自己リプライ本文</label>
                    <textarea
                      value={replyTemplate}
                      onChange={(e) => setReplyTemplate(e.target.value)}
                      placeholder={"詳細はこちら👇\nhttps://example.com/affiliate"}
                      rows={3}
                      style={{ width: "100%", padding: "8px 10px", borderRadius: "6px", background: "rgba(255,255,255,0.1)", color: "white", border: "none", resize: "vertical" }}
                    />
                  </div>
                </>
              )}
            </div>
          </details>

          {/* 5. 【保留中】旧ランダム間隔・自動引用設定（非アクティブ） - 折りたたみ */}
          <details style={{ background: "rgba(0,0,0,0.15)", border: "1px dashed rgba(255,255,255,0.1)", borderRadius: "8px", padding: "14px" }}>
            <summary style={{ cursor: "pointer", color: "#94a3b8", fontSize: "0.9rem" }}>
              ⏸️ 【保留中】旧ランダム間隔・自動引用設定（現在は無効・データ保全中）
            </summary>
            <div style={{ marginTop: "14px", display: "flex", flexDirection: "column", gap: "12px" }}>
              <div style={{ background: "rgba(245, 158, 11, 0.1)", border: "1px solid rgba(245, 158, 11, 0.3)", padding: "10px 14px", borderRadius: "6px", color: "#fcd34d", fontSize: "0.8rem", lineHeight: "1.4" }}>
                ※日次自動投稿は上記の「24時間グリッド」に完全一本化されています。<br />
                ※他アカウントからの自動引用（QRT）機能はX API Enterprise仕様により現在保留中です。既存のDB設定値は安全に保持されています。
              </div>

              <div>
                <label style={{ display: "block", marginBottom: "4px", fontSize: "0.85rem", color: "#94a3b8" }}>旧投稿間隔（分）</label>
                <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                  <input
                    type="number"
                    value={postIntervalMin}
                    onChange={(e) => setPostIntervalMin(e.target.value)}
                    style={{ width: "100px", padding: "6px 10px", borderRadius: "6px", background: "rgba(255,255,255,0.05)", color: "#94a3b8", border: "none" }}
                  />
                  <span>〜</span>
                  <input
                    type="number"
                    value={postIntervalMax}
                    onChange={(e) => setPostIntervalMax(e.target.value)}
                    style={{ width: "100px", padding: "6px 10px", borderRadius: "6px", background: "rgba(255,255,255,0.05)", color: "#94a3b8", border: "none" }}
                  />
                  <span style={{ fontSize: "0.85rem", color: "#94a3b8" }}>分</span>
                </div>
              </div>

              <div>
                <label style={{ display: "block", marginBottom: "4px", fontSize: "0.85rem", color: "#94a3b8" }}>旧稼働時間帯（JST）</label>
                <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                  <input
                    type="number"
                    value={postStartHour}
                    onChange={(e) => setPostStartHour(e.target.value)}
                    style={{ width: "80px", padding: "6px 10px", borderRadius: "6px", background: "rgba(255,255,255,0.05)", color: "#94a3b8", border: "none" }}
                  />
                  <span>:00 〜</span>
                  <input
                    type="number"
                    value={postEndHour}
                    onChange={(e) => setPostEndHour(e.target.value)}
                    style={{ width: "80px", padding: "6px 10px", borderRadius: "6px", background: "rgba(255,255,255,0.05)", color: "#94a3b8", border: "none" }}
                  />
                  <span>:00</span>
                </div>
              </div>
            </div>
          </details>

          <button
            type="submit"
            className="btn btn-primary"
            disabled={isLoading}
            style={{
              padding: "14px",
              fontSize: "1.05rem",
              fontWeight: "bold",
              background: "linear-gradient(135deg, #3b82f6, #6366f1)",
              border: "none",
              borderRadius: "8px",
              cursor: isLoading ? "not-allowed" : "pointer",
              boxShadow: "0 4px 15px rgba(59, 130, 246, 0.3)",
            }}
          >
            {isLoading ? "保存中..." : "設定を保存"}
          </button>

          {saveSuccessMessage && (
            <div style={{ textAlign: "center", fontSize: "0.88rem", color: "#34d399", fontWeight: "bold" }}>
              {saveSuccessMessage}
            </div>
          )}
        </form>
      </div>

      {/* 6. 1件限定テスト投稿パネル (通常投稿Write権限テスト専用) */}
      <div id="test-post" className="glass-panel" style={{ marginBottom: "24px", border: "1px solid rgba(59, 130, 246, 0.4)", background: "rgba(15, 23, 42, 0.6)", padding: "20px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "10px" }}>
          <h2 style={{ fontSize: "1.15rem", fontWeight: "bold", color: "#60a5fa", margin: 0, display: "flex", alignItems: "center", gap: "8px" }}>
            🧪 1件限定・手動テスト投稿
          </h2>
          <span style={{ fontSize: "0.75rem", background: "rgba(59, 130, 246, 0.2)", color: "#93c5fd", padding: "3px 10px", borderRadius: "12px", border: "1px solid rgba(59, 130, 246, 0.3)" }}>
            通常テキスト投稿Write専用
          </span>
        </div>

        <p style={{ fontSize: "0.85rem", color: "var(--text-muted)", marginBottom: "14px", lineHeight: "1.5" }}>
          Xへの書き込み（Write）権限と実投稿経路が正常に通るかを、手動で1件だけ安全に確認します。<br />
          ※自動投稿・ストック消費・次回投稿スケジュールには一切影響しません。<br />
          ※Phase 8では引用投稿は保留中のため、通常テキスト投稿のみテスト可能です。
        </p>

        <div style={{ marginBottom: "12px" }}>
          <label style={{ display: "block", marginBottom: "6px", fontSize: "0.9rem", color: "#e2e8f0" }}>テスト投稿本文 (最大280文字)</label>
          <textarea
            value={testPostText}
            onChange={(e) => {
              setTestPostText(e.target.value);
              if (testPostStatus !== "idle") setTestPostStatus("idle");
            }}
            disabled={isTestPosting}
            maxLength={280}
            rows={3}
            style={{
              width: "100%",
              padding: "10px",
              borderRadius: "8px",
              background: "rgba(0,0,0,0.4)",
              border: "1px solid rgba(255,255,255,0.1)",
              color: "white",
              fontSize: "0.95rem",
              resize: "vertical",
              outline: "none",
            }}
            placeholder="X-Driver 通常投稿接続テスト"
          />
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "0.8rem", color: "var(--text-muted)", marginTop: "4px" }}>
            <span>想定APIコスト: <strong style={{ color: "#60a5fa" }}>{currentCostEstimate}</strong></span>
            <span>{testPostText.length} / 280文字</span>
          </div>
        </div>

        <div style={{ marginBottom: "16px" }}>
          <label style={{ display: "block", marginBottom: "6px", fontSize: "0.9rem", color: "#e2e8f0" }}>
            ワンタイム承認トークン (管理者発行またはサーバー環境変数)
          </label>
          <input
            type="text"
            value={testApprovalToken}
            onChange={(e) => {
              setTestApprovalToken(e.target.value);
              if (testPostStatus !== "idle") setTestPostStatus("idle");
            }}
            disabled={isTestPosting}
            placeholder="サーバー環境変数で指定時は空欄可 / 署名付きトークン入力時はここに貼付"
            style={{
              width: "100%",
              padding: "8px 10px",
              borderRadius: "6px",
              background: "rgba(0,0,0,0.4)",
              border: "1px solid rgba(255,255,255,0.1)",
              color: "white",
              fontSize: "0.85rem",
              fontFamily: "monospace",
              outline: "none",
            }}
          />
          <p style={{ fontSize: "0.75rem", color: "var(--text-muted)", marginTop: "4px" }}>
            ※意図しない投稿・連打事故防止のため、サーバー側で事前承認されたトークン・本文ハッシュと完全一致する場合のみ送信権（最大1回）が獲得されます。
          </p>
        </div>

        <button
          type="button"
          onClick={handleTestPost}
          disabled={isTestPosting}
          style={{
            width: "100%",
            padding: "12px",
            borderRadius: "8px",
            border: "none",
            background: isTestPosting ? "rgba(255,255,255,0.2)" : "linear-gradient(135deg, #3b82f6, #10b981)",
            color: "white",
            fontWeight: "bold",
            fontSize: "1rem",
            cursor: isTestPosting ? "not-allowed" : "pointer",
            boxShadow: "0 4px 15px rgba(59, 130, 246, 0.3)",
            transition: "all 0.2s",
          }}
        >
          {isTestPosting ? "投稿処理中..." : "🚀 Xへ通常投稿テストする (1件限定)"}
        </button>

        {testPostResult.message && (
          <div
            style={{
              marginTop: "16px",
              padding: "14px",
              borderRadius: "8px",
              fontSize: "0.9rem",
              background:
                testPostStatus === "success"
                  ? "rgba(16, 185, 129, 0.15)"
                  : testPostStatus === "unknown"
                  ? "rgba(245, 158, 11, 0.15)"
                  : "rgba(244, 63, 94, 0.15)",
              border: `1px solid ${
                testPostStatus === "success"
                  ? "rgba(16, 185, 129, 0.4)"
                  : testPostStatus === "unknown"
                  ? "rgba(245, 158, 11, 0.4)"
                  : "rgba(244, 63, 94, 0.4)"
              }`,
              color:
                testPostStatus === "success"
                  ? "#34d399"
                  : testPostStatus === "unknown"
                  ? "#fbbf24"
                  : "#f87171",
            }}
          >
            <div style={{ fontWeight: "bold", marginBottom: testPostResult.tweetUrl ? "6px" : "0" }}>
              {testPostResult.message}
            </div>
            {testPostResult.tweetId && (
              <div style={{ fontSize: "0.85rem", color: "#e2e8f0" }}>
                Tweet ID: <code style={{ background: "rgba(0,0,0,0.3)", padding: "2px 6px", borderRadius: "4px" }}>{testPostResult.tweetId}</code>
              </div>
            )}
            {testPostResult.tweetUrl && (
              <div style={{ marginTop: "8px" }}>
                <a
                  href={testPostResult.tweetUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ color: "#60a5fa", textDecoration: "underline", fontSize: "0.85rem" }}
                >
                  👉 Xで投稿を確認する ({testPostResult.tweetUrl})
                </a>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 6-B. @kowai0012 限定・TwitterAPIs 単発実投稿検証パネル（他7アカウントには非表示） */}
      {accountId === "e1bb219c-e5fb-4ef9-bf34-59b946192629" &&
        (account?.handle || "").trim().toLowerCase() === "@kowai0012" && (
          <TwitterApisKowaiTestPanel accountId={accountId} handle={account.handle} />
        )}

      {/* 7. Danger Zone: アカウントの接続解除 */}
      <div style={{ marginBottom: "32px", padding: "16px", background: "rgba(239, 68, 68, 0.05)", border: "1px dashed rgba(239, 68, 68, 0.3)", borderRadius: "8px" }}>
        <h4 style={{ color: "#f87171", fontSize: "0.95rem", fontWeight: "bold", marginBottom: "8px" }}>
          ⚠️ アカウントの接続解除（削除）
        </h4>
        <p style={{ fontSize: "0.8rem", color: "var(--text-muted)", marginBottom: "12px" }}>
          このXアカウントの登録情報、投稿ストック、予約ジョブを安全に削除します。X本体のアカウントは削除されません。
        </p>
        <button
          type="button"
          onClick={async () => {
            if (!confirm("本当にこのアカウントを接続解除（削除）しますか？登録済みのストックや予約も削除されます。")) return;
            try {
              const res = await fetch(`/api/accounts/${accountId}`, { method: "DELETE" });
              if (res.ok) {
                alert("アカウントを接続解除しました。");
                router.push("/dashboard");
                router.refresh();
              } else {
                alert("解除に失敗しました。");
              }
            } catch (err) {
              alert("通信エラーが発生しました。");
            }
          }}
          style={{
            background: "rgba(239, 68, 68, 0.15)",
            border: "1px solid rgba(239, 68, 68, 0.4)",
            color: "#f87171",
            padding: "8px 16px",
            borderRadius: "6px",
            fontSize: "0.85rem",
            fontWeight: "bold",
            cursor: "pointer",
          }}
        >
          アカウントを接続解除する
        </button>
      </div>
    </>
  );
}
