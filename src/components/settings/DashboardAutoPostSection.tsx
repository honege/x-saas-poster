"use client";

import React, { useState, useEffect, useCallback, useRef } from "react";
import { Clock, ChevronDown, Plus, Trash2, Save, Loader2 } from "lucide-react";
import { ScheduleSlot, normalizeScheduleSlots } from "@/lib/queue/scheduleTypes";

type Props = {
  accountId: string;
  isAutoPostEnabled: boolean;
  togglingPost: boolean;
  toggleFeedback?: { text: string; type: "success" | "error" } | null;
  onToggleAutoPost: () => void;
  onSaved?: () => void;
};

type BSlotItem = {
  id: string;
  dayOfWeek: number | "";
  time: string;
};

const WEEKDAY_LABELS = ["日曜", "月曜", "火曜", "水曜", "木曜", "金曜", "土曜"];

const TIME_OPTIONS_5M: string[] = Array.from({ length: 288 }, (_, i) => {
  const h = Math.floor(i / 12);
  const m = (i % 12) * 5;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
});

function isBLineSlot(slot: ScheduleSlot): boolean {
  return slot.stockType === "TEXT_B" && typeof slot.dayOfWeek === "number";
}

/**
 * Direct transplant of Auto-Threads `AccountSettingsCard.tsx` Auto-Post section (X-Driver navy/blue palette).
 * - When OFF: renders STRICTLY ONE single row (`Clock` + `自動投稿設定` + `OFF` pill button). Zero extra lines or blank space.
 * - When ON: immediately shows ① 投稿順序 ② 時間別投稿設定（24時間） ③ 投稿時間の揺らぎ ④ B投稿｜毎週の予約 ⑤ 変更を保存する.
 */
export function DashboardAutoPostSection({
  accountId,
  isAutoPostEnabled,
  togglingPost,
  toggleFeedback,
  onToggleAutoPost,
  onSaved,
}: Props) {
  const [normalPostOrder, setNormalPostOrder] = useState<"SEQUENTIAL" | "RANDOM">("SEQUENTIAL");
  const [normalPostFluctuation, setNormalPostFluctuation] = useState<number>(15);
  const [regularSlots, setRegularSlots] = useState<ScheduleSlot[]>([]);
  const [bSchedule, setBSchedule] = useState<BSlotItem[]>([]);
  const [isHourlyOpen, setIsHourlyOpen] = useState(false);
  const [loadingSettings, setLoadingSettings] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<{ text: string; type: "success" | "error" } | null>(null);
  const loadedForRef = useRef<string | null>(null);

  const loadAccountSettings = useCallback(async (targetId: string) => {
    if (!targetId) return;
    setLoadingSettings(true);
    setSaveMessage(null);
    try {
      const res = await fetch(`/api/accounts/${encodeURIComponent(targetId)}`);
      if (!res.ok) return;
      const acc = await res.json();
      if (loadedForRef.current !== targetId) return;

      setNormalPostOrder(acc.normalPostOrder === "RANDOM" ? "RANDOM" : "SEQUENTIAL");
      setNormalPostFluctuation(
        typeof acc.normalPostFluctuation === "number" && !Number.isNaN(acc.normalPostFluctuation)
          ? acc.normalPostFluctuation
          : 15
      );
      const allSlots = normalizeScheduleSlots(acc.slots, false);
      const bSlots = allSlots
        .filter(isBLineSlot)
        .map((s) => ({
          id: s.id,
          dayOfWeek: typeof s.dayOfWeek === "number" ? s.dayOfWeek : ("" as const),
          time: s.time || "",
        }));
      const aAndOtherSlots = allSlots.filter((s) => !isBLineSlot(s));
      setRegularSlots(aAndOtherSlots);
      setBSchedule(bSlots);
    } catch {
      // keep existing state cleanly
    } finally {
      if (loadedForRef.current === targetId) {
        setLoadingSettings(false);
      }
    }
  }, []);

  // Load details ONLY when ON (zero extra fetch when OFF) or when switching accounts while ON
  useEffect(() => {
    loadedForRef.current = accountId;
    setIsHourlyOpen(false);
    setSaveMessage(null);
    if (isAutoPostEnabled && accountId) {
      loadAccountSettings(accountId);
    }
  }, [accountId, isAutoPostEnabled, loadAccountSettings]);

  const activeHours = regularSlots
    .filter((s) => s.isEnabled && (s.postType === "NORMAL_POST" || s.postType === "BUZZ_POST"))
    .map((s) => parseInt(s.time.split(":")[0], 10))
    .filter((h) => !Number.isNaN(h));

  const toggleHourSlot = (hour: number) => {
    const hh = String(hour).padStart(2, "0");
    const idx = regularSlots.findIndex((s) => s.time.startsWith(`${hh}:`) && (s.postType === "NORMAL_POST" || s.postType === "BUZZ_POST"));
    if (idx >= 0) {
      setRegularSlots((prev) => prev.map((s, i) => (i === idx ? { ...s, isEnabled: !s.isEnabled } : s)));
    } else {
      setRegularSlots((prev) => [
        ...prev,
        { id: `slot_${hh}00_${Date.now()}`, time: `${hh}:00`, postType: "NORMAL_POST", stockType: "TEXT_A", isEnabled: true },
      ]);
    }
  };

  const updateHourStockType = (hour: number, stockType: "TEXT_A" | "MEDIA" | "ALL") => {
    const hh = String(hour).padStart(2, "0");
    setRegularSlots((prev) => {
      const idx = prev.findIndex((s) => s.time.startsWith(`${hh}:`) && (s.postType === "NORMAL_POST" || s.postType === "BUZZ_POST"));
      if (idx >= 0) {
        return prev.map((s, i) => (i === idx ? { ...s, stockType } : s));
      }
      return [...prev, { id: `slot_${hh}00_${Date.now()}`, time: `${hh}:00`, postType: "NORMAL_POST", stockType, isEnabled: true }];
    });
  };

  const handleAddBSlot = () => {
    setBSchedule((prev) => [...prev, { id: `bslot_${Date.now()}_${prev.length}`, dayOfWeek: "", time: "" }]);
  };

  const handleUpdateBSlot = (idx: number, field: "dayOfWeek" | "time", value: number | "" | string) => {
    setBSchedule((prev) => prev.map((item, i) => (i === idx ? { ...item, [field]: value } : item)));
  };

  const handleRemoveBSlot = (idx: number) => {
    setBSchedule((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSaveSettings = async () => {
    if (!accountId || saving || togglingPost) return;
    setSaving(true);
    setSaveMessage(null);
    try {
      const bSlotsNormalized: ScheduleSlot[] = bSchedule
        .filter((b) => typeof b.dayOfWeek === "number" && b.time !== "")
        .map((b, i) => ({
          id: b.id || `bslot_${i + 1}`,
          time: b.time,
          postType: "NORMAL_POST",
          stockType: "TEXT_B",
          dayOfWeek: b.dayOfWeek as number,
          isEnabled: true,
        }));

      const mergedSlots = normalizeScheduleSlots([...regularSlots, ...bSlotsNormalized], false);

      const res = await fetch(`/api/accounts/${encodeURIComponent(accountId)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          normalPostOrder,
          normalPostFluctuation: Math.max(0, Math.min(120, Number(normalPostFluctuation) || 0)),
          slots: mergedSlots,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && (data.success || data.id)) {
        setSaveMessage({ text: "✓ 設定を保存しました", type: "success" });
        setTimeout(() => setSaveMessage((m) => (m?.type === "success" ? null : m)), 3500);
        onSaved?.();
      } else {
        setSaveMessage({ text: data.error || "保存に失敗しました", type: "error" });
      }
    } catch {
      setSaveMessage({ text: "通信エラー: 保存できませんでした", type: "error" });
    } finally {
      setSaving(false);
    }
  };

  const configuredBCount = bSchedule.filter((s) => typeof s.dayOfWeek === "number" && s.time !== "").length;

  return (
    <div className="at-section-row">
      {/* STRICT 1-ROW HEADER (When OFF, NOTHING ELSE renders below this line!) */}
      <div className="at-section-header">
        <h3 className="at-section-title" style={{ color: "#fcd34d" }}>
          <Clock size={20} color="#fbbf24" style={{ flexShrink: 0 }} />
          <span>自動投稿設定</span>
        </h3>
        <button
          type="button"
          role="switch"
          aria-checked={isAutoPostEnabled}
          aria-label="自動投稿を切り替え"
          onClick={onToggleAutoPost}
          disabled={togglingPost || saving}
          className="at-onoff-pill"
          data-checked={isAutoPostEnabled ? "true" : "false"}
        >
          {togglingPost ? "…" : isAutoPostEnabled ? "ON" : "OFF"}
        </button>
      </div>

      {/* Transient error feedback on toggle failure only */}
      {toggleFeedback?.type === "error" && (
        <div style={{ fontSize: "0.74rem", marginTop: "6px", fontWeight: 600, color: "#f87171" }}>
          {toggleFeedback.text}
        </div>
      )}

      {/* Detailed settings: auto-expanded ONLY when ON (Auto-Threads AccountSettingsCard parity) */}
      {isAutoPostEnabled && (
        <div style={{ marginTop: "12px", display: "flex", flexDirection: "column", gap: "12px" }}>
          {loadingSettings ? (
            <div style={{ padding: "10px", textAlign: "center", fontSize: "0.78rem", color: "#94a3b8", display: "flex", alignItems: "center", justifyContent: "center", gap: "6px" }}>
              <Loader2 size={14} style={{ animation: "spin 1s linear infinite" }} />
              設定を読み込み中…
            </div>
          ) : (
            <>
              {/* ① 投稿順序 */}
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "8px",
                  padding: "10px",
                  borderRadius: "12px",
                  background: "rgba(255, 255, 255, 0.02)",
                  border: "1px solid rgba(255, 255, 255, 0.06)",
                }}
              >
                <label style={{ fontSize: "0.78rem", fontWeight: 600, color: "#94a3b8", flexShrink: 0 }}>
                  投稿順序:
                </label>
                <div style={{ position: "relative", flex: 1, maxWidth: "200px" }}>
                  <select
                    value={normalPostOrder}
                    onChange={(e) => setNormalPostOrder(e.target.value === "RANDOM" ? "RANDOM" : "SEQUENTIAL")}
                    style={{
                      width: "100%",
                      appearance: "none",
                      background: "rgba(0, 0, 0, 0.4)",
                      border: "1px solid rgba(255, 255, 255, 0.12)",
                      borderRadius: "8px",
                      padding: "6px 26px 6px 10px",
                      fontSize: "0.78rem",
                      fontWeight: 600,
                      color: "#f8fafc",
                      cursor: "pointer",
                    }}
                  >
                    <option value="SEQUENTIAL" style={{ background: "#0f172a" }}>古い順</option>
                    <option value="RANDOM" style={{ background: "#0f172a" }}>ランダム</option>
                  </select>
                  <ChevronDown
                    size={14}
                    style={{ position: "absolute", right: "8px", top: "50%", transform: "translateY(-50%)", color: "#94a3b8", pointerEvents: "none" }}
                  />
                </div>
              </div>

              {/* ② 時間別投稿設定（24時間） - Collapsible */}
              <div className="at-accordion">
                <button
                  type="button"
                  onClick={() => setIsHourlyOpen((prev) => !prev)}
                  aria-expanded={isHourlyOpen}
                  className="at-accordion-trigger"
                >
                  <span style={{ fontSize: "0.78rem", fontWeight: 700, color: "#e2e8f0", display: "flex", alignItems: "center", gap: "6px" }}>
                    <Clock size={14} color="#60a5fa" />
                    時間別投稿設定（24時間）
                  </span>
                  <ChevronDown
                    size={16}
                    color="#94a3b8"
                    style={{ transform: isHourlyOpen ? "rotate(180deg)" : "rotate(0deg)", transition: "transform 0.2s ease", flexShrink: 0 }}
                  />
                </button>
                {isHourlyOpen && (
                  <div className="at-accordion-body" style={{ maxHeight: "260px", overflowY: "auto", display: "flex", flexDirection: "column", gap: "6px" }}>
                    {Array.from({ length: 24 }, (_, hour) => {
                      const hh = String(hour).padStart(2, "0");
                      const slot = regularSlots.find((s) => s.time.startsWith(`${hh}:`) && (s.postType === "NORMAL_POST" || s.postType === "BUZZ_POST"));
                      const isActive = Boolean(slot?.isEnabled);
                      const stVal = slot?.stockType === "MEDIA" ? "MEDIA" : slot?.stockType === "ALL" ? "ALL" : "TEXT_A";
                      return (
                        <div
                          key={hour}
                          style={{
                            padding: "6px 8px",
                            borderRadius: "8px",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: "8px",
                            fontSize: "0.75rem",
                            background: isActive ? "rgba(15, 23, 42, 0.8)" : "rgba(15, 23, 42, 0.4)",
                            border: isActive ? "1px solid rgba(59, 130, 246, 0.35)" : "1px solid rgba(255, 255, 255, 0.05)",
                            opacity: isActive ? 1 : 0.55,
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => toggleHourSlot(hour)}
                            style={{
                              padding: "4px 8px",
                              borderRadius: "6px",
                              fontSize: "0.74rem",
                              fontWeight: 700,
                              cursor: "pointer",
                              border: isActive ? "1px solid rgba(59, 130, 246, 0.5)" : "1px solid rgba(255, 255, 255, 0.1)",
                              background: isActive ? "rgba(59, 130, 246, 0.2)" : "rgba(0, 0, 0, 0.35)",
                              color: isActive ? "#93c5fd" : "#94a3b8",
                            }}
                          >
                            {isActive ? "☑" : "☐"} {hh}:00
                          </button>
                          <select
                            value={stVal}
                            onChange={(e) => updateHourStockType(hour, e.target.value as "TEXT_A" | "MEDIA" | "ALL")}
                            aria-label={`${hh}時の分類`}
                            style={{
                              background: "rgba(0, 0, 0, 0.4)",
                              border: "1px solid rgba(255, 255, 255, 0.14)",
                              borderRadius: "6px",
                              padding: "3px 6px",
                              fontSize: "0.74rem",
                              color: "#f8fafc",
                              fontWeight: 600,
                            }}
                          >
                            <option value="TEXT_A" style={{ background: "#0f172a" }}>テキストA</option>
                            <option value="MEDIA" style={{ background: "#0f172a" }}>メディア</option>
                            <option value="ALL" style={{ background: "#0f172a" }}>全分類</option>
                          </select>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* ③ 投稿時間の揺らぎ */}
              <div style={{ padding: "10px", borderRadius: "10px", background: "rgba(255, 255, 255, 0.04)", border: "1px solid rgba(255, 255, 255, 0.08)" }}>
                <label style={{ display: "block", fontSize: "0.76rem", fontWeight: 600, color: "#cbd5e1", marginBottom: "6px" }}>
                  投稿時間の揺らぎ（ランダムなズレ）
                </label>
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <input
                    type="number"
                    min={0}
                    max={120}
                    value={normalPostFluctuation}
                    onChange={(e) => setNormalPostFluctuation(e.target.value === "" ? 0 : parseInt(e.target.value, 10))}
                    style={{
                      width: "76px",
                      padding: "5px 8px",
                      borderRadius: "8px",
                      background: "rgba(0, 0, 0, 0.4)",
                      border: "1px solid rgba(255, 255, 255, 0.14)",
                      color: "#f8fafc",
                      fontSize: "0.86rem",
                      fontWeight: 700,
                      textAlign: "center",
                    }}
                  />
                  <span style={{ fontSize: "0.76rem", color: "#94a3b8" }}>分（0で無効）</span>
                </div>
              </div>

              {/* ④ B投稿｜毎週の予約 (Direct Auto-Threads AccountSettingsCard transplant) */}
              <div style={{ paddingTop: "12px", borderTop: "1px solid rgba(255, 255, 255, 0.1)", display: "flex", flexDirection: "column", gap: "8px" }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "6px", minWidth: 0 }}>
                    <Clock size={15} color="#34d399" style={{ flexShrink: 0 }} />
                    <span style={{ fontSize: "0.85rem", fontWeight: 700, color: "#f8fafc", whiteSpace: "nowrap" }}>
                      B投稿｜毎週の予約
                    </span>
                    <span
                      style={{
                        fontSize: "10px",
                        padding: "1px 6px",
                        borderRadius: "4px",
                        background: "rgba(16, 185, 129, 0.18)",
                        border: "1px solid rgba(16, 185, 129, 0.3)",
                        color: "#6ee7b7",
                        fontWeight: 700,
                        whiteSpace: "nowrap",
                      }}
                    >
                      Bライン専用
                    </span>
                  </div>
                  <span style={{ fontSize: "0.72rem", color: "#94a3b8", whiteSpace: "nowrap" }}>
                    {configuredBCount}枠 設定中
                  </span>
                </div>

                {bSchedule.map((slot, idx) => {
                  const slotHour = slot.time ? parseInt(slot.time.split(":")[0], 10) : null;
                  const isOverlapWithA = slotHour !== null && activeHours.includes(slotHour);
                  return (
                    <div
                      key={slot.id || idx}
                      style={{
                        padding: "8px",
                        borderRadius: "10px",
                        background: "rgba(0, 0, 0, 0.35)",
                        border: "1px solid rgba(255, 255, 255, 0.1)",
                        display: "flex",
                        flexDirection: "column",
                        gap: "4px",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: "6px", width: "100%" }}>
                        <select
                          value={slot.dayOfWeek}
                          onChange={(e) => handleUpdateBSlot(idx, "dayOfWeek", e.target.value === "" ? "" : Number(e.target.value))}
                          style={{
                            flex: 1,
                            minWidth: 0,
                            background: "#0f172a",
                            border: "1px solid rgba(255, 255, 255, 0.15)",
                            borderRadius: "8px",
                            padding: "6px",
                            fontSize: "0.75rem",
                            color: "#f8fafc",
                          }}
                        >
                          <option value="">曜日を選択</option>
                          {WEEKDAY_LABELS.map((lbl, dow) => (
                            <option key={dow} value={dow}>{lbl}</option>
                          ))}
                        </select>
                        <select
                          value={slot.time}
                          onChange={(e) => handleUpdateBSlot(idx, "time", e.target.value)}
                          style={{
                            flex: 1,
                            minWidth: 0,
                            background: "#0f172a",
                            border: "1px solid rgba(255, 255, 255, 0.15)",
                            borderRadius: "8px",
                            padding: "6px",
                            fontSize: "0.75rem",
                            color: "#f8fafc",
                          }}
                        >
                          <option value="">時刻を選択</option>
                          {TIME_OPTIONS_5M.map((t) => (
                            <option key={t} value={t}>{t}</option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={() => handleRemoveBSlot(idx)}
                          title="削除"
                          aria-label="この予約枠を削除"
                          style={{
                            padding: "6px",
                            background: "transparent",
                            border: "none",
                            color: "#94a3b8",
                            cursor: "pointer",
                            flexShrink: 0,
                          }}
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                      {isOverlapWithA && (
                        <div style={{ fontSize: "0.68rem", color: "#fbbf24" }}>
                          ※ A投稿と同じ時間帯です（独立して両方実行されます）
                        </div>
                      )}
                    </div>
                  );
                })}

                <button
                  type="button"
                  onClick={handleAddBSlot}
                  style={{
                    width: "100%",
                    height: "36px",
                    borderRadius: "10px",
                    background: "rgba(16, 185, 129, 0.12)",
                    border: "1px solid rgba(16, 185, 129, 0.3)",
                    color: "#6ee7b7",
                    fontSize: "0.78rem",
                    fontWeight: 700,
                    cursor: "pointer",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: "4px",
                  }}
                >
                  <Plus size={14} /> 予約枠を追加
                </button>
              </div>

              {/* ⑤ 変更を保存する */}
              <div style={{ display: "flex", flexDirection: "column", gap: "6px", paddingTop: "4px" }}>
                <button
                  type="button"
                  disabled={saving || togglingPost}
                  onClick={handleSaveSettings}
                  className="btn btn-primary"
                  style={{ width: "100%", height: "42px", borderRadius: "12px", fontSize: "0.85rem", fontWeight: 700 }}
                >
                  {saving ? <Loader2 size={15} style={{ animation: "spin 1s linear infinite" }} /> : <Save size={15} />}
                  {saving ? "保存中…" : "変更を保存する"}
                </button>
                {saveMessage && (
                  <div style={{ fontSize: "0.76rem", fontWeight: 700, textAlign: "center", color: saveMessage.type === "success" ? "#34d399" : "#f87171" }}>
                    {saveMessage.text}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
