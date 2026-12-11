"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

interface QueueClientPageProps {
  account: any;
  initialJobs: any[];
}

export default function QueueClientPage({ account, initialJobs }: QueueClientPageProps) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<"ALL" | "MANUAL" | "PENDING" | "PROCESSING" | "COMPLETED" | "FAILED" | "SCHEDULE" | "STOCKS">("ALL");
  const [jobs, setJobs] = useState(initialJobs);
  const [stocks, setStocks] = useState(account.targetTweetStocks || []);
  const [selectedJobForModal, setSelectedJobForModal] = useState<any>(null);
  const [verifiedNotPosted, setVerifiedNotPosted] = useState(false);
  const [manualTweetId, setManualTweetId] = useState("");
  const [isActing, setIsActing] = useState(false);

  // Filters
  const manualJobs = jobs.filter((j) => j.errorCode === "MANUAL_VERIFICATION_REQUIRED");
  const pendingJobs = jobs.filter((j) => j.status === "PENDING");
  const processingJobs = jobs.filter((j) => j.status === "PROCESSING");
  const completedJobs = jobs.filter((j) => j.status === "COMPLETED");
  const failedJobs = jobs.filter((j) => j.status === "FAILED");

  const displayedJobs = () => {
    switch (activeTab) {
      case "MANUAL":
        return manualJobs;
      case "PENDING":
        return pendingJobs;
      case "PROCESSING":
        return processingJobs;
      case "COMPLETED":
        return completedJobs;
      case "FAILED":
        return failedJobs;
      default:
        return jobs;
    }
  };

  const handleAction = async (action: "retry" | "mark_completed" | "cancel", jobId: string) => {
    setIsActing(true);
    try {
      const res = await fetch(`/api/accounts/${account.id}/queue`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          jobId,
          verifiedNotPosted,
          tweetId: manualTweetId || undefined,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        alert(data.message || "操作が完了しました。");
        setSelectedJobForModal(null);
        setVerifiedNotPosted(false);
        setManualTweetId("");
        // Reload page to reflect updated DB state
        router.refresh();
        window.location.reload();
      } else {
        alert(data.error || "操作に失敗しました。");
      }
    } catch (e: any) {
      alert("通信エラーが発生しました: " + e.message);
    } finally {
      setIsActing(false);
    }
  };

  const handleDeleteStock = async (stockId: string) => {
    if (!confirm("この引用候補ストックを削除しますか？")) return;
    try {
      const res = await fetch(`/api/accounts/${account.id}/target-tweet-stocks`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stockId }),
      });
      if (res.ok) {
        setStocks(stocks.filter((s: any) => s.id !== stockId));
      } else {
        alert("削除に失敗しました。");
      }
    } catch (e: any) {
      alert("エラー: " + e.message);
    }
  };

  const getErrorGuide = (errorCode?: string, errorMessage?: string) => {
    if (errorCode === "MANUAL_VERIFICATION_REQUIRED") {
      return {
        title: "🚨 要手動確認（二重投稿防止ガード）",
        desc: "通信切断後の照合上限に達しましたが投稿の存否を確定できませんでした。自動再送は停止されています。",
        action: "X公式で該当アカウントのタイムラインを確認し、未投稿か投稿済みかを確認してください。",
        badgeBg: "rgba(239, 68, 68, 0.2)",
        badgeColor: "#ef4444",
      };
    }
    if (errorCode === "RECONCILIATION_REQUIRED") {
      return {
        title: "⏳ 照合待機中（反映遅延対応）",
        desc: "通信障害が発生したため、X側のインデックス反映を2分間待機して再照合を試みます。",
        action: "ワーカーが次回実行時に自動で二重投稿チェックを行います。",
        badgeBg: "rgba(245, 158, 11, 0.2)",
        badgeColor: "#f59e0b",
      };
    }
    if (errorCode === "PAYMENT_REQUIRED") {
      return {
        title: "💳 X API クレジット残高不足 (HTTP 402)",
        desc: "X Developer Consoleのプリペイドクレジットが消費されています。",
        action: "X Developer Portalにてクレジットをチャージするまで自動投稿は停止されます。",
        badgeBg: "rgba(239, 68, 68, 0.2)",
        badgeColor: "#ef4444",
      };
    }
    if (errorCode === "RATE_LIMITED") {
      return {
        title: "⏱️ レート制限 (HTTP 429)",
        desc: "X APIの一時的なリクエスト制限に達しました。",
        action: "制限解除時刻までワーカーが指数バックオフ待機します。",
        badgeBg: "rgba(245, 158, 11, 0.2)",
        badgeColor: "#f59e0b",
      };
    }
    return {
      title: errorCode || "エラー",
      desc: errorMessage || "処理中にエラーが発生しました。",
      action: "内容を確認のうえ、必要に応じて再試行または取消を行ってください。",
      badgeBg: "rgba(107, 114, 128, 0.2)",
      badgeColor: "#9ca3af",
    };
  };

  return (
    <div>
      {/* Top Alert Bar if Manual Verification is required */}
      {manualJobs.length > 0 && (
        <div
          style={{
            background: "rgba(239, 68, 68, 0.15)",
            border: "1px solid rgba(239, 68, 68, 0.4)",
            borderRadius: "12px",
            padding: "16px 20px",
            marginBottom: "24px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <div>
            <div style={{ color: "#ef4444", fontWeight: "bold", fontSize: "1.1rem" }}>
              ⚠️ 要手動確認のジョブが {manualJobs.length} 件あります！
            </div>
            <div style={{ color: "rgba(255,255,255,0.8)", fontSize: "0.9rem", marginTop: "4px" }}>
              通信切断直後に投稿の存否を確定できなかったため、二重投稿防止ガードにより自動再送を安全に停止しています。
            </div>
          </div>
          <button
            onClick={() => setActiveTab("MANUAL")}
            className="btn"
            style={{
              background: "#ef4444",
              color: "#fff",
              fontWeight: "bold",
              padding: "8px 16px",
              borderRadius: "8px",
            }}
          >
            対象ジョブを確認する
          </button>
        </div>
      )}

      {/* Tabs */}
      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginBottom: "20px" }}>
        <button
          onClick={() => setActiveTab("ALL")}
          className="btn"
          style={{
            background: activeTab === "ALL" ? "var(--accent)" : "rgba(255,255,255,0.08)",
            padding: "8px 16px",
            borderRadius: "8px",
          }}
        >
          すべて ({jobs.length})
        </button>
        <button
          onClick={() => setActiveTab("MANUAL")}
          className="btn"
          style={{
            background: activeTab === "MANUAL" ? "#ef4444" : "rgba(239, 68, 68, 0.15)",
            color: activeTab === "MANUAL" ? "#fff" : "#ef4444",
            padding: "8px 16px",
            borderRadius: "8px",
            fontWeight: manualJobs.length > 0 ? "bold" : "normal",
          }}
        >
          🚨 要手動確認 ({manualJobs.length})
        </button>
        <button
          onClick={() => setActiveTab("PENDING")}
          className="btn"
          style={{
            background: activeTab === "PENDING" ? "var(--accent)" : "rgba(255,255,255,0.08)",
            padding: "8px 16px",
            borderRadius: "8px",
          }}
        >
          待機中 ({pendingJobs.length})
        </button>
        <button
          onClick={() => setActiveTab("PROCESSING")}
          className="btn"
          style={{
            background: activeTab === "PROCESSING" ? "var(--accent)" : "rgba(255,255,255,0.08)",
            padding: "8px 16px",
            borderRadius: "8px",
          }}
        >
          処理中 ({processingJobs.length})
        </button>
        <button
          onClick={() => setActiveTab("COMPLETED")}
          className="btn"
          style={{
            background: activeTab === "COMPLETED" ? "#10b981" : "rgba(255,255,255,0.08)",
            padding: "8px 16px",
            borderRadius: "8px",
          }}
        >
          完了 ({completedJobs.length})
        </button>
        <button
          onClick={() => setActiveTab("FAILED")}
          className="btn"
          style={{
            background: activeTab === "FAILED" ? "var(--accent)" : "rgba(255,255,255,0.08)",
            padding: "8px 16px",
            borderRadius: "8px",
          }}
        >
          失敗 ({failedJobs.length})
        </button>
        <button
          onClick={() => setActiveTab("SCHEDULE")}
          className="btn"
          style={{
            background: activeTab === "SCHEDULE" ? "#3b82f6" : "rgba(59, 130, 246, 0.15)",
            color: activeTab === "SCHEDULE" ? "#fff" : "#60a5fa",
            padding: "8px 16px",
            borderRadius: "8px",
          }}
        >
          📅 スケジュール & 稼働状況
        </button>
        <button
          onClick={() => setActiveTab("STOCKS")}
          className="btn"
          style={{
            background: activeTab === "STOCKS" ? "#8b5cf6" : "rgba(139, 92, 246, 0.15)",
            color: activeTab === "STOCKS" ? "#fff" : "#a78bfa",
            padding: "8px 16px",
            borderRadius: "8px",
          }}
        >
          📦 引用候補ストック ({stocks.length})
        </button>
      </div>

      {/* Tab: SCHEDULE */}
      {activeTab === "SCHEDULE" && (
        <div className="glass-panel" style={{ padding: "24px", borderRadius: "12px", marginBottom: "24px" }}>
          <h2 style={{ fontSize: "1.3rem", fontWeight: "bold", marginBottom: "16px" }}>📅 アカウント運行スケジュール & 安全設定</h2>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "16px", marginBottom: "20px" }}>
            <div style={{ background: "rgba(0,0,0,0.3)", padding: "16px", borderRadius: "8px" }}>
              <div style={{ color: "var(--text-muted)", fontSize: "0.85rem" }}>稼働状態</div>
              <div style={{ fontSize: "1.4rem", fontWeight: "bold", color: account.isActive ? "#10b981" : "#ef4444" }}>
                {account.isActive ? "稼働中 (ACTIVE)" : "停止中 (INACTIVE)"}
              </div>
            </div>
            <div style={{ background: "rgba(0,0,0,0.3)", padding: "16px", borderRadius: "8px" }}>
              <div style={{ color: "var(--text-muted)", fontSize: "0.85rem" }}>通常自動投稿 (Auto Threads)</div>
              <div style={{ fontSize: "1.4rem", fontWeight: "bold", color: account.normalPostEnabled ? "#10b981" : "var(--text-muted)" }}>
                {account.normalPostEnabled ? `ON (${account.normalPostInterval}分±${account.normalPostFluctuation}分)` : "OFF"}
              </div>
              <div style={{ fontSize: "0.8rem", color: "var(--text-muted)", marginTop: "4px" }}>
                未投稿ストック: {account.normalPostStocks?.length || 0}件
              </div>
            </div>
            <div style={{ background: "rgba(0,0,0,0.3)", padding: "16px", borderRadius: "8px" }}>
              <div style={{ color: "var(--text-muted)", fontSize: "0.85rem" }}>追撃自動リプライ / 引用投稿</div>
              <div style={{ fontSize: "1.4rem", fontWeight: "bold", color: account.autoReplyEnabled ? "#3b82f6" : "var(--text-muted)" }}>
                {account.autoReplyEnabled ? "ON" : "OFF"}
              </div>
              <div style={{ fontSize: "0.8rem", color: "var(--text-muted)", marginTop: "4px" }}>
                監視ターゲット: {account.targetAccounts?.length || 0}件 / 引用ストック: {stocks.length}件
              </div>
            </div>
            <div style={{ background: "rgba(0,0,0,0.3)", padding: "16px", borderRadius: "8px" }}>
              <div style={{ color: "var(--text-muted)", fontSize: "0.85rem" }}>API制限・稼働時間帯</div>
              <div style={{ fontSize: "1.2rem", fontWeight: "bold" }}>
                {account.postStartHour}:00 〜 {account.postEndHour}:00 JST
              </div>
              <div style={{ fontSize: "0.8rem", color: "var(--text-muted)", marginTop: "4px" }}>
                本日送信: {account.dailyPostCount} 件 (安全上限: {account.dailyApiLimit} 件/日)
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tab: STOCKS */}
      {activeTab === "STOCKS" && (
        <div className="glass-panel" style={{ padding: "24px", borderRadius: "12px", marginBottom: "24px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "16px" }}>
            <h2 style={{ fontSize: "1.3rem", fontWeight: "bold" }}>📦 蓄積済み引用候補ストック (TargetTweetStock)</h2>
            <span style={{ fontSize: "0.9rem", color: "var(--text-muted)" }}>合計: {stocks.length}件</span>
          </div>
          {stocks.length === 0 ? (
            <p style={{ color: "var(--text-muted)", textAlign: "center", padding: "40px" }}>蓄積された引用候補ツイートはありません。</p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
              {stocks.map((s: any) => (
                <div
                  key={s.id}
                  style={{
                    background: "rgba(0,0,0,0.3)",
                    border: "1px solid rgba(255,255,255,0.08)",
                    borderRadius: "8px",
                    padding: "16px",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "flex-start",
                  }}
                >
                  <div style={{ flex: 1, marginRight: "16px" }}>
                    <div style={{ display: "flex", gap: "8px", alignItems: "center", marginBottom: "6px" }}>
                      <span style={{ fontWeight: "bold", color: "#60a5fa" }}>@{s.targetHandle}</span>
                      <span style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>ID: {s.tweetId}</span>
                      <span
                        style={{
                          fontSize: "0.75rem",
                          padding: "2px 8px",
                          borderRadius: "10px",
                          background: s.isQuoted ? "rgba(16, 185, 129, 0.2)" : "rgba(245, 158, 11, 0.2)",
                          color: s.isQuoted ? "#10b981" : "#f59e0b",
                        }}
                      >
                        {s.isQuoted ? "引用済み" : "未引用 (ストック中)"}
                      </span>
                    </div>
                    <p style={{ fontSize: "0.9rem", whiteSpace: "pre-wrap", color: "rgba(255,255,255,0.9)" }}>{s.text}</p>
                  </div>
                  <button
                    onClick={() => handleDeleteStock(s.id)}
                    className="btn"
                    style={{ background: "rgba(239, 68, 68, 0.2)", color: "#ef4444", padding: "6px 12px", borderRadius: "6px", fontSize: "0.85rem" }}
                  >
                    削除
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Tab: Jobs List */}
      {activeTab !== "SCHEDULE" && activeTab !== "STOCKS" && (
        <div className="glass-panel" style={{ padding: "24px", borderRadius: "12px" }}>
          {displayedJobs().length === 0 ? (
            <p style={{ color: "var(--text-muted)", textAlign: "center", padding: "40px" }}>該当するジョブはありません。</p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
              {displayedJobs().map((job: any) => {
                const guide = getErrorGuide(job.errorCode, job.errorMessage);
                const isManualReq = job.errorCode === "MANUAL_VERIFICATION_REQUIRED";
                const payload = job.payload || {};

                return (
                  <div
                    key={job.id}
                    style={{
                      background: isManualReq ? "rgba(239, 68, 68, 0.08)" : "rgba(0,0,0,0.3)",
                      border: isManualReq ? "1px solid rgba(239, 68, 68, 0.4)" : "1px solid rgba(255,255,255,0.08)",
                      borderRadius: "10px",
                      padding: "18px",
                    }}
                  >
                    {/* Header */}
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "12px" }}>
                      <div>
                        <div style={{ display: "flex", gap: "8px", alignItems: "center", marginBottom: "4px" }}>
                          <span style={{ fontWeight: "bold", fontSize: "1rem" }}>
                            {job.jobType === "NORMAL_POST" && "📝 通常ポスト"}
                            {job.jobType === "NORMAL_REPLY" && "💬 スレッドリプライ"}
                            {job.jobType === "QUOTE_POST" && "🎯 引用ポスト"}
                            {job.jobType === "BUZZ_REPLY" && (
                              (job.payload?.jobSubtype === "BUZZ_MEASUREMENT" || job.payload?.extra?.isBuzzMeasurement || job.payload?.content?.startsWith?.("[BuzzMeasure]"))
                                ? "📊 バズ測定・監視"
                                : "⚡ バズ追撃リプライ"
                            )}
                            {job.jobType === "VIDEO_POST" && "🎥 動画ポスト"}
                          </span>
                          <span
                            style={{
                              fontSize: "0.75rem",
                              padding: "2px 8px",
                              borderRadius: "12px",
                              background:
                                job.status === "COMPLETED"
                                  ? "rgba(16, 185, 129, 0.2)"
                                  : job.status === "FAILED"
                                  ? "rgba(239, 68, 68, 0.2)"
                                  : job.status === "PROCESSING"
                                  ? "rgba(59, 130, 246, 0.2)"
                                  : "rgba(245, 158, 11, 0.2)",
                              color:
                                job.status === "COMPLETED"
                                  ? "#10b981"
                                  : job.status === "FAILED"
                                  ? "#ef4444"
                                  : job.status === "PROCESSING"
                                  ? "#60a5fa"
                                  : "#f59e0b",
                            }}
                          >
                            {job.status}
                          </span>
                          {job.errorCode && (
                            <span
                              style={{
                                fontSize: "0.75rem",
                                padding: "2px 8px",
                                borderRadius: "12px",
                                background: guide.badgeBg,
                                color: guide.badgeColor,
                                fontWeight: "bold",
                              }}
                            >
                              {job.errorCode}
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: "0.8rem", color: "var(--text-muted)" }}>
                          予定: {new Date(job.scheduledAt).toLocaleString("ja-JP")} | 試行回数: {job.attemptCount}/{job.maxAttempts}
                          {job.publishedTweetId && ` | 投稿ID: ${job.publishedTweetId}`}
                        </div>
                      </div>

                      {/* Action buttons */}
                      <div style={{ display: "flex", gap: "8px" }}>
                        {isManualReq ? (
                          <button
                            onClick={() => setSelectedJobForModal(job)}
                            className="btn"
                            style={{
                              background: "#ef4444",
                              color: "#fff",
                              fontWeight: "bold",
                              padding: "6px 14px",
                              borderRadius: "6px",
                              fontSize: "0.85rem",
                            }}
                          >
                            手動確認・安全解決
                          </button>
                        ) : (
                          <>
                            {job.status === "FAILED" && (
                              <button
                                onClick={() => handleAction("retry", job.id)}
                                disabled={isActing}
                                className="btn"
                                style={{ background: "rgba(59, 130, 246, 0.2)", color: "#60a5fa", padding: "6px 12px", borderRadius: "6px", fontSize: "0.85rem" }}
                              >
                                再試行
                              </button>
                            )}
                            {(job.status === "PENDING" || job.status === "FAILED") && (
                              <button
                                onClick={() => handleAction("cancel", job.id)}
                                disabled={isActing}
                                className="btn"
                                style={{ background: "rgba(255,255,255,0.1)", padding: "6px 12px", borderRadius: "6px", fontSize: "0.85rem" }}
                              >
                                取消
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>

                    {/* Content Preview */}
                    <div style={{ background: "rgba(0,0,0,0.2)", padding: "12px", borderRadius: "6px", fontSize: "0.88rem", marginBottom: "8px" }}>
                      <div style={{ color: "rgba(255,255,255,0.9)", whiteSpace: "pre-wrap" }}>
                        {payload.content || "(本文なし)"}
                      </div>
                      {payload.mediaUrls && payload.mediaUrls.length > 0 && (
                        <div style={{ fontSize: "0.75rem", color: "#60a5fa", marginTop: "4px" }}>
                          📎 メディア: {payload.mediaUrls.join(", ")}
                        </div>
                      )}
                      {payload.targetTweetId && (
                        <div style={{ fontSize: "0.75rem", color: "#a78bfa", marginTop: "4px" }}>
                          🎯 引用/リプライ対象ID: {payload.targetTweetId} {payload.targetHandle && `(@${payload.targetHandle})`}
                        </div>
                      )}
                    </div>

                    {/* Error / Guide Box if any */}
                    {job.errorMessage && (
                      <div
                        style={{
                          background: guide.badgeBg,
                          borderLeft: `4px solid ${guide.badgeColor}`,
                          padding: "10px 14px",
                          borderRadius: "4px",
                          fontSize: "0.85rem",
                        }}
                      >
                        <div style={{ fontWeight: "bold", color: guide.badgeColor, marginBottom: "2px" }}>
                          {guide.title}
                        </div>
                        <div style={{ color: "rgba(255,255,255,0.85)", marginBottom: "4px" }}>{job.errorMessage}</div>
                        <div style={{ color: "rgba(255,255,255,0.65)", fontSize: "0.8rem" }}>👉 対処: {guide.action}</div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Manual Verification Modal */}
      {selectedJobForModal && (
        <div
          style={{
            position: "fixed",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: "rgba(0,0,0,0.75)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 9999,
            padding: "20px",
          }}
        >
          <div
            className="glass-panel"
            style={{
              background: "#1e1e24",
              borderRadius: "16px",
              padding: "28px",
              maxWidth: "600px",
              width: "100%",
              border: "1px solid rgba(239, 68, 68, 0.5)",
            }}
          >
            <h3 style={{ fontSize: "1.3rem", fontWeight: "bold", color: "#ef4444", marginBottom: "12px" }}>
              🚨 要手動確認ジョブの安全解決
            </h3>
            <p style={{ fontSize: "0.9rem", color: "rgba(255,255,255,0.8)", marginBottom: "16px" }}>
              このジョブは通信切断直後の照合上限に達したため、二重投稿防止ガードにより自動再送を停止しています。
            </p>

            <div style={{ background: "rgba(0,0,0,0.3)", padding: "14px", borderRadius: "8px", fontSize: "0.85rem", marginBottom: "20px" }}>
              <div style={{ color: "var(--text-muted)", marginBottom: "4px" }}>投稿予定だった本文:</div>
              <div style={{ whiteSpace: "pre-wrap", color: "#fff" }}>{selectedJobForModal.payload?.content}</div>
            </div>

            <div style={{ borderTop: "1px solid rgba(255,255,255,0.1)", paddingTop: "16px", marginBottom: "20px" }}>
              <div style={{ fontWeight: "bold", marginBottom: "8px" }}>選択肢A: X側に投稿されていた場合</div>
              <p style={{ fontSize: "0.85rem", color: "var(--text-muted)", marginBottom: "8px" }}>
                タイムラインに既にツイートが存在する場合は、投稿済みとして完了（COMPLETED）に切り替えます。
              </p>
              <div style={{ display: "flex", gap: "8px" }}>
                <input
                  type="text"
                  placeholder="投稿Tweet ID (任意)"
                  value={manualTweetId}
                  onChange={(e) => setManualTweetId(e.target.value)}
                  style={{ flex: 1, padding: "8px 12px", borderRadius: "6px", background: "rgba(0,0,0,0.3)", border: "1px solid rgba(255,255,255,0.2)", color: "#fff" }}
                />
                <button
                  onClick={() => handleAction("mark_completed", selectedJobForModal.id)}
                  disabled={isActing}
                  className="btn"
                  style={{ background: "#10b981", color: "#fff", fontWeight: "bold", padding: "8px 16px", borderRadius: "6px" }}
                >
                  投稿済みとして完了確定
                </button>
              </div>
            </div>

            <div style={{ borderTop: "1px solid rgba(255,255,255,0.1)", paddingTop: "16px", marginBottom: "20px" }}>
              <div style={{ fontWeight: "bold", marginBottom: "8px" }}>選択肢B: X側に投稿されていなかった場合（再送）</div>
              <p style={{ fontSize: "0.85rem", color: "var(--text-muted)", marginBottom: "8px" }}>
                二重投稿事故を防ぐため、タイムラインを確認した証明のチェックが必要です。
              </p>
              <label style={{ display: "flex", alignItems: "center", gap: "8px", cursor: "pointer", fontSize: "0.9rem", color: "#facc15" }}>
                <input
                  type="checkbox"
                  checked={verifiedNotPosted}
                  onChange={(e) => setVerifiedNotPosted(e.target.checked)}
                />
                Xタイムラインを確認し、未投稿であることを確認しました
              </label>
              <button
                onClick={() => handleAction("retry", selectedJobForModal.id)}
                disabled={!verifiedNotPosted || isActing}
                className="btn"
                style={{
                  marginTop: "12px",
                  background: verifiedNotPosted ? "#3b82f6" : "rgba(255,255,255,0.1)",
                  color: verifiedNotPosted ? "#fff" : "rgba(255,255,255,0.3)",
                  fontWeight: "bold",
                  padding: "8px 16px",
                  borderRadius: "6px",
                  width: "100%",
                }}
              >
                未投稿を確認して再キューイング
              </button>
            </div>

            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <button
                onClick={() => {
                  setSelectedJobForModal(null);
                  setVerifiedNotPosted(false);
                  setManualTweetId("");
                }}
                className="btn"
                style={{ background: "rgba(255,255,255,0.1)", padding: "8px 20px", borderRadius: "6px" }}
              >
                閉じる
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
