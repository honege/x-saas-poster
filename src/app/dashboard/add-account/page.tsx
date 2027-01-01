"use client";

import { useState, useEffect, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";

function AddAccountForm() {
  const router = useRouter();
  const searchParams = useSearchParams();

  // Mode: "oauth" (recommended 1-click) or "manual" (legacy 4-key BYOK)
  const [activeTab, setActiveTab] = useState<"oauth" | "manual">("oauth");

  // OAuth mode state
  const [existingAppInfo, setExistingAppInfo] = useState<{ hasExistingApp: boolean; sampleHandle?: string } | null>(null);
  const [useExistingApp, setUseExistingApp] = useState(true);
  const [oauthApiKey, setOauthApiKey] = useState("");
  const [oauthApiSecret, setOauthApiSecret] = useState("");
  const [oauthLoading, setOauthLoading] = useState(false);
  const [oauthError, setOauthError] = useState<string | null>(null);

  // Manual mode state
  const [handle, setHandle] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [apiSecret, setApiSecret] = useState("");
  const [accessToken, setAccessToken] = useState("");
  const [accessSecret, setAccessSecret] = useState("");
  const [verifyStatus, setVerifyStatus] = useState<"idle" | "verifying" | "success" | "error">("idle");
  const [verifyMessage, setVerifyMessage] = useState("");
  const [verifiedUsername, setVerifiedUsername] = useState("");
  const [verifiedName, setVerifiedName] = useState("");
  const [manualLoading, setManualLoading] = useState(false);

  // Check URL query params for OAuth return messages
  useEffect(() => {
    const errorParam = searchParams.get("oauth_error");
    const msgParam = searchParams.get("message");
    if (errorParam || msgParam) {
      setOauthError(msgParam || `OAuth連携エラー: ${errorParam}`);
      setActiveTab("oauth");
    }
  }, [searchParams]);

  // Check for existing Developer App credentials on mount
  useEffect(() => {
    fetch("/api/accounts/developer-app")
      .then((res) => res.json())
      .then((data) => {
        if (data && typeof data.hasExistingApp === "boolean") {
          setExistingAppInfo(data);
          setUseExistingApp(data.hasExistingApp);
        }
      })
      .catch((err) => {
        console.error("Failed to load developer app status", err);
      });
  }, []);

  // Handler for OAuth Initiation
  const handleOAuthStart = async (e: React.FormEvent) => {
    e.preventDefault();
    setOauthLoading(true);
    setOauthError(null);

    try {
      const payload: any = {
        useExistingApp: Boolean(existingAppInfo?.hasExistingApp && useExistingApp),
      };

      if (!payload.useExistingApp) {
        if (!oauthApiKey.trim() || !oauthApiSecret.trim()) {
          setOauthError("API Key と API Secret の両方を入力してください。");
          setOauthLoading(false);
          return;
        }
        payload.apiKey = oauthApiKey.trim();
        payload.apiSecret = oauthApiSecret.trim();
      }

      const res = await fetch("/api/auth/x/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = await res.json();

      if (res.ok && data.url) {
        // Redirect to X authorization page
        window.location.href = data.url;
      } else {
        setOauthError(data.error || "OAuth認可の開始に失敗しました。");
        setOauthLoading(false);
      }
    } catch (err: any) {
      console.error(err);
      setOauthError("通信エラーが発生しました。インターネット接続をご確認ください。");
      setOauthLoading(false);
    }
  };

  // Handler for Manual 4-Key Verification
  const handleVerify = async (): Promise<boolean> => {
    if (!apiKey.trim() || !apiSecret.trim() || !accessToken.trim() || !accessSecret.trim()) {
      setVerifyStatus("error");
      setVerifyMessage("4つのAPIキー情報をすべて入力してください。");
      return false;
    }

    setVerifyStatus("verifying");
    setVerifyMessage("X APIへの接続を確認中...");

    try {
      const res = await fetch("/api/accounts/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          handle,
          apiKey: apiKey.trim(),
          apiSecret: apiSecret.trim(),
          accessToken: accessToken.trim(),
          accessSecret: accessSecret.trim(),
        }),
      });

      const data = await res.json();

      if (res.ok && data.success) {
        setVerifyStatus("success");
        setVerifiedUsername(data.username);
        setVerifiedName(typeof data.name === "string" ? data.name.trim() : "");
        setVerifyMessage(`✓ X API接続確認OK (@${data.username})`);
        if (!handle || handle.trim() === "") {
          setHandle(`@${data.username}`);
        }
        return true;
      } else {
        setVerifyStatus("error");
        setVerifyMessage(data.errorMessage || "X APIへの接続を確認できませんでした。キーをご確認ください。");
        return false;
      }
    } catch (err) {
      setVerifyStatus("error");
      setVerifyMessage("通信エラーが発生しました。時間をおいて再試行してください。");
      return false;
    }
  };

  // Handler for Manual 4-Key Submission
  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setManualLoading(true);

    let isVerified = verifyStatus === "success";
    if (!isVerified) {
      isVerified = await handleVerify();
    }

    if (!isVerified) {
      setManualLoading(false);
      return;
    }

    try {
      const res = await fetch("/api/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          handle: handle || (verifiedUsername ? `@${verifiedUsername}` : ""),
          displayName: verifiedName || undefined,
          apiKey: apiKey.trim(),
          apiSecret: apiSecret.trim(),
          accessToken: accessToken.trim(),
          accessSecret: accessSecret.trim(),
        }),
      });

      const data = await res.json();

      if (res.ok) {
        router.push("/dashboard?account_added=manual");
        router.refresh();
      } else {
        alert(data.error || "アカウント追加に失敗しました。");
      }
    } catch (error) {
      console.error(error);
      alert("エラーが発生しました。");
    } finally {
      setManualLoading(false);
    }
  };

  return (
    <main className="container" style={{ padding: "20px 10px", maxWidth: "640px" }}>
      <div className="flex" style={{ justifyContent: "space-between", alignItems: "center", marginBottom: "20px" }}>
        <h1 style={{ fontSize: "1.5rem", fontWeight: "bold" }}>Xアカウントの追加</h1>
        <Link href="/dashboard" className="btn" style={{ background: "rgba(255,255,255,0.1)" }}>
          戻る
        </Link>
      </div>

      {/* Tabs */}
      <div
        style={{
          display: "flex",
          borderBottom: "1px solid rgba(255,255,255,0.15)",
          marginBottom: "20px",
          gap: "8px",
        }}
      >
        <button
          type="button"
          onClick={() => setActiveTab("oauth")}
          style={{
            flex: 1,
            padding: "12px",
            border: "none",
            borderBottom: activeTab === "oauth" ? "3px solid #3b82f6" : "3px solid transparent",
            background: activeTab === "oauth" ? "rgba(59, 130, 246, 0.1)" : "transparent",
            color: activeTab === "oauth" ? "#60a5fa" : "var(--text-muted)",
            fontWeight: "bold",
            fontSize: "0.95rem",
            cursor: "pointer",
            borderRadius: "6px 6px 0 0",
            transition: "all 0.2s",
          }}
        >
          ✨ Xで認証して追加（推奨・簡単）
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("manual")}
          style={{
            flex: 1,
            padding: "12px",
            border: "none",
            borderBottom: activeTab === "manual" ? "3px solid #3b82f6" : "3px solid transparent",
            background: activeTab === "manual" ? "rgba(59, 130, 246, 0.1)" : "transparent",
            color: activeTab === "manual" ? "#60a5fa" : "var(--text-muted)",
            fontWeight: "bold",
            fontSize: "0.95rem",
            cursor: "pointer",
            borderRadius: "6px 6px 0 0",
            transition: "all 0.2s",
          }}
        >
          🔑 APIキーを手動登録（従来方式）
        </button>
      </div>

      {/* TAB 1: OAuth Flow */}
      {activeTab === "oauth" && (
        <div className="glass-panel" style={{ padding: "24px" }}>
          <h2 style={{ fontSize: "1.15rem", fontWeight: "bold", marginBottom: "8px", color: "white" }}>
            Xアカウントをワンクリックで連携
          </h2>
          <p style={{ fontSize: "0.85rem", color: "var(--text-muted)", marginBottom: "20px", lineHeight: "1.5" }}>
            ブラウザでXの認可画面を開き、「連携を許可」するだけで安全にアカウントを追加できます。Access Tokenのコピー＆ペーストは不要です。
          </p>

          {oauthError && (
            <div
              style={{
                marginBottom: "20px",
                padding: "12px 16px",
                borderRadius: "8px",
                fontSize: "0.85rem",
                background: "rgba(244, 63, 94, 0.15)",
                color: "#f43f5e",
                border: "1px solid rgba(244, 63, 94, 0.3)",
              }}
            >
              ⚠️ {oauthError}
            </div>
          )}

          <form onSubmit={handleOAuthStart} style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
            {/* If user has an existing Developer App configured */}
            {existingAppInfo?.hasExistingApp ? (
              <div style={{ background: "rgba(0,0,0,0.25)", padding: "16px", borderRadius: "8px" }}>
                <label style={{ display: "block", fontWeight: "bold", marginBottom: "12px", fontSize: "0.95rem" }}>
                  Developer App認証情報の選択
                </label>
                <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                  <label style={{ display: "flex", alignItems: "flex-start", gap: "10px", cursor: "pointer" }}>
                    <input
                      type="radio"
                      name="appOption"
                      checked={useExistingApp}
                      onChange={() => setUseExistingApp(true)}
                      style={{ marginTop: "4px" }}
                    />
                    <div>
                      <div style={{ fontWeight: "500", color: "#60a5fa" }}>
                        登録済みのDeveloper App認証情報を共有（推奨）
                      </div>
                      <div style={{ fontSize: "0.8rem", color: "var(--text-muted)", marginTop: "2px" }}>
                        既存のアカウント（{existingAppInfo.sampleHandle} 等）と同じDeveloper Appのクレジット残高から投稿費が引き落とされます。
                      </div>
                    </div>
                  </label>

                  <label style={{ display: "flex", alignItems: "flex-start", gap: "10px", cursor: "pointer" }}>
                    <input
                      type="radio"
                      name="appOption"
                      checked={!useExistingApp}
                      onChange={() => setUseExistingApp(false)}
                      style={{ marginTop: "4px" }}
                    />
                    <div>
                      <div style={{ fontWeight: "500", color: "white" }}>
                        別のDeveloper App認証情報（API Key / Secret）を指定する
                      </div>
                      <div style={{ fontSize: "0.8rem", color: "var(--text-muted)", marginTop: "2px" }}>
                        別個のDeveloper契約・残高を使用したい場合に選択してください。
                      </div>
                    </div>
                  </label>
                </div>
              </div>
            ) : null}

            {/* If user needs to provide API Key and Secret */}
            {(!existingAppInfo?.hasExistingApp || !useExistingApp) && (
              <div style={{ background: "rgba(0,0,0,0.25)", padding: "16px", borderRadius: "8px" }}>
                <h3 style={{ fontSize: "0.95rem", fontWeight: "bold", marginBottom: "8px", color: "white" }}>
                  Developer App 認証情報（Consumer Keys）
                </h3>
                <p style={{ fontSize: "0.8rem", color: "var(--text-muted)", marginBottom: "14px" }}>
                  X Developer Portalで作成したアプリの「API Key」と「API Key Secret」を入力してください。
                </p>

                <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                  <div>
                    <label style={{ display: "block", fontSize: "0.85rem", marginBottom: "4px" }}>API Key</label>
                    <input
                      type="text"
                      value={oauthApiKey}
                      onChange={(e) => setOauthApiKey(e.target.value)}
                      placeholder="API Key (Consumer Key)"
                      required={!useExistingApp}
                      style={{
                        width: "100%",
                        padding: "10px",
                        borderRadius: "6px",
                        background: "rgba(255,255,255,0.08)",
                        color: "white",
                        border: "1px solid rgba(255,255,255,0.15)",
                      }}
                    />
                  </div>

                  <div>
                    <label style={{ display: "block", fontSize: "0.85rem", marginBottom: "4px" }}>API Secret</label>
                    <input
                      type="password"
                      value={oauthApiSecret}
                      onChange={(e) => setOauthApiSecret(e.target.value)}
                      placeholder="API Secret (Consumer Secret)"
                      required={!useExistingApp}
                      style={{
                        width: "100%",
                        padding: "10px",
                        borderRadius: "6px",
                        background: "rgba(255,255,255,0.08)",
                        color: "white",
                        border: "1px solid rgba(255,255,255,0.15)",
                      }}
                    />
                  </div>
                </div>
              </div>
            )}

            <button
              type="submit"
              className="btn btn-primary"
              disabled={oauthLoading}
              style={{
                padding: "14px",
                fontSize: "1.05rem",
                fontWeight: "bold",
                display: "flex",
                justifyContent: "center",
                alignItems: "center",
                gap: "8px",
              }}
            >
              {oauthLoading ? "認可画面を準備中..." : "🚀 X公式で認証を開始する"}
            </button>

            <p style={{ fontSize: "0.75rem", color: "var(--text-muted)", textAlign: "center", margin: 0 }}>
              ※ボタンをクリックするとX公式のアプリ認可画面へ移動します。連携したいXアカウントでログインした状態で「アプリを認証」をクリックしてください。
            </p>
          </form>
        </div>
      )}

      {/* TAB 2: Manual Legacy Flow */}
      {activeTab === "manual" && (
        <div className="glass-panel" style={{ padding: "24px" }}>
          <form onSubmit={handleManualSubmit} style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
            <div>
              <label style={{ display: "block", marginBottom: "8px", fontWeight: "500", color: "var(--text-muted)" }}>
                XのユーザーID (@から始まるID)
              </label>
              <input
                type="text"
                value={handle}
                onChange={(e) => {
                  setHandle(e.target.value);
                  setVerifyStatus("idle");
                }}
                placeholder="@username"
                required
                style={{
                  width: "100%",
                  padding: "12px",
                  borderRadius: "8px",
                  border: "1px solid var(--border-light)",
                  background: "rgba(0,0,0,0.3)",
                  color: "white",
                  fontSize: "1rem",
                }}
              />
            </div>

            <div style={{ background: "rgba(0,0,0,0.2)", padding: "16px", borderRadius: "8px" }}>
              <h3 style={{ marginBottom: "12px", color: "var(--primary)", fontSize: "1.1rem" }}>
                APIキー手動設定 (4キー直接入力)
              </h3>
              <p style={{ fontSize: "0.8rem", color: "var(--text-muted)", marginBottom: "12px" }}>
                Xの開発者ポータルで取得した4つのキー（API Key, API Secret, Access Token, Access Secret）を入力してください。
              </p>

              <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                <div>
                  <label style={{ display: "block", fontSize: "0.9rem", marginBottom: "4px" }}>API Key</label>
                  <input
                    type="text"
                    value={apiKey}
                    onChange={(e) => {
                      setApiKey(e.target.value);
                      setVerifyStatus("idle");
                    }}
                    placeholder="API Key"
                    required
                    style={{
                      width: "100%",
                      padding: "10px",
                      borderRadius: "6px",
                      background: "rgba(255,255,255,0.1)",
                      color: "white",
                      border: "none",
                    }}
                  />
                </div>
                <div>
                  <label style={{ display: "block", fontSize: "0.9rem", marginBottom: "4px" }}>API Secret</label>
                  <input
                    type="password"
                    value={apiSecret}
                    onChange={(e) => {
                      setApiSecret(e.target.value);
                      setVerifyStatus("idle");
                    }}
                    placeholder="API Secret"
                    required
                    style={{
                      width: "100%",
                      padding: "10px",
                      borderRadius: "6px",
                      background: "rgba(255,255,255,0.1)",
                      color: "white",
                      border: "none",
                    }}
                  />
                </div>
                <div>
                  <label style={{ display: "block", fontSize: "0.9rem", marginBottom: "4px" }}>Access Token</label>
                  <input
                    type="text"
                    value={accessToken}
                    onChange={(e) => {
                      setAccessToken(e.target.value);
                      setVerifyStatus("idle");
                    }}
                    placeholder="Access Token"
                    required
                    style={{
                      width: "100%",
                      padding: "10px",
                      borderRadius: "6px",
                      background: "rgba(255,255,255,0.1)",
                      color: "white",
                      border: "none",
                    }}
                  />
                </div>
                <div>
                  <label style={{ display: "block", fontSize: "0.9rem", marginBottom: "4px" }}>Access Secret</label>
                  <input
                    type="password"
                    value={accessSecret}
                    onChange={(e) => {
                      setAccessSecret(e.target.value);
                      setVerifyStatus("idle");
                    }}
                    placeholder="Access Secret"
                    required
                    style={{
                      width: "100%",
                      padding: "10px",
                      borderRadius: "6px",
                      background: "rgba(255,255,255,0.1)",
                      color: "white",
                      border: "none",
                    }}
                  />
                </div>
              </div>

              <div style={{ marginTop: "16px" }}>
                <button
                  type="button"
                  onClick={handleVerify}
                  disabled={verifyStatus === "verifying"}
                  style={{
                    width: "100%",
                    padding: "10px",
                    background: "rgba(59, 130, 246, 0.2)",
                    border: "1px solid rgba(59, 130, 246, 0.4)",
                    color: "#60a5fa",
                    borderRadius: "6px",
                    cursor: "pointer",
                    fontWeight: "bold",
                    fontSize: "0.95rem",
                    transition: "all 0.2s",
                  }}
                >
                  {verifyStatus === "verifying" ? "接続確認中..." : "🔍 X API 接続確認テスト"}
                </button>
              </div>

              {verifyMessage && (
                <div
                  style={{
                    marginTop: "12px",
                    padding: "10px 14px",
                    borderRadius: "6px",
                    fontSize: "0.85rem",
                    background: verifyStatus === "success" ? "rgba(16, 185, 129, 0.15)" : "rgba(244, 63, 94, 0.15)",
                    color: verifyStatus === "success" ? "#10b981" : "#f43f5e",
                    border: `1px solid ${verifyStatus === "success" ? "rgba(16, 185, 129, 0.3)" : "rgba(244, 63, 94, 0.3)"}`,
                  }}
                >
                  {verifyMessage}
                </div>
              )}
            </div>

            <button
              type="submit"
              className="btn btn-primary"
              disabled={manualLoading || verifyStatus === "verifying"}
              style={{ padding: "14px", fontSize: "1.1rem" }}
            >
              {manualLoading ? "確認・追加中..." : "このアカウントを追加する"}
            </button>
          </form>
        </div>
      )}
    </main>
  );
}

export default function AddAccount() {
  return (
    <Suspense fallback={<div className="container" style={{ padding: "40px", textAlign: "center" }}>読み込み中...</div>}>
      <AddAccountForm />
    </Suspense>
  );
}
