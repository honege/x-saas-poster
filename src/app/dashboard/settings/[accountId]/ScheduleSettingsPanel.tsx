"use client";

import React, { useState, useEffect } from "react";
import { Clock, Plus } from "lucide-react";
import {
  ScheduleSlot,
  DEFAULT_SCHEDULE_SLOTS,
  normalizeScheduleSlots,
} from "@/lib/queue/scheduleTypes";

export default function ScheduleSettingsPanel({ accountId }: { accountId: string }) {
  const [slots, setSlots] = useState<ScheduleSlot[]>(DEFAULT_SCHEDULE_SLOTS);
  const [isLoading, setIsLoading] = useState(false);
  const [message, setMessage] = useState<{ text: string; type: "success" | "error" } | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);

  // Account level settings
  const [normalPostEnabled, setNormalPostEnabled] = useState(false);
  const [normalPostOrder, setNormalPostOrder] = useState("SEQUENTIAL");
  const [normalPostFluctuation, setNormalPostFluctuation] = useState(15);

  useEffect(() => {
    let isMounted = true;

    // Load account settings and schedule slots in a single atomic request
    fetch(`/api/accounts/${accountId}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((acc) => {
        if (!isMounted || !acc) return;
        setNormalPostEnabled(Boolean(acc.normalPostEnabled));
        setNormalPostOrder(acc.normalPostOrder || "SEQUENTIAL");
        setNormalPostFluctuation(acc.normalPostFluctuation ?? 15);
        if (Array.isArray(acc.slots)) {
          setSlots(normalizeScheduleSlots(acc.slots, true));
        }
      })
      .catch((err) => {
        if (isMounted) console.error("Failed to load settings:", err);
      });

    return () => {
      isMounted = false;
    };
  }, [accountId]);

  const handleSave = async () => {
    setIsLoading(true);
    setMessage(null);
    const normalized = normalizeScheduleSlots(slots, false);
    try {
      // Atomic save of schedule slots and account config in 1 single request (eliminates lock contention)
      const res = await fetch(`/api/accounts/${accountId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slots: normalized,
          normalPostEnabled,
          normalPostOrder,
          normalPostFluctuation: Number(normalPostFluctuation),
        }),
      });

      const data = await res.json().catch(() => ({}));

      if (res.ok && (data.success || data.id)) {
        if (Array.isArray(data.slots)) {
          setSlots(normalizeScheduleSlots(data.slots, false));
        }
        setMessage({ text: "✓ スケジュールと投稿設定を保存しました", type: "success" });
      } else {
        setMessage({ text: data.error || "保存に失敗しました", type: "error" });
      }
    } catch (err: any) {
      setMessage({ text: "通信エラーが発生しました: " + (err?.message || ""), type: "error" });
    } finally {
      setIsLoading(false);
    }
  };

  const handleGenerateJobs = async () => {
    setIsGenerating(true);
    setMessage(null);
    const normalized = normalizeScheduleSlots(slots, true);
    try {
      const todayJst = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Tokyo" });
      const res = await fetch(`/api/accounts/${accountId}/schedule`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slots: normalized, action: "generate_jobs", dateJst: todayJst }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        const count = data.data?.scheduledCount ?? 0;
        const skipped = data.data?.skippedCount ?? 0;
        setMessage({
          text: `✓ 本日(${todayJst})の予約Jobを生成しました（生成: ${count}件、スキップ: ${skipped}件）`,
          type: "success",
        });
      } else {
        setMessage({ text: data.error || "Job生成に失敗しました", type: "error" });
      }
    } catch (err) {
      setMessage({ text: "通信エラーが発生しました", type: "error" });
    } finally {
      setIsGenerating(false);
    }
  };

  const updateSlot = (id: string, updates: Partial<ScheduleSlot>) => {
    setSlots((prev) => prev.map((s) => (s.id === id ? { ...s, ...updates } : s)));
  };

  const addSlot = (timeString: string = "15:00") => {
    const newId = `slot_${Date.now()}`;
    setSlots((prev) => [
      ...prev,
      { id: newId, time: timeString, postType: "NORMAL_POST", isEnabled: true },
    ]);
  };

  const removeSlot = (id: string) => {
    setSlots((prev) => prev.filter((s) => s.id !== id));
  };

  // Toggle hour in 24h grid
  const toggleHour = (hour: number) => {
    const hourPrefix = String(hour).padStart(2, "0");
    const existingIndex = slots.findIndex((s) => s.time.startsWith(hourPrefix + ":"));

    if (existingIndex >= 0) {
      // Toggle enable/disable or remove
      const existing = slots[existingIndex];
      if (existing.isEnabled) {
        updateSlot(existing.id, { isEnabled: false });
      } else {
        updateSlot(existing.id, { isEnabled: true });
      }
    } else {
      // Add new slot for this hour
      addSlot(`${hourPrefix}:00`);
    }
  };

  // Check if an hour is enabled
  const getHourState = (hour: number) => {
    const hourPrefix = String(hour).padStart(2, "0");
    const found = slots.find((s) => s.time.startsWith(hourPrefix + ":"));
    if (!found) return "empty";
    return found.isEnabled ? "active" : "disabled";
  };

  const activeSlotCount = slots.filter((s) => s.isEnabled).length;

  return (
    <div
      className="glass-panel"
      style={{
        marginBottom: "16px",
        border: "1px solid rgba(59, 130, 246, 0.35)",
        background: "rgba(15, 23, 42, 0.65)",
        padding: "16px",
        borderRadius: "16px",
      }}
    >
      {/* Title (Auto-Threads 18px heading / 20px icon parity) */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: "12px",
          flexWrap: "wrap",
          gap: "10px",
        }}
      >
        <div>
          <h2
            style={{
              fontSize: "18px",
              fontWeight: 700,
              color: "#60a5fa",
              margin: 0,
              display: "flex",
              alignItems: "center",
              gap: "8px",
            }}
          >
            <Clock size={20} color="#60a5fa" style={{ flexShrink: 0 }} />
            <span>投稿スケジュール設定（JST）</span>
          </h2>
          <p style={{ fontSize: "0.78rem", color: "#94a3b8", margin: "3px 0 0 0" }}>
            有効枠: <strong style={{ color: "#f8fafc" }}>{activeSlotCount}回/日</strong>
          </p>
        </div>

        <button
          type="button"
          onClick={() => addSlot("12:00")}
          style={{
            background: "rgba(59, 130, 246, 0.16)",
            color: "#93c5fd",
            border: "1px solid rgba(59, 130, 246, 0.38)",
            padding: "6px 12px",
            borderRadius: "10px",
            fontSize: "0.8rem",
            cursor: "pointer",
            fontWeight: 700,
            display: "inline-flex",
            alignItems: "center",
            gap: "4px",
          }}
        >
          <Plus size={14} />
          時刻を追加
        </button>
      </div>

      {/* Global Automation Config */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
          gap: "12px",
          padding: "12px",
          backgroundColor: "rgba(0, 0, 0, 0.22)",
          borderRadius: "12px",
          border: "1px solid rgba(255, 255, 255, 0.06)",
          marginBottom: "14px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px" }}>
          <div style={{ fontSize: "0.82rem", color: "#fde68a", fontWeight: 700 }}>自動投稿</div>
          <button
            type="button"
            role="switch"
            aria-checked={normalPostEnabled}
            aria-label="自動投稿を切り替え"
            onClick={() => setNormalPostEnabled(!normalPostEnabled)}
            className="at-onoff-pill"
            data-checked={normalPostEnabled ? "true" : "false"}
          >
            {normalPostEnabled ? "ON" : "OFF"}
          </button>
        </div>

        <div>
          <label style={{ display: "block", fontSize: "0.85rem", color: "#a1a1aa", marginBottom: "6px" }}>
            投稿順序
          </label>
          <select
            value={normalPostOrder}
            onChange={(e) => setNormalPostOrder(e.target.value)}
            style={{
              width: "100%",
              padding: "8px 12px",
              borderRadius: "6px",
              background: "rgba(0, 0, 0, 0.3)",
              border: "1px solid rgba(255, 255, 255, 0.15)",
              color: "#fff",
              fontSize: "0.9rem",
            }}
          >
            <option value="SEQUENTIAL">古い順に消化 (SEQUENTIAL)</option>
            <option value="RANDOM">ランダムに選定 (RANDOM)</option>
          </select>
        </div>

        <div>
          <label style={{ display: "block", fontSize: "0.85rem", color: "#a1a1aa", marginBottom: "6px" }}>
            時刻の揺らぎ (前後ランダム)
          </label>
          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            <span style={{ color: "#a1a1aa" }}>±</span>
            <input
              type="number"
              value={normalPostFluctuation}
              onChange={(e) => setNormalPostFluctuation(Number(e.target.value))}
              style={{
                width: "100%",
                padding: "8px 12px",
                borderRadius: "6px",
                background: "rgba(0, 0, 0, 0.3)",
                border: "1px solid rgba(255, 255, 255, 0.15)",
                color: "#fff",
                fontSize: "0.9rem",
              }}
            />
            <span style={{ color: "#a1a1aa", fontSize: "0.85rem" }}>分</span>
          </div>
        </div>
      </div>

      {/* 24-Hour Grid UI (Auto-Threads style) */}
      <div style={{ marginBottom: "20px" }}>
        <div style={{ fontSize: "0.9rem", fontWeight: "bold", color: "#fff", marginBottom: "8px" }}>
          📅 24時間クイック選択グリッド（クリックでON/OFF切り替え）
        </div>
        <div className="hours-24-grid">
          {Array.from({ length: 24 }, (_, h) => {
            const hourPrefix = String(h).padStart(2, "0");
            const found = slots.find((s) => s.time.startsWith(hourPrefix + ":"));
            const state = !found ? "empty" : found.isEnabled ? "active" : "disabled";
            const isActive = state === "active";
            const isDisabled = state === "disabled";

            const typeLabel = found
              ? found.postType?.startsWith("QUOTE")
                ? "引用"
                : found.postType === "BUZZ_POST"
                ? "拡散"
                : "通常"
              : "";

            return (
              <button
                key={h}
                type="button"
                onClick={() => toggleHour(h)}
                style={{
                  padding: "8px 4px",
                  borderRadius: "6px",
                  border: isActive
                    ? "1px solid #3b82f6"
                    : isDisabled
                    ? "1px dashed rgba(255, 255, 255, 0.2)"
                    : "1px solid rgba(255, 255, 255, 0.05)",
                  background: isActive
                    ? "linear-gradient(135deg, rgba(59, 130, 246, 0.42), rgba(37, 99, 235, 0.35))"
                    : isDisabled
                    ? "rgba(255, 255, 255, 0.03)"
                    : "rgba(0, 0, 0, 0.2)",
                  color: isActive ? "#fff" : isDisabled ? "#71717a" : "#a1a1aa",
                  fontSize: "0.8rem",
                  fontWeight: isActive ? "bold" : "normal",
                  cursor: "pointer",
                  textAlign: "center",
                  transition: "all 0.15s",
                }}
                title={`${h}:00 (クリックで切替)`}
              >
                {h}時
                <div style={{ fontSize: "0.65rem", marginTop: "2px" }}>
                  {isActive ? `${typeLabel}ON` : isDisabled ? "OFF" : "—"}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Slot Details List */}
      <div style={{ marginBottom: "20px" }}>
        <div style={{ fontSize: "0.9rem", fontWeight: "bold", color: "#fff", marginBottom: "8px" }}>
          ⚙️ 登録済み投稿枠一覧 ({slots.length}枠)
        </div>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "8px",
            maxHeight: "300px",
            overflowY: "auto",
          }}
        >
          {slots.map((slot) => (
            <div
              key={slot.id}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "8px 14px",
                borderRadius: "8px",
                background: "rgba(0, 0, 0, 0.25)",
                border: "1px solid rgba(255, 255, 255, 0.06)",
                gap: "12px",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                <input
                  type="checkbox"
                  checked={slot.isEnabled}
                  onChange={(e) => updateSlot(slot.id, { isEnabled: e.target.checked })}
                  style={{ width: "16px", height: "16px", cursor: "pointer" }}
                />
                <input
                  type="time"
                  value={slot.time}
                  onChange={(e) => updateSlot(slot.id, { time: e.target.value })}
                  style={{
                    background: "rgba(255, 255, 255, 0.05)",
                    border: "1px solid rgba(255, 255, 255, 0.15)",
                    color: "#fff",
                    padding: "4px 8px",
                    borderRadius: "4px",
                    fontSize: "0.9rem",
                  }}
                />
                <select
                  value={slot.postType || "NORMAL_POST"}
                  onChange={(e) => updateSlot(slot.id, { postType: e.target.value as any })}
                  style={{
                    fontSize: "0.8rem",
                    padding: "4px 8px",
                    borderRadius: "4px",
                    background: slot.postType === "NORMAL_POST"
                      ? "rgba(59, 130, 246, 0.2)"
                      : slot.postType === "BUZZ_POST"
                      ? "rgba(245, 158, 11, 0.2)"
                      : "rgba(168, 85, 247, 0.2)",
                    color: slot.postType === "NORMAL_POST"
                      ? "#93c5fd"
                      : slot.postType === "BUZZ_POST"
                      ? "#fcd34d"
                      : "#d8b4fe",
                    border: "1px solid rgba(255, 255, 255, 0.15)",
                    cursor: "pointer",
                  }}
                >
                  <option value="NORMAL_POST" style={{ background: "#1e293b", color: "#fff" }}>
                    📝 通常ストック投稿 (NORMAL_POST)
                  </option>
                  <option value="BUZZ_POST" style={{ background: "#1e293b", color: "#fff" }}>
                    🔥 拡散測定ストック投稿 (BUZZ_POST)
                  </option>
                  <option value="QUOTE_POST_NEWEST" style={{ background: "#1e293b", color: "#fff" }}>
                    💬 引用投稿 (QUOTE_POST)
                  </option>
                </select>

                {(slot.postType === "NORMAL_POST" || slot.postType === "BUZZ_POST") && (
                  <>
                    <select
                      value={slot.stockType || "ALL"}
                      onChange={(e) =>
                        updateSlot(slot.id, {
                          stockType: e.target.value as any,
                        })
                      }
                      aria-label="投稿ライン分類"
                      style={{
                        padding: "4px 8px",
                        fontSize: "0.8rem",
                        borderRadius: "6px",
                        background:
                          slot.stockType === "TEXT_B"
                            ? "rgba(16, 185, 129, 0.2)"
                            : slot.stockType === "MEDIA"
                            ? "rgba(245, 158, 11, 0.2)"
                            : "rgba(59, 130, 246, 0.2)",
                        color:
                          slot.stockType === "TEXT_B"
                            ? "#6ee7b7"
                            : slot.stockType === "MEDIA"
                            ? "#fcd34d"
                            : "#93c5fd",
                        border: "1px solid rgba(255, 255, 255, 0.15)",
                        cursor: "pointer",
                      }}
                    >
                      <option value="ALL" style={{ background: "#1e293b", color: "#fff" }}>全分類</option>
                      <option value="TEXT_A" style={{ background: "#1e293b", color: "#fff" }}>テキストA</option>
                      <option value="TEXT_B" style={{ background: "#1e293b", color: "#fff" }}>テキストB</option>
                      <option value="MEDIA" style={{ background: "#1e293b", color: "#fff" }}>メディア</option>
                    </select>
                    <select
                      value={slot.order || ""}
                      onChange={(e) =>
                        updateSlot(slot.id, {
                          order: (e.target.value || undefined) as any,
                        })
                      }
                      aria-label="枠ごとの投稿順序"
                      style={{
                        padding: "4px 8px",
                        fontSize: "0.8rem",
                        borderRadius: "6px",
                        background: "rgba(15, 23, 42, 0.7)",
                        color: "#e2e8f0",
                        border: "1px solid rgba(255, 255, 255, 0.15)",
                        cursor: "pointer",
                      }}
                    >
                      <option value="" style={{ background: "#1e293b", color: "#fff" }}>順序: 既定</option>
                      <option value="SEQUENTIAL" style={{ background: "#1e293b", color: "#fff" }}>古い順</option>
                      <option value="RANDOM" style={{ background: "#1e293b", color: "#fff" }}>ランダム</option>
                    </select>
                  </>
                )}
              </div>

              <button
                type="button"
                onClick={() => removeSlot(slot.id)}
                style={{
                  background: "none",
                  border: "none",
                  color: "#ef4444",
                  cursor: "pointer",
                  fontSize: "0.9rem",
                  padding: "4px 8px",
                }}
              >
                ✕ 削除
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* Message Banner */}
      {message && (
        <div
          style={{
            padding: "10px 14px",
            borderRadius: "6px",
            marginBottom: "16px",
            backgroundColor:
              message.type === "success"
                ? "rgba(16, 185, 129, 0.15)"
                : "rgba(239, 68, 68, 0.15)",
            border:
              message.type === "success"
                ? "1px solid rgba(16, 185, 129, 0.3)"
                : "1px solid rgba(239, 68, 68, 0.3)",
            color: message.type === "success" ? "#34d399" : "#f87171",
            fontSize: "0.9rem",
          }}
        >
          {message.text}
        </div>
      )}

      {/* Action Buttons */}
      <div style={{ display: "flex", gap: "12px", justifyContent: "flex-end" }}>
        <button
          type="button"
          onClick={handleGenerateJobs}
          disabled={isGenerating || activeSlotCount === 0}
          style={{
            padding: "10px 18px",
            borderRadius: "8px",
            background: "rgba(255, 255, 255, 0.08)",
            border: "1px solid rgba(255, 255, 255, 0.2)",
            color: "#fff",
            fontSize: "0.9rem",
            fontWeight: "bold",
            cursor: isGenerating || activeSlotCount === 0 ? "not-allowed" : "pointer",
          }}
        >
          {isGenerating ? "生成中..." : "⚡ 本日の予約Jobを即時生成"}
        </button>

        <button
          type="button"
          onClick={handleSave}
          disabled={isLoading}
          style={{
            padding: "10px 22px",
            borderRadius: "8px",
            background: "linear-gradient(135deg, #3b82f6, #2563eb)",
            border: "none",
            color: "#fff",
            fontSize: "0.9rem",
            fontWeight: "bold",
            cursor: isLoading ? "not-allowed" : "pointer",
          }}
        >
          {isLoading ? "保存中..." : "💾 スケジュール設定を保存"}
        </button>
      </div>
    </div>
  );
}
