"use client";

import React, { useState, useRef } from "react";
import {
  cleanupUnreferencedUploadedMedia,
  UploadedStockMediaItem,
  uploadStockMediaFile,
} from "@/lib/clientMediaUpload";
import { X, Download, Copy, Share2, ExternalLink, AlertCircle, CheckCircle2 } from "lucide-react";

interface AccountOption {
  id: string;
  handle: string;
}

interface RemoteMediaCandidate {
  mediaKey: string;
  type: "IMAGE" | "VIDEO";
  url: string;
  previewUrl?: string;
  contentType: string;
  durationSeconds?: number;
  selected: boolean;
}

interface PostImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentAccountId: string;
  accounts: AccountOption[];
  onApplyToForm: (result: {
    targetAccountId: string;
    content: string;
    mediaItems: UploadedStockMediaItem[];
    sourceUrl?: string;
  }) => void;
}

export function PostImportModal({
  isOpen,
  onClose,
  currentAccountId,
  accounts,
  onApplyToForm,
}: PostImportModalProps) {
  const [targetAccountId, setTargetAccountId] = useState(currentAccountId);
  const [postUrlInput, setPostUrlInput] = useState("");
  const [isFetching, setIsFetching] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const [sourceUrl, setSourceUrl] = useState("");
  const [authorHandle, setAuthorHandle] = useState("");
  const [editedText, setEditedText] = useState("");
  const [apiNotice, setApiNotice] = useState<string | null>(null);
  const [unsupportedNotes, setUnsupportedNotes] = useState<string[]>([]);

  // Media candidates from X API URL fetch (not ingested into R2 until user clicks reflect)
  const [remoteCandidates, setRemoteCandidates] = useState<RemoteMediaCandidate[]>([]);
  // Manually attached/pasted local files already uploaded to R2 (compressed via Phase 8-42)
  const [localMediaItems, setLocalMediaItems] = useState<UploadedStockMediaItem[]>([]);
  const [isUploadingLocal, setIsUploadingLocal] = useState(false);
  const [uploadStatusText, setUploadStatusText] = useState("");

  // Ingest / Apply state
  const [isApplying, setIsApplying] = useState(false);
  const [failedIngestItems, setFailedIngestItems] = useState<string[]>([]);
  const [rightsConfirmed, setRightsConfirmed] = useState(false);
  const [assistFeedback, setAssistFeedback] = useState<string | null>(null);

  const imageFileRef = useRef<HTMLInputElement>(null);
  const videoFileRef = useRef<HTMLInputElement>(null);

  // Sync default account when modal opens
  React.useEffect(() => {
    if (isOpen && currentAccountId) {
      setTargetAccountId(currentAccountId);
    }
  }, [isOpen, currentAccountId]);

  if (!isOpen) return null;

  const resetAndClose = (cleanupUploaded: boolean) => {
    if (cleanupUploaded && localMediaItems.length > 0) {
      for (const item of localMediaItems) {
        if (item.isNewlyUploaded && item.url) {
          cleanupUnreferencedUploadedMedia(targetAccountId, item.url);
        }
      }
    }
    setPostUrlInput("");
    setFetchError(null);
    setSourceUrl("");
    setAuthorHandle("");
    setEditedText("");
    setApiNotice(null);
    setUnsupportedNotes([]);
    setRemoteCandidates([]);
    setLocalMediaItems([]);
    setFailedIngestItems([]);
    setRightsConfirmed(false);
    setAssistFeedback(null);
    onClose();
  };

  // Explicit user-triggered URL fetch (NEVER runs while typing)
  const handleFetchFromUrl = async () => {
    if (!postUrlInput.trim() || !targetAccountId || isFetching) return;
    setIsFetching(true);
    setFetchError(null);
    setFailedIngestItems([]);
    setUnsupportedNotes([]);

    try {
      const res = await fetch(`/api/accounts/${targetAccountId}/import-post`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "fetch", url: postUrlInput.trim() }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || `取得に失敗しました (HTTP ${res.status})`);
      }

      setSourceUrl(data.canonicalUrl || postUrlInput.trim());
      setAuthorHandle(data.authorHandle || "");
      setEditedText(data.text || "");
      setApiNotice(
        `取得元API: X公式API (${data.apiProvider}) / 概算費用: 約$${Number(
          data.estimatedCostUsd ?? 0.005
        ).toFixed(3)}`
      );
      setUnsupportedNotes(Array.isArray(data.unsupportedMediaNotes) ? data.unsupportedMediaNotes : []);

      const mediaList: RemoteMediaCandidate[] = Array.isArray(data.media)
        ? data.media.map((m: any) => ({
            mediaKey: m.mediaKey,
            type: m.type === "VIDEO" ? "VIDEO" : "IMAGE",
            url: m.url,
            previewUrl: m.previewUrl,
            contentType: m.contentType || "image/jpeg",
            durationSeconds: m.durationSeconds,
            selected: true,
          }))
        : [];
      setRemoteCandidates(mediaList);
    } catch (err: any) {
      // Preserve any already-typed text in editedText!
      setFetchError(err?.message || "投稿の取得に失敗しました。下の欄から手動で貼り付けできます。");
    } finally {
      setIsFetching(false);
    }
  };

  // Local manual file attachment (goes through Phase 8-42 auto-compression & R2 direct PUT!)
  const handleLocalFileAttach = async (
    fileList: FileList | null,
    expectedKind: "IMAGE" | "VIDEO"
  ) => {
    if (!fileList || fileList.length === 0 || !targetAccountId) return;
    setFetchError(null);
    setIsUploadingLocal(true);

    let working = [...localMediaItems];
    try {
      const files = Array.from(fileList);
      for (const file of files) {
        const uploaded = await uploadStockMediaFile({
          accountId: targetAccountId,
          file,
          expectedKind,
          existingItems: working,
          onStageChange: (label) => setUploadStatusText(label),
        });
        working = [...working, uploaded];
        setLocalMediaItems(working);
      }
    } catch (err: any) {
      setFetchError(err?.message || "ファイルの取り込みに失敗しました。本文は保持されています。");
    } finally {
      setIsUploadingLocal(false);
      setUploadStatusText("");
      if (imageFileRef.current) imageFileRef.current.value = "";
      if (videoFileRef.current) videoFileRef.current.value = "";
    }
  };

  // Clipboard paste handler for image/video files pasted directly into textarea
  const handlePaste = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.kind === "file") {
        const f = it.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length === 0) return;

    const first = files[0];
    const kind: "IMAGE" | "VIDEO" = first.type === "video/mp4" ? "VIDEO" : "IMAGE";
    const dt = new DataTransfer();
    files.forEach((f) => dt.items.add(f));
    await handleLocalFileAttach(dt.files, kind);
  };

  const toggleRemoteCandidate = (mediaKey: string) => {
    setRemoteCandidates((prev) =>
      prev.map((c) => (c.mediaKey === mediaKey ? { ...c, selected: !c.selected } : c))
    );
  };

  // Copy & Manual Post Assist (Text, Image Clipboard, Video Share / Download)
  const handleCopyText = async () => {
    if (!editedText.trim()) return;
    try {
      await navigator.clipboard.writeText(editedText);
      setAssistFeedback("✓ 本文をクリップボードにコピーしました");
    } catch {
      setAssistFeedback("⚠️ クリップボードへのコピーがブロックされました");
    }
  };

  const handleCopyFirstImage = async () => {
    const imgUrl =
      localMediaItems.find((m) => m.kind === "IMAGE")?.url ||
      remoteCandidates.find((c) => c.selected && c.type === "IMAGE")?.url;
    if (!imgUrl) return;
    try {
      if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) {
        throw new Error("このブラウザは画像のクリップボードコピーに未対応です。");
      }
      const res = await fetch(imgUrl);
      const blob = await res.blob();
      const pngBlob = blob.type === "image/png" ? blob : await convertBlobToPng(blob);
      await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
      setAssistFeedback("✓ 画像をクリップボードにコピーしました");
    } catch {
      setAssistFeedback("ℹ️ 画像コピー未対応または制限のため、長押し保存またはストック反映をご利用ください");
    }
  };

  const handleShareOrSaveVideo = async () => {
    const vidUrl =
      localMediaItems.find((m) => m.kind === "VIDEO")?.url ||
      remoteCandidates.find((c) => c.selected && c.type === "VIDEO")?.url;
    if (!vidUrl) return;

    try {
      const res = await fetch(vidUrl);
      const blob = await res.blob();
      const file = new File([blob], "x-driver-video.mp4", { type: "video/mp4" });
      if (
        typeof navigator !== "undefined" &&
        typeof navigator.share === "function" &&
        typeof navigator.canShare === "function" &&
        navigator.canShare({ files: [file] })
      ) {
        await navigator.share({
          text: editedText || undefined,
          files: [file],
        });
        setAssistFeedback("✓ 共有シートを開きました");
        return;
      }
      // Fallback: download file + copy text
      const dlUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = dlUrl;
      a.download = "x-driver-video.mp4";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(dlUrl);
      if (editedText.trim()) {
        await navigator.clipboard.writeText(editedText).catch(() => {});
      }
      setAssistFeedback("✓ 動画を保存し、本文をコピーしました（手動投稿補助）");
    } catch {
      setAssistFeedback("ℹ️ 直接共有できない場合はリンクを開いて保存してください");
    }
  };

  // Reflect into existing New Stock Form (NEVER saves directly to DB and NEVER posts to X!)
  const handleReflectToStockForm = async (allowTextOnlyAfterFailure = false) => {
    if (!rightsConfirmed || isApplying || isUploadingLocal) return;
    if (!editedText.trim()) {
      setFetchError("取り込む本文を入力または取得してください。");
      return;
    }

    const selectedRemote = allowTextOnlyAfterFailure
      ? []
      : remoteCandidates.filter((c) => c.selected);

    // Check image + video mixing before ingesting
    const allKinds = new Set<"IMAGE" | "VIDEO">([
      ...localMediaItems.map((m) => m.kind),
      ...selectedRemote.map((c) => c.type),
    ]);
    if (allKinds.has("IMAGE") && allKinds.has("VIDEO")) {
      setFetchError("画像と動画を同時に選択することはできません。どちらかに絞ってください。");
      return;
    }

    setIsApplying(true);
    setFetchError(null);
    setFailedIngestItems([]);

    const newlyIngested: UploadedStockMediaItem[] = [];
    const failed: string[] = [];

    try {
      for (const cand of selectedRemote) {
        const res = await fetch(`/api/accounts/${targetAccountId}/import-post`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "ingest_media",
            mediaUrl: cand.url,
            expectedKind: cand.type,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.success && data.url) {
          newlyIngested.push({
            url: data.url,
            kind: cand.type,
            name: `${cand.mediaKey}.${cand.type === "VIDEO" ? "mp4" : "jpg"}`,
            sizeBytes: data.sizeBytes,
            durationSeconds: cand.durationSeconds,
            isNewlyUploaded: true,
          });
        } else {
          failed.push(`${cand.type === "VIDEO" ? "動画" : "画像"} (${cand.mediaKey}): ${data.error || "取得失敗"}`);
        }
      }

      if (failed.length > 0) {
        // Do NOT silently register text-only when media failed; clean up partial ingests and let user decide!
        for (const item of newlyIngested) {
          await cleanupUnreferencedUploadedMedia(targetAccountId, item.url);
        }
        setFailedIngestItems(failed);
        setFetchError(
          "一部メディアの取り込みに失敗しました。内容を確認し、再試行するか「本文のみでフォームへ反映」を選択してください。"
        );
        return;
      }

      const finalMedia = [...localMediaItems, ...newlyIngested];
      onApplyToForm({
        targetAccountId,
        content: editedText.trim(),
        mediaItems: finalMedia,
        sourceUrl: sourceUrl || undefined,
      });
      // Close WITHOUT deleting newly transferred files (they now belong to the form)
      resetAndClose(false);
    } catch (err: any) {
      for (const item of newlyIngested) {
        await cleanupUnreferencedUploadedMedia(targetAccountId, item.url);
      }
      setFetchError(err?.message || "メディア取り込み中にエラーが発生しました。");
    } finally {
      setIsApplying(false);
    }
  };

  const hasAnyImage =
    localMediaItems.some((m) => m.kind === "IMAGE") ||
    remoteCandidates.some((c) => c.selected && c.type === "IMAGE");
  const hasAnyVideo =
    localMediaItems.some((m) => m.kind === "VIDEO") ||
    remoteCandidates.some((c) => c.selected && c.type === "VIDEO");

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        backgroundColor: "rgba(0, 0, 0, 0.78)",
        backdropFilter: "blur(4px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 10000,
        padding: "12px",
      }}
      onClick={() => resetAndClose(true)}
    >
      <div
        style={{
          backgroundColor: "#18181b",
          border: "1px solid rgba(255, 255, 255, 0.14)",
          borderRadius: "14px",
          width: "100%",
          maxWidth: "680px",
          maxHeight: "92vh",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          boxSizing: "border-box",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div
          style={{
            padding: "14px 18px",
            borderBottom: "1px solid rgba(255, 255, 255, 0.08)",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <div>
            <h3 style={{ margin: 0, fontSize: "1.08rem", fontWeight: "bold", color: "#fff" }}>
              📥 X投稿を取り込む（ストック登録フォームへ反映）
            </h3>
            <p style={{ margin: "2px 0 0 0", fontSize: "0.75rem", color: "#a1a1aa" }}>
              URL取得（X公式API）または手動貼り付けで本文・画像・動画を取り込めます（取得だけで保存・投稿されません）
            </p>
          </div>
          <button
            type="button"
            onClick={() => resetAndClose(true)}
            style={{ background: "none", border: "none", color: "#a1a1aa", cursor: "pointer", padding: "4px" }}
            aria-label="閉じる"
          >
            <X style={{ width: "20px", height: "20px" }} />
          </button>
        </div>

        {/* Scrollable Content */}
        <div style={{ padding: "16px 18px", overflowY: "auto", display: "flex", flexDirection: "column", gap: "14px" }}>
          {/* Target Account Selector */}
          <div>
            <label style={{ display: "block", fontSize: "0.78rem", color: "#a1a1aa", marginBottom: "5px" }}>
              投稿先アカウント
            </label>
            <select
              value={targetAccountId}
              onChange={(e) => setTargetAccountId(e.target.value)}
              style={{
                width: "100%",
                padding: "8px 10px",
                borderRadius: "8px",
                background: "rgba(0,0,0,0.4)",
                border: "1px solid rgba(255,255,255,0.16)",
                color: "#fff",
                fontSize: "0.86rem",
              }}
            >
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  @{a.handle.replace(/^@/, "")}
                </option>
              ))}
            </select>
          </div>

          {/* X Post URL Input + Explicit Fetch Button */}
          <div
            style={{
              padding: "12px",
              borderRadius: "10px",
              background: "rgba(59, 130, 246, 0.08)",
              border: "1px solid rgba(59, 130, 246, 0.24)",
              display: "flex",
              flexDirection: "column",
              gap: "8px",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: "6px", fontSize: "0.76rem" }}>
              <span style={{ fontWeight: "bold", color: "#93c5fd" }}>① X投稿URLから取得（任意）</span>
              <span style={{ color: "#a1a1aa" }}>使用API: X公式API / 概算費用: 約$0.005/回（押下時のみ）</span>
            </div>
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              <input
                type="url"
                value={postUrlInput}
                onChange={(e) => setPostUrlInput(e.target.value)}
                placeholder="https://x.com/username/status/1234567890..."
                style={{
                  flex: 1,
                  minWidth: "200px",
                  padding: "8px 10px",
                  borderRadius: "7px",
                  background: "rgba(0,0,0,0.4)",
                  border: "1px solid rgba(255,255,255,0.16)",
                  color: "#fff",
                  fontSize: "0.84rem",
                }}
              />
              <button
                type="button"
                onClick={handleFetchFromUrl}
                disabled={isFetching || !postUrlInput.trim()}
                style={{
                  padding: "8px 16px",
                  borderRadius: "7px",
                  background: isFetching || !postUrlInput.trim() ? "rgba(59,130,246,0.3)" : "#2563eb",
                  color: "#fff",
                  border: "none",
                  fontWeight: "bold",
                  fontSize: "0.82rem",
                  cursor: isFetching || !postUrlInput.trim() ? "not-allowed" : "pointer",
                  whiteSpace: "nowrap",
                }}
              >
                {isFetching ? "取得中..." : "取得"}
              </button>
            </div>
            {apiNotice && (
              <div style={{ fontSize: "0.74rem", color: "#6ee7b7", display: "flex", alignItems: "center", gap: "5px" }}>
                <CheckCircle2 style={{ width: "13px", height: "13px" }} />
                <span>{apiNotice}</span>
              </div>
            )}
          </div>

          {/* Source Metadata */}
          {(sourceUrl || authorHandle) && (
            <div
              style={{
                padding: "8px 12px",
                borderRadius: "8px",
                background: "rgba(255,255,255,0.03)",
                border: "1px solid rgba(255,255,255,0.08)",
                fontSize: "0.78rem",
                display: "flex",
                flexWrap: "wrap",
                gap: "10px",
                alignItems: "center",
              }}
            >
              {authorHandle && <span style={{ color: "#e4e4e7", fontWeight: "bold" }}>元アカウント: {authorHandle}</span>}
              {sourceUrl && (
                <a
                  href={sourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ color: "#60a5fa", display: "inline-flex", alignItems: "center", gap: "4px", textDecoration: "none" }}
                >
                  <span>元投稿URLを開く</span>
                  <ExternalLink style={{ width: "12px", height: "12px" }} />
                </a>
              )}
            </div>
          )}

          {/* Editable Text & Direct Paste Area */}
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "5px" }}>
              <label style={{ fontSize: "0.78rem", color: "#d4d4d8", fontWeight: "bold" }}>
                ② 本文プレビュー・編集（手動貼り付け・画像ペースト対応）
              </label>
              <span style={{ fontSize: "0.72rem", color: "#a1a1aa" }}>{editedText.length} 文字</span>
            </div>
            <textarea
              value={editedText}
              onChange={(e) => setEditedText(e.target.value)}
              onPaste={handlePaste}
              rows={4}
              placeholder="取得した本文がここに表示されます。直接コピー＆ペーストして編集・取り込みも可能です..."
              style={{
                width: "100%",
                padding: "10px 12px",
                borderRadius: "8px",
                background: "rgba(0,0,0,0.4)",
                border: "1px solid rgba(255,255,255,0.16)",
                color: "#fff",
                fontSize: "0.88rem",
                lineHeight: "1.5",
                boxSizing: "border-box",
              }}
            />
          </div>

          {/* Remote Media Candidates Selection (from X API) */}
          {remoteCandidates.length > 0 && (
            <div>
              <div style={{ fontSize: "0.78rem", color: "#d4d4d8", fontWeight: "bold", marginBottom: "6px" }}>
                取得メディア（取り込む素材を選択）
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
                {remoteCandidates.map((cand) => (
                  <label
                    key={cand.mediaKey}
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: "4px",
                      padding: "6px",
                      borderRadius: "8px",
                      border: cand.selected
                        ? "1px solid #3b82f6"
                        : "1px solid rgba(255,255,255,0.1)",
                      background: cand.selected ? "rgba(59,130,246,0.12)" : "rgba(0,0,0,0.3)",
                      cursor: "pointer",
                      width: cand.type === "VIDEO" ? "180px" : "100px",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: "4px", fontSize: "0.72rem", color: "#e4e4e7" }}>
                      <input
                        type="checkbox"
                        checked={cand.selected}
                        onChange={() => toggleRemoteCandidate(cand.mediaKey)}
                      />
                      <span>{cand.type === "VIDEO" ? "🎬 動画" : "🖼️ 画像"}</span>
                    </div>
                    {cand.type === "VIDEO" ? (
                      <video
                        src={cand.url}
                        poster={cand.previewUrl}
                        controls
                        preload="metadata"
                        playsInline
                        style={{ width: "100%", height: "96px", borderRadius: "6px", background: "#000" }}
                      />
                    ) : (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img
                        src={cand.previewUrl || cand.url}
                        alt="取得画像"
                        style={{ width: "100%", height: "72px", objectFit: "cover", borderRadius: "6px" }}
                      />
                    )}
                  </label>
                ))}
              </div>
            </div>
          )}

          {/* Manual File Attachment Fallback (Image auto-compressed + MP4) */}
          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            <input
              ref={imageFileRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              style={{ display: "none" }}
              onChange={(e) => handleLocalFileAttach(e.target.files, "IMAGE")}
            />
            <input
              ref={videoFileRef}
              type="file"
              accept="video/mp4"
              style={{ display: "none" }}
              onChange={(e) => handleLocalFileAttach(e.target.files, "VIDEO")}
            />
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
              <button
                type="button"
                onClick={() => imageFileRef.current?.click()}
                disabled={isUploadingLocal}
                style={{
                  padding: "6px 11px",
                  borderRadius: "7px",
                  background: "rgba(59,130,246,0.14)",
                  border: "1px solid rgba(59,130,246,0.35)",
                  color: "#93c5fd",
                  fontSize: "0.78rem",
                  fontWeight: "600",
                  cursor: "pointer",
                }}
              >
                🖼️ 画像ファイルを追加（自動圧縮）
              </button>
              <button
                type="button"
                onClick={() => videoFileRef.current?.click()}
                disabled={isUploadingLocal}
                style={{
                  padding: "6px 11px",
                  borderRadius: "7px",
                  background: "rgba(139,92,246,0.14)",
                  border: "1px solid rgba(139,92,246,0.35)",
                  color: "#c4b5fd",
                  fontSize: "0.78rem",
                  fontWeight: "600",
                  cursor: "pointer",
                }}
              >
                🎬 MP4動画ファイルを追加
              </button>
              {isUploadingLocal && (
                <span style={{ fontSize: "0.76rem", color: "#93c5fd" }}>⏳ {uploadStatusText || "処理中..."}</span>
              )}
            </div>

            {localMediaItems.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
                {localMediaItems.map((m, idx) => (
                  <div
                    key={m.url}
                    style={{
                      position: "relative",
                      padding: "4px",
                      borderRadius: "8px",
                      background: "rgba(0,0,0,0.4)",
                      border: "1px solid rgba(255,255,255,0.14)",
                    }}
                  >
                    {m.kind === "VIDEO" ? (
                      <video
                        src={m.url}
                        controls
                        preload="metadata"
                        playsInline
                        style={{ width: "160px", height: "90px", borderRadius: "6px", background: "#000" }}
                      />
                    ) : (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img
                        src={m.url}
                        alt={m.name}
                        style={{ width: "76px", height: "76px", objectFit: "cover", borderRadius: "6px", display: "block" }}
                      />
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setLocalMediaItems((prev) => prev.filter((_, i) => i !== idx));
                        if (m.isNewlyUploaded) cleanupUnreferencedUploadedMedia(targetAccountId, m.url);
                      }}
                      style={{
                        position: "absolute",
                        top: "2px",
                        right: "2px",
                        width: "20px",
                        height: "20px",
                        borderRadius: "999px",
                        background: "rgba(0,0,0,0.8)",
                        color: "#fff",
                        border: "none",
                        fontSize: "0.7rem",
                        cursor: "pointer",
                      }}
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Copy / Share Manual Posting Assist Bar */}
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: "6px",
              alignItems: "center",
              padding: "8px 10px",
              borderRadius: "8px",
              background: "rgba(255,255,255,0.03)",
              border: "1px solid rgba(255,255,255,0.08)",
            }}
          >
            <span style={{ fontSize: "0.74rem", color: "#a1a1aa", marginRight: "4px" }}>手動投稿補助:</span>
            <button
              type="button"
              onClick={handleCopyText}
              disabled={!editedText.trim()}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "4px",
                padding: "4px 9px",
                borderRadius: "6px",
                background: "rgba(255,255,255,0.08)",
                border: "1px solid rgba(255,255,255,0.14)",
                color: "#fff",
                fontSize: "0.74rem",
                cursor: editedText.trim() ? "pointer" : "not-allowed",
              }}
            >
              <Copy style={{ width: "12px", height: "12px" }} />
              本文コピー
            </button>
            {hasAnyImage && (
              <button
                type="button"
                onClick={handleCopyFirstImage}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "4px",
                  padding: "4px 9px",
                  borderRadius: "6px",
                  background: "rgba(255,255,255,0.08)",
                  border: "1px solid rgba(255,255,255,0.14)",
                  color: "#fff",
                  fontSize: "0.74rem",
                  cursor: "pointer",
                }}
              >
                <Copy style={{ width: "12px", height: "12px" }} />
                画像コピー
              </button>
            )}
            {hasAnyVideo && (
              <button
                type="button"
                onClick={handleShareOrSaveVideo}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "4px",
                  padding: "4px 9px",
                  borderRadius: "6px",
                  background: "rgba(139,92,246,0.18)",
                  border: "1px solid rgba(139,92,246,0.35)",
                  color: "#ddd6fe",
                  fontSize: "0.74rem",
                  cursor: "pointer",
                }}
              >
                <Share2 style={{ width: "12px", height: "12px" }} />
                <Download style={{ width: "12px", height: "12px" }} />
                動画共有 / 保存
              </button>
            )}
            {assistFeedback && (
              <span style={{ fontSize: "0.74rem", color: "#6ee7b7", marginLeft: "4px" }}>{assistFeedback}</span>
            )}
          </div>

          {/* Unsupported media & error notices */}
          {unsupportedNotes.length > 0 && (
            <div style={{ fontSize: "0.76rem", color: "#fcd34d", padding: "8px 10px", borderRadius: "8px", background: "rgba(245,158,11,0.12)" }}>
              {unsupportedNotes.map((n, i) => (
                <div key={i}>ℹ️ {n}</div>
              ))}
            </div>
          )}

          {fetchError && (
            <div
              role="alert"
              style={{
                padding: "9px 12px",
                borderRadius: "8px",
                background: "rgba(239,68,68,0.14)",
                border: "1px solid rgba(239,68,68,0.35)",
                color: "#fca5a5",
                fontSize: "0.8rem",
                display: "flex",
                flexDirection: "column",
                gap: "4px",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                <AlertCircle style={{ width: "14px", height: "14px", flexShrink: 0 }} />
                <span>{fetchError}</span>
              </div>
              {failedIngestItems.map((f, idx) => (
                <div key={idx} style={{ paddingLeft: "20px", fontSize: "0.74rem" }}>
                  ・{f}
                </div>
              ))}
            </div>
          )}

          {/* Mandatory Rights Confirmation */}
          <label
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: "8px",
              padding: "10px 12px",
              borderRadius: "8px",
              background: rightsConfirmed ? "rgba(16,185,129,0.12)" : "rgba(255,255,255,0.03)",
              border: rightsConfirmed
                ? "1px solid rgba(16,185,129,0.4)"
                : "1px solid rgba(255,255,255,0.12)",
              fontSize: "0.8rem",
              color: "#f4f4f5",
              cursor: "pointer",
            }}
          >
            <input
              type="checkbox"
              checked={rightsConfirmed}
              onChange={(e) => setRightsConfirmed(e.target.checked)}
              style={{ marginTop: "2px" }}
            />
            <span>
              <strong>この素材を再利用する権限を確認済み</strong>
              <span style={{ display: "block", fontSize: "0.72rem", color: "#a1a1aa", marginTop: "2px" }}>
                自身の投稿・利用許可のある素材のみを取り込み対象とします（無断転載・ウォーターマーク除去禁止）。
              </span>
            </span>
          </label>
        </div>

        {/* Footer */}
        <div
          style={{
            padding: "12px 18px",
            borderTop: "1px solid rgba(255, 255, 255, 0.08)",
            display: "flex",
            justifyContent: "flex-end",
            flexWrap: "wrap",
            gap: "8px",
            background: "rgba(0,0,0,0.25)",
          }}
        >
          <button
            type="button"
            onClick={() => resetAndClose(true)}
            disabled={isApplying}
            style={{
              padding: "8px 14px",
              borderRadius: "8px",
              background: "rgba(255,255,255,0.06)",
              border: "1px solid rgba(255,255,255,0.12)",
              color: "#fff",
              fontSize: "0.84rem",
              cursor: "pointer",
            }}
          >
            キャンセル
          </button>

          {failedIngestItems.length > 0 && (
            <button
              type="button"
              onClick={() => handleReflectToStockForm(true)}
              disabled={!rightsConfirmed || isApplying || !editedText.trim()}
              style={{
                padding: "8px 14px",
                borderRadius: "8px",
                background: "rgba(245, 158, 11, 0.2)",
                border: "1px solid rgba(245, 158, 11, 0.45)",
                color: "#fcd34d",
                fontWeight: "bold",
                fontSize: "0.82rem",
                cursor: !rightsConfirmed || isApplying || !editedText.trim() ? "not-allowed" : "pointer",
              }}
            >
              本文のみでフォームへ反映
            </button>
          )}

          <button
            type="button"
            onClick={() => handleReflectToStockForm(false)}
            disabled={!rightsConfirmed || isApplying || isUploadingLocal || !editedText.trim()}
            style={{
              padding: "8px 18px",
              borderRadius: "8px",
              background:
                !rightsConfirmed || isApplying || isUploadingLocal || !editedText.trim()
                  ? "rgba(37, 99, 235, 0.35)"
                  : "linear-gradient(135deg, #2563eb, #1d4ed8)",
              color: "#fff",
              border: "none",
              fontWeight: "bold",
              fontSize: "0.84rem",
              cursor:
                !rightsConfirmed || isApplying || isUploadingLocal || !editedText.trim()
                  ? "not-allowed"
                  : "pointer",
            }}
          >
            {isApplying ? "メディア取込中..." : "ストックへ反映"}
          </button>
        </div>
      </div>
    </div>
  );
}

async function convertBlobToPng(blob: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("PNG convert failed"))), "image/png");
  });
}
