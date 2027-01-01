"use client";

import React, { useState, useRef } from "react";
import Papa from "papaparse";
import { parseStockCsvString, RawCsvStockInput } from "@/lib/stockImportService";

interface CsvImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  accountId: string;
  onImportSuccess: (count: number) => void;
}

export function CsvImportModal({
  isOpen,
  onClose,
  accountId,
  onImportSuccess,
}: CsvImportModalProps) {
  const [file, setFile] = useState<File | null>(null);
  const [parsedRows, setParsedRows] = useState<RawCsvStockInput[]>([]);
  const [skippedCount, setSkippedCount] = useState<number>(0);
  const [isParsing, setIsParsing] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [csvStockType, setCsvStockType] = useState<"AUTO" | "TEXT_A" | "TEXT_B" | "MEDIA">("AUTO");
  const fileInputRef = useRef<HTMLInputElement>(null);

  if (!isOpen) return null;

  const handleFile = (selectedFile: File) => {
    if (!selectedFile.name.endsWith(".csv")) {
      setErrorMsg("CSVファイル（.csv）を選択してください。");
      return;
    }

    setFile(selectedFile);
    setErrorMsg(null);
    setIsParsing(true);

    const reader = new FileReader();
    reader.onload = (e) => {
      const text = e.target?.result as string;
      try {
        const { rows, skippedEmptyOrHeaderCount } = parseStockCsvString(text);
        setParsedRows(rows);
        setSkippedCount(skippedEmptyOrHeaderCount);
        if (rows.length === 0) {
          setErrorMsg("有効な投稿データが見つかりませんでした。本文列（A列）を入力してください。");
        }
      } catch (err: any) {
        setErrorMsg("CSVの解析に失敗しました: " + (err.message || ""));
      } finally {
        setIsParsing(false);
      }
    };
    reader.onerror = () => {
      setErrorMsg("ファイルの読み込み中にエラーが発生しました。");
      setIsParsing(false);
    };
    reader.readAsText(selectedFile, "utf-8");
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleFile(e.dataTransfer.files[0]);
    }
  };

  const handleDrag = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "dragenter" || e.type === "dragover") {
      setDragActive(true);
    } else if (e.type === "dragleave") {
      setDragActive(false);
    }
  };

  const handleSubmit = async () => {
    if (parsedRows.length === 0 || !accountId) return;

    setIsSubmitting(true);
    setErrorMsg(null);

    try {
      const payloadStocks =
        csvStockType === "AUTO"
          ? parsedRows
          : parsedRows.map((row) => ({ ...row, stockType: csvStockType }));
      const res = await fetch(`/api/accounts/${accountId}/stock`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stocks: payloadStocks }),
      });

      const data = await res.json();
      if (res.ok && data.success) {
        onImportSuccess(data.insertedCount);
        handleClose();
      } else {
        setErrorMsg(data.error || "インポートに失敗しました。");
      }
    } catch (err: any) {
      setErrorMsg("通信エラーが発生しました: " + (err.message || ""));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleClose = () => {
    setFile(null);
    setParsedRows([]);
    setSkippedCount(0);
    setErrorMsg(null);
    setCsvStockType("AUTO");
    onClose();
  };

  return (
    <div
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: "rgba(0, 0, 0, 0.75)",
        backdropFilter: "blur(4px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 9999,
        padding: "16px",
      }}
      onClick={handleClose}
    >
      <div
        style={{
          backgroundColor: "#18181b",
          border: "1px solid rgba(255, 255, 255, 0.15)",
          borderRadius: "16px",
          width: "100%",
          maxWidth: "680px",
          maxHeight: "90vh",
          display: "flex",
          flexDirection: "column",
          boxShadow: "0 25px 50px -12px rgba(0, 0, 0, 0.5)",
          overflow: "hidden",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            padding: "20px 24px",
            borderBottom: "1px solid rgba(255, 255, 255, 0.1)",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <div>
            <h2 style={{ fontSize: "1.25rem", fontWeight: "bold", color: "#fff" }}>
              📁 投稿ストック CSV一括取り込み
            </h2>
            <p style={{ fontSize: "0.85rem", color: "#a1a1aa", marginTop: "4px" }}>
              A列: 本文 / B列: メディアURL / C列: ツリー返信本文 / D列: 返信メディアURL
            </p>
          </div>
          <button
            onClick={handleClose}
            style={{
              background: "none",
              border: "none",
              color: "#a1a1aa",
              fontSize: "1.5rem",
              cursor: "pointer",
            }}
          >
            ✕
          </button>
        </div>

        {/* Content */}
        <div style={{ padding: "24px", overflowY: "auto", flex: 1 }}>
          {errorMsg && (
            <div
              style={{
                padding: "12px 16px",
                borderRadius: "8px",
                backgroundColor: "rgba(239, 68, 68, 0.15)",
                border: "1px solid rgba(239, 68, 68, 0.3)",
                color: "#f87171",
                fontSize: "0.9rem",
                marginBottom: "16px",
              }}
            >
              ⚠️ {errorMsg}
            </div>
          )}

          {/* Dropzone */}
          <div
            onDragEnter={handleDrag}
            onDragLeave={handleDrag}
            onDragOver={handleDrag}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            style={{
              border: dragActive
                ? "2px dashed #3b82f6"
                : "2px dashed rgba(255, 255, 255, 0.2)",
              backgroundColor: dragActive
                ? "rgba(59, 130, 246, 0.08)"
                : "rgba(255, 255, 255, 0.02)",
              borderRadius: "12px",
              padding: "36px 20px",
              textAlign: "center",
              cursor: "pointer",
              transition: "all 0.2s",
            }}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv"
              style={{ display: "none" }}
              onChange={(e) => {
                if (e.target.files?.[0]) handleFile(e.target.files[0]);
              }}
            />
            <div style={{ fontSize: "2.5rem", marginBottom: "12px" }}>📊</div>
            <p style={{ fontWeight: "bold", color: "#fff", fontSize: "1rem" }}>
              {file ? file.name : "CSVファイルをドラッグ＆ドロップ、またはクリックして選択"}
            </p>
            <p style={{ fontSize: "0.8rem", color: "#71717a", marginTop: "6px" }}>
              カンマ区切り（.csv）形式・UTF-8対応（ヘッダー行は自動検出してスキップ）
            </p>
          </div>

          {/* Category Selector (Auto-Threads parity, backwards-compatible AUTO default) */}
          <div style={{ marginTop: "14px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", flexWrap: "wrap", padding: "10px 12px", borderRadius: "10px", background: "rgba(15, 23, 42, 0.65)", border: "1px solid rgba(59, 130, 246, 0.28)" }}>
            <label htmlFor="xd-csv-stock-type" style={{ fontSize: "0.82rem", fontWeight: 700, color: "#93c5fd" }}>
              取り込み分類
            </label>
            <select
              id="xd-csv-stock-type"
              value={csvStockType}
              onChange={(e) => setCsvStockType(e.target.value as "AUTO" | "TEXT_A" | "TEXT_B" | "MEDIA")}
              style={{
                height: "36px",
                padding: "0 10px",
                borderRadius: "8px",
                background: "rgba(0,0,0,0.4)",
                border: "1px solid rgba(255,255,255,0.16)",
                color: "#f8fafc",
                fontSize: "0.82rem",
                fontWeight: 600,
              }}
            >
              <option value="AUTO" style={{ background: "#0f172a" }}>自動判定（メディアあり→メディア / なし→テキストA）</option>
              <option value="TEXT_A" style={{ background: "#0f172a" }}>テキストA</option>
              <option value="TEXT_B" style={{ background: "#0f172a" }}>テキストB</option>
              <option value="MEDIA" style={{ background: "#0f172a" }}>メディア</option>
            </select>
          </div>

          {/* Parsing status */}
          {isParsing && (
            <p style={{ textAlign: "center", color: "#60a5fa", marginTop: "16px" }}>
              ⏳ CSVを解析しています...
            </p>
          )}

          {/* Preview Section */}
          {parsedRows.length > 0 && (
            <div style={{ marginTop: "24px" }}>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  marginBottom: "12px",
                }}
              >
                <div style={{ display: "flex", gap: "10px", alignItems: "center" }}>
                  <span
                    style={{
                      backgroundColor: "rgba(16, 185, 129, 0.2)",
                      color: "#34d399",
                      padding: "4px 10px",
                      borderRadius: "12px",
                      fontSize: "0.85rem",
                      fontWeight: "bold",
                    }}
                  >
                    有効候補: {parsedRows.length}件
                  </span>
                  {skippedCount > 0 && (
                    <span style={{ fontSize: "0.8rem", color: "#a1a1aa" }}>
                      （空行・ヘッダ等スキップ: {skippedCount}行）
                    </span>
                  )}
                </div>
                <span style={{ fontSize: "0.8rem", color: "#71717a" }}>
                  先頭最大5件を表示中
                </span>
              </div>

              {/* Preview Table */}
              <div
                style={{
                  border: "1px solid rgba(255, 255, 255, 0.1)",
                  borderRadius: "8px",
                  overflow: "hidden",
                  fontSize: "0.85rem",
                }}
              >
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "40px 1fr 1fr",
                    backgroundColor: "rgba(255, 255, 255, 0.05)",
                    padding: "8px 12px",
                    fontWeight: "bold",
                    color: "#a1a1aa",
                    borderBottom: "1px solid rgba(255, 255, 255, 0.1)",
                  }}
                >
                  <div>#</div>
                  <div>メイン投稿本文 (A列)</div>
                  <div>ツリー返信 (C列) / メディア</div>
                </div>

                {parsedRows.slice(0, 5).map((row, idx) => (
                  <div
                    key={idx}
                    style={{
                      display: "grid",
                      gridTemplateColumns: "40px 1fr 1fr",
                      padding: "10px 12px",
                      borderBottom:
                        idx < 4 ? "1px solid rgba(255, 255, 255, 0.05)" : "none",
                      color: "#e4e4e7",
                      backgroundColor: idx % 2 === 0 ? "transparent" : "rgba(255, 255, 255, 0.02)",
                    }}
                  >
                    <div style={{ color: "#71717a" }}>{idx + 1}</div>
                    <div
                      style={{
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        paddingRight: "8px",
                      }}
                      title={row.content}
                    >
                      {row.content}
                    </div>
                    <div
                      style={{
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        color: row.replyContent ? "#93c5fd" : "#71717a",
                      }}
                      title={row.replyContent || "なし"}
                    >
                      {row.replyContent ? `↳ ${row.replyContent}` : "—"}
                      {row.mediaUrls ? " 📸画像" : ""}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            padding: "16px 24px",
            borderTop: "1px solid rgba(255, 255, 255, 0.1)",
            display: "flex",
            justifyContent: "flex-end",
            gap: "12px",
            backgroundColor: "rgba(0, 0, 0, 0.2)",
          }}
        >
          <button
            onClick={handleClose}
            disabled={isSubmitting}
            style={{
              padding: "10px 18px",
              borderRadius: "8px",
              background: "rgba(255, 255, 255, 0.05)",
              border: "1px solid rgba(255, 255, 255, 0.1)",
              color: "#fff",
              cursor: isSubmitting ? "not-allowed" : "pointer",
            }}
          >
            キャンセル
          </button>
          <button
            onClick={handleSubmit}
            disabled={parsedRows.length === 0 || isSubmitting}
            style={{
              padding: "10px 22px",
              borderRadius: "8px",
              background:
                parsedRows.length === 0 || isSubmitting
                  ? "rgba(59, 130, 246, 0.3)"
                  : "linear-gradient(135deg, #2563eb, #1d4ed8)",
              color: "#fff",
              border: "none",
              fontWeight: "bold",
              cursor: parsedRows.length === 0 || isSubmitting ? "not-allowed" : "pointer",
            }}
          >
            {isSubmitting
              ? "取り込み中..."
              : `一括インポートを実行 (${parsedRows.length}件)`}
          </button>
        </div>
      </div>
    </div>
  );
}
