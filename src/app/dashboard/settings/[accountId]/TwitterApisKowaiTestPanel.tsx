"use client";

import { useState } from "react";

type TwitterApisKowaiTestPanelProps = {
  accountId: string;
  handle: string;
};

const FIXED_TEST_TEXT = "X-Driver 外部API接続テスト";

export default function TwitterApisKowaiTestPanel({
  accountId,
  handle,
}: TwitterApisKowaiTestPanelProps) {
  const [authToken, setAuthToken] = useState("");
  const [ct0, setCt0] = useState("");
  const [riskAcknowledged, setRiskAcknowledged] = useState(false);
  const [identityConfirmed, setIdentityConfirmed] = useState(false);

  const [isCheckingPreflight, setIsCheckingPreflight] = useState(false);
  const [preflightResult, setPreflightResult] = useState<{
    success: boolean;
    keySourceLabel?: string;
    message?: string;
  } | null>(null);

  const [isSending, setIsSending] = useState(false);
  const [sendResult, setSendResult] = useState<{
    success: boolean;
    outcome?: string;
    httpStatus?: number;
    postId?: string;
    postUrl?: string;
    estimatedCostUsd?: number;
    errorCode?: string;
    errorMessage?: string;
  } | null>(null);

  const canExecute =
    !isSending &&
    authToken.trim().length > 0 &&
    ct0.trim().length > 0 &&
    riskAcknowledged &&
    identityConfirmed;

  const handlePreflight = async () => {
    setIsCheckingPreflight(true);
    setPreflightResult(null);
    try {
      const res = await fetch(`/api/accounts/${accountId}/twitterapis-test-post`, {
        method: "GET",
      });
      const data = await res.json().catch(() => ({}));
      setPreflightResult({
        success: Boolean(res.ok && data.success),
        keySourceLabel: data.keySourceLabel,
        message: data.message || data.errorMessage || "事前確認に失敗しました。",
      });
    } catch {
      setPreflightResult({
        success: false,
        message: "通信エラーにより事前確認できませんでした。",
      });
    } finally {
      setIsCheckingPreflight(false);
    }
  };

  const handleExecuteTestPost = async () => {
    if (!canExecute) return;

    const confirmed = window.confirm(
      `TwitterAPIsから @kowai0012 へ実際に1件だけテスト投稿します。よろしいですか？\n\n` +
        `投稿先アカウント: @kowai0012\n` +
        `使用API: TwitterAPIs (Per-request credentials)\n` +
        `投稿文: ${FIXED_TEST_TEXT}\n` +
        `想定費用: $0.0016 USD（1回のみ・自動再送なし）\n\n` +
        `※一時セッション情報（auth_token / ct0）はDBへ保存せず送信直後に破棄します。\n` +
        `※既存の予約Job・ストック・自動投稿ON/OFF・使用API設定は一切変更しません。`
    );
    if (!confirmed) return;

    const ephemeralAuth = authToken.trim();
    const ephemeralCt0 = ct0.trim();
    const idempotencyKey = `twapis_kowai_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

    setIsSending(true);
    setSendResult(null);

    try {
      const res = await fetch(`/api/accounts/${accountId}/twitterapis-test-post`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          authToken: ephemeralAuth,
          ct0: ephemeralCt0,
          riskAcknowledged: true,
          identityConfirmed: true,
          executeConfirmed: true,
          confirmHandle: "@kowai0012",
          idempotencyKey,
        }),
      });
      const data = await res.json().catch(() => ({}));
      setSendResult({
        success: Boolean(res.ok && data.success),
        outcome: data.outcome,
        httpStatus: data.httpStatus ?? res.status,
        postId: data.postId,
        postUrl: data.postUrl,
        estimatedCostUsd: data.estimatedCostUsd,
        errorCode: data.errorCode,
        errorMessage: data.errorMessage,
      });
    } catch {
      setSendResult({
        success: false,
        outcome: "FAILED",
        errorCode: "NETWORK_ERROR",
        errorMessage: "通信エラーが発生しました（二重送信防止のため自動再送は行いません）。",
      });
    } finally {
      // Immediately wipe ephemeral credentials from client memory after verification
      setAuthToken("");
      setCt0("");
      setIsSending(false);
    }
  };

  return (
    <div
      className="glass-panel"
      style={{
        marginBottom: "24px",
        border: "1px solid rgba(245, 158, 11, 0.45)",
        background: "rgba(15, 23, 42, 0.72)",
        padding: "20px",
        borderRadius: "12px",
      }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "8px",
          marginBottom: "10px",
        }}
      >
        <h2 style={{ fontSize: "1.1rem", fontWeight: "bold", color: "#fbbf24", margin: 0 }}>
          🧪 {handle} 限定・TwitterAPIs 単発実投稿テスト（Per-request credentials）
        </h2>
        <span
          style={{
            fontSize: "0.72rem",
            background: "rgba(245, 158, 11, 0.2)",
            color: "#fde68a",
            padding: "3px 10px",
            borderRadius: "9999px",
            border: "1px solid rgba(245, 158, 11, 0.4)",
            fontWeight: "bold",
          }}
        >
          @kowai0012 専用・DB非保存
        </span>
      </div>

      {/* Summary of fixed target, API, text, cost */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
          gap: "8px",
          padding: "12px",
          borderRadius: "8px",
          background: "rgba(0, 0, 0, 0.28)",
          border: "1px solid rgba(255, 255, 255, 0.08)",
          fontSize: "0.8rem",
          marginBottom: "14px",
        }}
      >
        <div>
          <div style={{ color: "#94a3b8", fontSize: "0.72rem" }}>投稿先アカウント</div>
          <div style={{ color: "#f8fafc", fontWeight: "bold" }}>@kowai0012（固定）</div>
        </div>
        <div>
          <div style={{ color: "#94a3b8", fontSize: "0.72rem" }}>使用API</div>
          <div style={{ color: "#f8fafc", fontWeight: "bold" }}>TwitterAPIs (/twitter/tweet/create)</div>
        </div>
        <div>
          <div style={{ color: "#94a3b8", fontSize: "0.72rem" }}>固定投稿文</div>
          <div style={{ color: "#93c5fd", fontWeight: "bold" }}>{FIXED_TEST_TEXT}</div>
        </div>
        <div>
          <div style={{ color: "#94a3b8", fontSize: "0.72rem" }}>想定費用</div>
          <div style={{ color: "#fde047", fontWeight: "bold" }}>$0.0016 USD（1回のみ）</div>
        </div>
      </div>

      {/* Step 1: Free Pre-flight check */}
      <div style={{ marginBottom: "16px" }}>
        <button
          type="button"
          disabled={isCheckingPreflight}
          onClick={handlePreflight}
          style={{
            padding: "8px 14px",
            borderRadius: "6px",
            background: "rgba(59, 130, 246, 0.18)",
            color: "#93c5fd",
            border: "1px solid rgba(59, 130, 246, 0.4)",
            fontSize: "0.84rem",
            fontWeight: "bold",
            cursor: isCheckingPreflight ? "not-allowed" : "pointer",
          }}
        >
          {isCheckingPreflight ? "確認中..." : "① 事前確認（共通APIキー・対象アカウント確認／無料）"}
        </button>

        {preflightResult && (
          <div
            style={{
              marginTop: "8px",
              padding: "10px 12px",
              borderRadius: "6px",
              fontSize: "0.8rem",
              lineHeight: "1.5",
              color: preflightResult.success ? "#86efac" : "#fca5a5",
              background: preflightResult.success
                ? "rgba(34, 197, 94, 0.1)"
                : "rgba(239, 68, 68, 0.1)",
              border: `1px solid ${
                preflightResult.success ? "rgba(34, 197, 94, 0.3)" : "rgba(239, 68, 68, 0.3)"
              }`,
            }}
          >
            {preflightResult.keySourceLabel && (
              <div style={{ fontWeight: "bold", marginBottom: "2px" }}>
                APIキー参照元: {preflightResult.keySourceLabel}
              </div>
            )}
            <div>{preflightResult.message}</div>
          </div>
        )}
      </div>

      {/* Step 2: Owner-provided ephemeral Per-request credentials */}
      <div
        style={{
          padding: "12px",
          borderRadius: "8px",
          background: "rgba(245, 158, 11, 0.08)",
          border: "1px solid rgba(245, 158, 11, 0.3)",
          fontSize: "0.78rem",
          color: "#fde68a",
          lineHeight: "1.55",
          marginBottom: "14px",
        }}
      >
        ⚠️ <strong>【一時セッション認証の注意事項】</strong>
        <br />
        ・@kowai0012 の所有者ご本人が{" "}
        <a
          href="https://docs.twitterapis.com/docs/getting-started/write-sessions"
          target="_blank"
          rel="noopener noreferrer"
          style={{ color: "#93c5fd", textDecoration: "underline" }}
        >
          TwitterAPIs公式資料
        </a>{" "}
        の手順に従い、ログイン済み x.com タブから <code>auth_token</code> と <code>ct0</code> を確認して入力してください。
        <br />
        ・入力値はDB・ブラウザ・ログへ一切保存せず、サーバー側の1回送信完了後に即時破棄されます。
        <br />
        ・既存の予約Job・ストック・自動投稿ON/OFF・使用API・他7アカウントには一切影響しません。
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: "10px", marginBottom: "14px" }}>
        <div>
          <label style={{ display: "block", fontSize: "0.82rem", color: "#e2e8f0", marginBottom: "4px" }}>
            一時 auth_token（@kowai0012 本人のセッション・非保存）
          </label>
          <input
            type="password"
            name="ephemeral_auth_token"
            autoComplete="off"
            value={authToken}
            onChange={(e) => setAuthToken(e.target.value)}
            disabled={isSending}
            placeholder="x.com の auth_token Cookie値を入力"
            style={{
              width: "100%",
              padding: "9px 10px",
              borderRadius: "6px",
              background: "rgba(0,0,0,0.4)",
              border: "1px solid rgba(255,255,255,0.15)",
              color: "#fff",
              fontSize: "0.85rem",
              fontFamily: "monospace",
            }}
          />
        </div>

        <div>
          <label style={{ display: "block", fontSize: "0.82rem", color: "#e2e8f0", marginBottom: "4px" }}>
            一時 ct0（@kowai0012 本人のCSRF Cookie・非保存）
          </label>
          <input
            type="password"
            name="ephemeral_ct0"
            autoComplete="off"
            value={ct0}
            onChange={(e) => setCt0(e.target.value)}
            disabled={isSending}
            placeholder="x.com の ct0 Cookie値を入力"
            style={{
              width: "100%",
              padding: "9px 10px",
              borderRadius: "6px",
              background: "rgba(0,0,0,0.4)",
              border: "1px solid rgba(255,255,255,0.15)",
              color: "#fff",
              fontSize: "0.85rem",
              fontFamily: "monospace",
            }}
          />
        </div>
      </div>

      {/* Explicit consent checkboxes */}
      <div style={{ display: "flex", flexDirection: "column", gap: "8px", marginBottom: "16px", fontSize: "0.82rem", color: "#e2e8f0" }}>
        <label style={{ display: "flex", alignItems: "flex-start", gap: "8px", cursor: "pointer" }}>
          <input
            type="checkbox"
            checked={riskAcknowledged}
            onChange={(e) => setRiskAcknowledged(e.target.checked)}
            disabled={isSending}
            style={{ marginTop: "3px", width: "16px", height: "16px", accentColor: "#f59e0b" }}
          />
          <span>
            第三者（TwitterAPIs）へ今回の1回のみログインCookieを送信するリスク（漏洩・操作権限委譲・X利用条件上のリスク）を理解し、明示的に了承します。
          </span>
        </label>

        <label style={{ display: "flex", alignItems: "flex-start", gap: "8px", cursor: "pointer" }}>
          <input
            type="checkbox"
            checked={identityConfirmed}
            onChange={(e) => setIdentityConfirmed(e.target.checked)}
            disabled={isSending}
            style={{ marginTop: "3px", width: "16px", height: "16px", accentColor: "#f59e0b" }}
          />
          <span>
            入力した <code>auth_token</code>・<code>ct0</code> が <strong>@kowai0012</strong> 本人のログインセッションであることを確認しました。
          </span>
        </label>
      </div>

      <button
        type="button"
        disabled={!canExecute}
        onClick={handleExecuteTestPost}
        style={{
          width: "100%",
          padding: "12px",
          borderRadius: "8px",
          border: "none",
          background: canExecute
            ? "linear-gradient(135deg, #f59e0b, #ea580c)"
            : "rgba(100, 116, 139, 0.35)",
          color: canExecute ? "#fff" : "#94a3b8",
          fontWeight: "bold",
          fontSize: "0.95rem",
          cursor: canExecute ? "pointer" : "not-allowed",
        }}
      >
        {isSending
          ? "TwitterAPIs 経由で送信中..."
          : "② 承認して @kowai0012 へTwitterAPIsから1件実投稿する（$0.0016）"}
      </button>

      {/* Execution Result */}
      {sendResult && (
        <div
          style={{
            marginTop: "14px",
            padding: "14px",
            borderRadius: "8px",
            fontSize: "0.85rem",
            lineHeight: "1.6",
            background: sendResult.success
              ? "rgba(16, 185, 129, 0.14)"
              : "rgba(239, 68, 68, 0.14)",
            border: `1px solid ${
              sendResult.success ? "rgba(16, 185, 129, 0.4)" : "rgba(239, 68, 68, 0.4)"
            }`,
            color: sendResult.success ? "#86efac" : "#fca5a5",
          }}
        >
          <div style={{ fontWeight: "bold", marginBottom: "4px" }}>
            {sendResult.success
              ? `✅ TwitterAPIs 実投稿成功 (HTTP ${sendResult.httpStatus ?? 200})`
              : `❌ TwitterAPIs 実投稿失敗 (HTTP ${sendResult.httpStatus ?? "-"} / ${sendResult.errorCode || "ERROR"})`}
          </div>
          {sendResult.postId && (
            <div style={{ color: "#e2e8f0" }}>
              X Post ID:{" "}
              <code style={{ background: "rgba(0,0,0,0.35)", padding: "2px 6px", borderRadius: "4px" }}>
                {sendResult.postId}
              </code>
            </div>
          )}
          {sendResult.postUrl && (
            <div style={{ marginTop: "6px" }}>
              <a
                href={sendResult.postUrl}
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: "#60a5fa", textDecoration: "underline", fontWeight: "bold" }}
              >
                👉 Xで投稿を確認する ({sendResult.postUrl})
              </a>
            </div>
          )}
          {sendResult.errorMessage && <div>{sendResult.errorMessage}</div>}
          <div style={{ fontSize: "0.75rem", color: "#94a3b8", marginTop: "6px" }}>
            ※入力された一時セッション情報はメモリから破棄済みです。既存ストック・予約Job・自動投稿設定は未変更です。
          </div>
        </div>
      )}
    </div>
  );
}
