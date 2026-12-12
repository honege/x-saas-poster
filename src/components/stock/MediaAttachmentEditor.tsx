"use client";

import React, { useRef, useState } from "react";
import {
  cleanupUnreferencedUploadedMedia,
  CLIENT_MEDIA_LIMITS,
  UploadedStockMediaItem,
  uploadStockMediaFile,
} from "@/lib/clientMediaUpload";

interface MediaAttachmentEditorProps {
  accountId: string;
  items: UploadedStockMediaItem[];
  onChange: (nextItems: UploadedStockMediaItem[]) => void;
  onUploadingChange?: (isUploading: boolean) => void;
  disabled?: boolean;
  compact?: boolean;
}

function formatBytes(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes)) return "";
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)}KB`;
  return `${bytes}B`;
}

export function MediaAttachmentEditor({
  accountId,
  items,
  onChange,
  onUploadingChange,
  disabled = false,
  compact = false,
}: MediaAttachmentEditorProps) {
  const imageInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number>(0);
  const [uploadingLabel, setUploadingLabel] = useState<string>("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const hasImage = items.some((i) => i.kind === "IMAGE");
  const hasVideo = items.some((i) => i.kind === "VIDEO");
  const canAddImage = !disabled && !isUploading && !hasVideo && items.length < CLIENT_MEDIA_LIMITS.IMAGE_MAX_COUNT;
  const canAddVideo = !disabled && !isUploading && !hasImage && !hasVideo;

  const setUploadingState = (flag: boolean) => {
    setIsUploading(flag);
    onUploadingChange?.(flag);
  };

  const handleSelectFiles = async (
    fileList: FileList | null,
    expectedKind: "IMAGE" | "VIDEO"
  ) => {
    if (!fileList || fileList.length === 0 || !accountId) return;
    setErrorMsg(null);

    const files = Array.from(fileList);
    if (expectedKind === "IMAGE" && items.length + files.length > CLIENT_MEDIA_LIMITS.IMAGE_MAX_COUNT) {
      setErrorMsg(`画像は最大${CLIENT_MEDIA_LIMITS.IMAGE_MAX_COUNT}枚まで添付できます。`);
      return;
    }
    if (expectedKind === "VIDEO" && files.length > 1) {
      setErrorMsg("動画は最大1本まで添付できます。");
      return;
    }

    setUploadingState(true);
    let workingItems = [...items];

    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        setUploadingLabel(
          files.length > 1
            ? `${expectedKind === "IMAGE" ? "画像" : "動画"}アップロード中 (${i + 1}/${files.length}): ${file.name}`
            : `${expectedKind === "IMAGE" ? "画像" : "動画"}アップロード中: ${file.name}`
        );
        setUploadProgress(5);

        const uploaded = await uploadStockMediaFile({
          accountId,
          file,
          expectedKind,
          existingItems: workingItems,
          onProgress: (pct) => setUploadProgress(pct),
          onStageChange: (stageLabel) =>
            setUploadingLabel(
              files.length > 1 ? `(${i + 1}/${files.length}) ${stageLabel}` : stageLabel
            ),
        });

        workingItems = [...workingItems, uploaded];
        onChange(workingItems);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "アップロードに失敗しました。本文は保持されています。");
    } finally {
      setUploadingState(false);
      setUploadProgress(0);
      setUploadingLabel("");
      if (imageInputRef.current) imageInputRef.current.value = "";
      if (videoInputRef.current) videoInputRef.current.value = "";
    }
  };

  const handleRemove = (index: number) => {
    if (isUploading || disabled) return;
    setErrorMsg(null);
    const removed = items[index];
    onChange(items.filter((_, i) => i !== index));
    // Clean up ONLY newly uploaded unsaved files (never delete existing saved stock attachments before save!)
    if (removed?.isNewlyUploaded && removed.url && accountId) {
      cleanupUnreferencedUploadedMedia(accountId, removed.url);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      {/* Hidden native file inputs (PC + Mobile photo/video library compatible) */}
      <input
        ref={imageInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        multiple
        style={{ display: "none" }}
        onChange={(e) => handleSelectFiles(e.target.files, "IMAGE")}
      />
      <input
        ref={videoInputRef}
        type="file"
        accept="video/mp4"
        style={{ display: "none" }}
        onChange={(e) => handleSelectFiles(e.target.files, "VIDEO")}
      />

      {/* Action Buttons Row */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" }}>
        <button
          type="button"
          onClick={() => imageInputRef.current?.click()}
          disabled={!canAddImage}
          style={{
            padding: compact ? "7px 12px" : "9px 14px",
            borderRadius: "8px",
            background: canAddImage ? "rgba(59, 130, 246, 0.16)" : "rgba(255,255,255,0.04)",
            border: canAddImage
              ? "1px solid rgba(59, 130, 246, 0.45)"
              : "1px solid rgba(255,255,255,0.08)",
            color: canAddImage ? "#93c5fd" : "#71717a",
            fontSize: "0.84rem",
            fontWeight: "bold",
            cursor: canAddImage ? "pointer" : "not-allowed",
            display: "inline-flex",
            alignItems: "center",
            gap: "6px",
          }}
        >
          <span>🖼️</span>
          <span>画像を追加{hasImage ? ` (${items.length}/4)` : ""}</span>
        </button>

        <button
          type="button"
          onClick={() => videoInputRef.current?.click()}
          disabled={!canAddVideo}
          style={{
            padding: compact ? "7px 12px" : "9px 14px",
            borderRadius: "8px",
            background: canAddVideo ? "rgba(139, 92, 246, 0.16)" : "rgba(255,255,255,0.04)",
            border: canAddVideo
              ? "1px solid rgba(139, 92, 246, 0.45)"
              : "1px solid rgba(255,255,255,0.08)",
            color: canAddVideo ? "#c4b5fd" : "#71717a",
            fontSize: "0.84rem",
            fontWeight: "bold",
            cursor: canAddVideo ? "pointer" : "not-allowed",
            display: "inline-flex",
            alignItems: "center",
            gap: "6px",
          }}
        >
          <span>🎬</span>
          <span>動画を追加{hasVideo ? " (1/1)" : ""}</span>
        </button>

        <span style={{ fontSize: "0.74rem", color: "#a1a1aa" }}>
          画像: JPEG/PNG/WebP 最大4枚(自動最適化・5MB以下) ・ 動画: MP4 最大1本(100MB/140秒以下) ・ 混在/GIF不可
        </span>
      </div>

      {/* Upload Progress Indicator */}
      {isUploading && (
        <div
          style={{
            padding: "10px 12px",
            borderRadius: "8px",
            background: "rgba(59, 130, 246, 0.12)",
            border: "1px solid rgba(59, 130, 246, 0.3)",
          }}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              fontSize: "0.8rem",
              color: "#93c5fd",
              marginBottom: "6px",
            }}
          >
            <span>⏳ {uploadingLabel || "アップロード中..."}</span>
            <span style={{ fontWeight: "bold" }}>{uploadProgress}%</span>
          </div>
          <div
            style={{
              width: "100%",
              height: "6px",
              borderRadius: "999px",
              background: "rgba(255,255,255,0.1)",
              overflow: "hidden",
            }}
          >
            <div
              style={{
                width: `${uploadProgress}%`,
                height: "100%",
                background: "linear-gradient(90deg, #3b82f6, #8b5cf6)",
                transition: "width 0.15s ease",
              }}
            />
          </div>
        </div>
      )}

      {/* Error Message (preserves typed text!) */}
      {errorMsg && (
        <div
          role="alert"
          style={{
            padding: "10px 12px",
            borderRadius: "8px",
            background: "rgba(239, 68, 68, 0.14)",
            border: "1px solid rgba(239, 68, 68, 0.35)",
            color: "#fca5a5",
            fontSize: "0.82rem",
            lineHeight: "1.45",
          }}
        >
          ⚠️ {errorMsg}
        </div>
      )}

      {/* Previews */}
      {items.length > 0 && (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: hasVideo
              ? "minmax(0, 1fr)"
              : "repeat(auto-fill, minmax(112px, 1fr))",
            gap: "10px",
          }}
        >
          {items.map((item, idx) => (
            <div
              key={`${item.url}-${idx}`}
              style={{
                position: "relative",
                borderRadius: "10px",
                overflow: "hidden",
                background: "rgba(0, 0, 0, 0.4)",
                border: "1px solid rgba(255, 255, 255, 0.12)",
                padding: item.kind === "VIDEO" ? "10px" : "0",
              }}
            >
              {item.kind === "VIDEO" ? (
                <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                  <video
                    src={item.url}
                    controls
                    preload="metadata"
                    playsInline
                    style={{
                      width: "100%",
                      maxHeight: compact ? "180px" : "240px",
                      borderRadius: "6px",
                      background: "#000",
                    }}
                  />
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: "8px",
                      fontSize: "0.78rem",
                      color: "#d4d4d8",
                    }}
                  >
                    <span
                      style={{
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                      title={item.name}
                    >
                      🎬 {item.name}
                      {item.sizeBytes ? ` (${formatBytes(item.sizeBytes)})` : ""}
                      {item.durationSeconds ? ` ・ ${Math.round(item.durationSeconds)}秒` : ""}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleRemove(idx)}
                      disabled={isUploading || disabled}
                      style={{
                        padding: "4px 10px",
                        borderRadius: "6px",
                        background: "rgba(239, 68, 68, 0.18)",
                        border: "1px solid rgba(239, 68, 68, 0.4)",
                        color: "#fca5a5",
                        fontSize: "0.75rem",
                        fontWeight: "bold",
                        cursor: isUploading || disabled ? "not-allowed" : "pointer",
                        flexShrink: 0,
                      }}
                    >
                      ✕ 取り消し
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <img
                    src={item.url}
                    alt={`添付画像 ${idx + 1}`}
                    style={{
                      width: "100%",
                      height: compact ? "92px" : "112px",
                      objectFit: "cover",
                      display: "block",
                    }}
                  />
                  <button
                    type="button"
                    aria-label={`添付画像 ${idx + 1} を取り消す`}
                    onClick={() => handleRemove(idx)}
                    disabled={isUploading || disabled}
                    style={{
                      position: "absolute",
                      top: "6px",
                      right: "6px",
                      width: "24px",
                      height: "24px",
                      borderRadius: "999px",
                      background: "rgba(0, 0, 0, 0.78)",
                      border: "1px solid rgba(255,255,255,0.25)",
                      color: "#fff",
                      fontSize: "0.75rem",
                      fontWeight: "bold",
                      cursor: isUploading || disabled ? "not-allowed" : "pointer",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    ✕
                  </button>
                  <div
                    style={{
                      padding: "4px 6px",
                      fontSize: "0.7rem",
                      color: "#d4d4d8",
                      background: "rgba(0,0,0,0.6)",
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                    }}
                    title={item.compressionSummary || item.name}
                  >
                    {item.compressionSummary ? (
                      <span style={{ color: "#6ee7b7" }}>⚡ {item.compressionSummary}</span>
                    ) : (
                      <>
                        画像 {idx + 1}
                        {item.sizeBytes ? ` (${formatBytes(item.sizeBytes)})` : ""}
                      </>
                    )}
                  </div>
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
