"use client";

import React, { useState, useEffect, useRef } from "react";
import {
  cleanupUnreferencedUploadedMedia,
  UploadedStockMediaItem,
  uploadStockMediaFile,
} from "@/lib/clientMediaUpload";
import {
  Copy,
  Share2,
  Download,
  ExternalLink,
  Trash2,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Save,
  ClipboardPaste,
  Image as ImageIcon,
  Film,
  Plus,
} from "lucide-react";

export interface ImporterAccountOption {
  id: string;
  handle: string;
}

export interface TrayMediaItem {
  type: "image" | "video";
  url: string;
  previewUrl?: string;
  order: number;
  isR2Uploaded?: boolean;
  durationSeconds?: number;
}

export interface ImportTrayItem {
  id: string;
  platform: "x" | "threads";
  text: string;
  replyContent: string;
  authorName: string;
  originalUrl: string;
  postId?: string;
  mediaItems: TrayMediaItem[];
  uploadingMedia?: boolean;
  errorNote?: string;
}

export interface PostCopyImporterPanelProps {
  currentAccountId: string;
  accounts: ImporterAccountOption[];
  compact?: boolean;
  onApplyToForm?: (result: {
    targetAccountId: string;
    content: string;
    replyContent?: string;
    mediaItems: UploadedStockMediaItem[];
    sourceUrl?: string;
  }) => void;
  onBatchSaved?: (savedCount: number, targetAccountId: string) => void;
}

const STORAGE_KEY = "x_driver_import_tray_v1";
const MAX_TRAY_ITEMS = 20;

function isXDriverR2Url(url: string): boolean {
  const clean = String(url || "").trim().toLowerCase();
  return clean.includes("/x-driver/") && (clean.includes("media.toolking.jp") || clean.includes(".r2.dev") || clean.includes(".r2.cloudflarestorage.com"));
}

function isMediaUrlCandidate(url: string): boolean {
  if (!url || typeof url !== "string") return false;
  if (/^https?:\/\/(www\.)?threads\.(net|com)\/@[^/]+\/post\//i.test(url)) return false;
  if (/^https?:\/\/(www\.|mobile\.)?(x|twitter)\.com\/[^/]+\/status\//i.test(url)) return false;
  if (/^https?:\/\/(www\.)?instagram\.com\/p\//i.test(url)) return false;
  if (url.includes("pbs.twimg.com") || url.includes("video.twimg.com")) return true;
  if (url.includes("cdninstagram") || url.includes("fbcdn") || url.includes("scontent")) return true;
  if (/\.(jpg|jpeg|png|webp|mp4|mov)(\?.*)?$/i.test(url)) return true;
  return false;
}

function inferMediaTypeFromUrl(url: string): "image" | "video" {
  if (
    /\.(mp4|mov|webm)(\?.*)?$/i.test(url) ||
    url.includes("video.twimg.com") ||
    url.includes("/o1/v/") ||
    url.includes("/video/")
  ) {
    return "video";
  }
  return "image";
}

function detectPlatformFromUrl(url: string): "x" | "threads" | null {
  const lower = String(url || "").toLowerCase();
  if (lower.includes("threads.net") || lower.includes("threads.com")) return "threads";
  if (
    lower.includes("x.com") ||
    lower.includes("twitter.com") ||
    lower.includes("fxtwitter.com") ||
    lower.includes("vxtwitter.com") ||
    lower.includes("fixupx.com")
  ) {
    return "x";
  }
  return null;
}

async function convertBlobToPng(blob: Blob): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(blob);
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth || img.width;
        canvas.height = img.naturalHeight || img.height;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Canvas context unavailable");
        ctx.drawImage(img, 0, 0);
        canvas.toBlob(
          (pngBlob) => {
            URL.revokeObjectURL(objectUrl);
            if (!pngBlob) {
              reject(new Error("PNG conversion failed"));
              return;
            }
            resolve(pngBlob);
          },
          "image/png"
        );
      } catch (err) {
        URL.revokeObjectURL(objectUrl);
        reject(err);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("Image decode failed"));
    };
    img.src = objectUrl;
  });
}

export function PostCopyImporterPanel({
  currentAccountId,
  accounts,
  compact = false,
  onApplyToForm,
  onBatchSaved,
}: PostCopyImporterPanelProps) {
  const [targetAccountId, setTargetAccountId] = useState(currentAccountId);
  const [activePlatform, setActivePlatform] = useState<"x" | "threads">("x");
  const [fetchUrlInput, setFetchUrlInput] = useState("");
  const [fetchingUrl, setFetchingUrl] = useState(false);
  const [fetchStatusMsg, setFetchStatusMsg] = useState<{
    type: "success" | "error" | "info";
    text: string;
  } | null>(null);

  const [importTray, setImportTray] = useState<ImportTrayItem[]>([]);
  const [hydrated, setHydrated] = useState(false);

  const [batchSaving, setBatchSaving] = useState(false);
  const [batchProgressText, setBatchProgressText] = useState("");
  const [applyingCardId, setApplyingCardId] = useState<string | null>(null);
  const [cardFeedback, setCardFeedback] = useState<Record<string, string>>({});

  const fileInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  useEffect(() => {
    if (currentAccountId) {
      setTargetAccountId(currentAccountId);
    }
  }, [currentAccountId]);

  // Hydrate persisted import tray (matches Auto-Threads localStorage tray behavior)
  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          setImportTray(parsed.slice(0, MAX_TRAY_ITEMS));
        }
      }
    } catch {
      // Ignore storage errors
    } finally {
      setHydrated(true);
    }
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    try {
      const serializable = importTray.map(({ uploadingMedia, ...rest }) => rest);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(serializable));
    } catch {
      // Ignore storage quota errors
    }
  }, [importTray, hydrated]);

  const setFeedbackForCard = (cardId: string, msg: string) => {
    setCardFeedback((prev) => ({ ...prev, [cardId]: msg }));
    setTimeout(() => {
      setCardFeedback((prev) => {
        if (prev[cardId] !== msg) return prev;
        const next = { ...prev };
        delete next[cardId];
        return next;
      });
    }, 4500);
  };

  // Fetch X or Threads URL via ported Auto-Threads endpoints ($0 API cost, ZERO paid X API fallback)
  const handleFetchUrl = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const rawUrl = fetchUrlInput.trim();
    if (!rawUrl || fetchingUrl) return;

    if (importTray.length >= MAX_TRAY_ITEMS) {
      setFetchStatusMsg({
        type: "error",
        text: `トレイの保持上限（最大${MAX_TRAY_ITEMS}件）に達しています。一度ストックへ保存するか不要なカードを削除してください。`,
      });
      return;
    }

    // Auto-switch platform tab when user pastes the other platform's URL
    const detected = detectPlatformFromUrl(rawUrl);
    const effectivePlatform = detected || activePlatform;
    if (detected && detected !== activePlatform) {
      setActivePlatform(detected);
    }

    setFetchingUrl(true);
    setFetchStatusMsg(null);

    try {
      const endpoint =
        effectivePlatform === "x" ? "/api/x/fetch-url" : "/api/threads/fetch-url";
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: rawUrl }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success || !data.post) {
        // Smooth fallback matching Auto-Threads: add draft card preserving URL so user can paste manually
        const authorGuess = rawUrl.match(/@([a-zA-Z0-9_.-]+)/)?.[1] || "";
        const draftItem: ImportTrayItem = {
          id: Math.random().toString(36).substring(2, 10),
          platform: effectivePlatform,
          text: "",
          replyContent: "",
          authorName: authorGuess,
          originalUrl: rawUrl,
          mediaItems: [],
          errorNote:
            data.error ||
            "自動取得できませんでした（非公開・削除済み・一時制限）。本文や画像を貼り付けてそのまま利用できます。",
        };
        setImportTray((prev) => [draftItem, ...prev]);
        setFetchUrlInput("");
        setFetchStatusMsg({
          type: "info",
          text:
            data.error ||
            "自動取得できなかったため下書きカードをトレイに追加しました。本文・画像を直接貼り付けできます（追加API費用: $0）。",
        });
        return;
      }

      const post = data.post;
      const rawMediaItems: TrayMediaItem[] = Array.isArray(post.mediaItems)
        ? post.mediaItems.map((m: any, idx: number) => ({
            type: m.type === "video" ? "video" : "image",
            url: String(m.url || ""),
            previewUrl: m.previewUrl || (m.type === "image" ? m.url : undefined),
            order: typeof m.order === "number" ? m.order : idx,
            isR2Uploaded: isXDriverR2Url(String(m.url || "")),
            durationSeconds: m.durationSeconds,
          }))
        : (Array.isArray(post.mediaUrls) ? post.mediaUrls : []).map((u: string, idx: number) => ({
            type: inferMediaTypeFromUrl(u),
            url: u,
            previewUrl: inferMediaTypeFromUrl(u) === "image" ? u : undefined,
            order: idx,
            isR2Uploaded: isXDriverR2Url(u),
          }));

      const newItem: ImportTrayItem = {
        id: Math.random().toString(36).substring(2, 10),
        platform: effectivePlatform,
        text: String(post.text || ""),
        replyContent: "",
        authorName: String(post.authorName || "").replace(/^@/, ""),
        originalUrl: String(post.originalUrl || rawUrl),
        postId: post.postId || post.shortcode,
        mediaItems: rawMediaItems.filter((m) => Boolean(m.url)),
      };

      setImportTray((prev) => [newItem, ...prev]);
      setFetchUrlInput("");
      setFetchStatusMsg({
        type: "success",
        text: `✓ ${
          effectivePlatform === "x"
            ? `X投稿を取得しました（${data.providerUsed || "Auto-Threads方式"} / 追加API費用: $0）`
            : "Threads投稿を取得しました（Auto-Threads方式 / 追加API費用: $0）"
        } — メディア ${newItem.mediaItems.length} 件`,
      });
    } catch (err: any) {
      setFetchStatusMsg({
        type: "error",
        text: `取得通信エラー: ${err?.message || "ネットワークエラー"}`,
      });
    } finally {
      setFetchingUrl(false);
    }
  };

  const handleAddEmptyDraftCard = () => {
    if (importTray.length >= MAX_TRAY_ITEMS) return;
    const newItem: ImportTrayItem = {
      id: Math.random().toString(36).substring(2, 10),
      platform: activePlatform,
      text: "",
      replyContent: "",
      authorName: "",
      originalUrl: "",
      mediaItems: [],
    };
    setImportTray((prev) => [newItem, ...prev]);
  };

  const updateTrayItem = (id: string, patch: Partial<ImportTrayItem>) => {
    setImportTray((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  };

  const removeTrayItem = (id: string) => {
    const target = importTray.find((it) => it.id === id);
    if (target) {
      for (const m of target.mediaItems) {
        if (m.isR2Uploaded && m.url) {
          cleanupUnreferencedUploadedMedia(targetAccountId, m.url);
        }
      }
    }
    setImportTray((prev) => prev.filter((it) => it.id !== id));
  };

  const clearTray = () => {
    for (const item of importTray) {
      for (const m of item.mediaItems) {
        if (m.isR2Uploaded && m.url) {
          cleanupUnreferencedUploadedMedia(targetAccountId, m.url);
        }
      }
    }
    setImportTray([]);
  };

  const removeMediaFromItem = (itemId: string, mediaUrl: string) => {
    const target = importTray.find((it) => it.id === itemId);
    const media = target?.mediaItems.find((m) => m.url === mediaUrl);
    if (media?.isR2Uploaded) {
      cleanupUnreferencedUploadedMedia(targetAccountId, media.url);
    }
    setImportTray((prev) =>
      prev.map((it) => {
        if (it.id !== itemId) return it;
        const nextMedia = it.mediaItems
          .filter((m) => m.url !== mediaUrl)
          .map((m, idx) => ({ ...m, order: idx }));
        return { ...it, mediaItems: nextMedia };
      })
    );
  };

  const reorderMediaInItem = (itemId: string, index: number, direction: "left" | "right") => {
    setImportTray((prev) =>
      prev.map((it) => {
        if (it.id !== itemId) return it;
        const targetIdx = direction === "left" ? index - 1 : index + 1;
        if (targetIdx < 0 || targetIdx >= it.mediaItems.length) return it;
        const arr = [...it.mediaItems];
        const tmp = arr[index];
        arr[index] = arr[targetIdx];
        arr[targetIdx] = tmp;
        return {
          ...it,
          mediaItems: arr.map((m, idx) => ({ ...m, order: idx })),
        };
      })
    );
  };

  const addMediaUrlsToItem = (itemId: string, urls: string[]) => {
    if (urls.length === 0) return;
    setImportTray((prev) =>
      prev.map((it) => {
        if (it.id !== itemId) return it;
        const seen = new Set(it.mediaItems.map((m) => m.url.split("?")[0]));
        const next = [...it.mediaItems];
        for (const u of urls) {
          const base = u.split("?")[0];
          if (seen.has(base)) continue;
          seen.add(base);
          const type = inferMediaTypeFromUrl(u);
          next.push({
            type,
            url: u,
            previewUrl: type === "image" ? u : undefined,
            order: next.length,
            isR2Uploaded: isXDriverR2Url(u),
          });
        }
        return { ...it, mediaItems: next };
      })
    );
  };

  // Upload local pasted/dropped/selected files via X-Driver's existing auto-compression + R2 direct PUT
  const uploadLocalFilesForItem = async (
    itemId: string,
    files: File[],
    explicitKind?: "IMAGE" | "VIDEO"
  ) => {
    const validFiles = files.filter(
      (f) => f.type.startsWith("image/") || f.type.startsWith("video/")
    );
    if (validFiles.length === 0 || !targetAccountId) return;

    updateTrayItem(itemId, { uploadingMedia: true, errorNote: undefined });
    try {
      const current = importTray.find((it) => it.id === itemId);
      const existingUploaded: UploadedStockMediaItem[] = (current?.mediaItems || []).map((m, i) => ({
        url: m.url,
        kind: m.type === "video" ? "VIDEO" : "IMAGE",
        name: `media_${i + 1}`,
      }));

      const newlyAdded: TrayMediaItem[] = [];
      let workingExisting = [...existingUploaded];

      for (const file of validFiles) {
        const expectedKind: "IMAGE" | "VIDEO" =
          explicitKind || (file.type.startsWith("video/") ? "VIDEO" : "IMAGE");
        const uploaded = await uploadStockMediaFile({
          accountId: targetAccountId,
          file,
          expectedKind,
          existingItems: workingExisting,
          onStageChange: (label) => setFeedbackForCard(itemId, `⏳ ${label}`),
        });
        workingExisting = [...workingExisting, uploaded];
        newlyAdded.push({
          type: uploaded.kind === "VIDEO" ? "video" : "image",
          url: uploaded.url,
          previewUrl: uploaded.kind === "IMAGE" ? uploaded.url : undefined,
          order: workingExisting.length - 1,
          isR2Uploaded: true,
          durationSeconds: uploaded.durationSeconds,
        });
      }

      setImportTray((prev) =>
        prev.map((it) => {
          if (it.id !== itemId) return it;
          const combined = [...it.mediaItems, ...newlyAdded].map((m, idx) => ({
            ...m,
            order: idx,
          }));
          return { ...it, mediaItems: combined, uploadingMedia: false };
        })
      );
      setFeedbackForCard(itemId, `✓ ${newlyAdded.length}件のメディアを追加しました（R2保存済み）`);
    } catch (err: any) {
      updateTrayItem(itemId, {
        uploadingMedia: false,
        errorNote: err?.message || "メディアのアップロードに失敗しました。",
      });
    }
  };

  // Clipboard paste handler (matches Auto-Threads HTML <img>, plain URL, and image/video binary paste)
  const handleCardPaste = (itemId: string, e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    const files: File[] = [];
    if (items) {
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.startsWith("image/") || items[i].type.startsWith("video/")) {
          const f = items[i].getAsFile();
          if (f) files.push(f);
        }
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      uploadLocalFilesForItem(itemId, files);
      return;
    }

    // Check HTML <img src="..."> (browser "Copy Image")
    const htmlText = e.clipboardData?.getData("text/html") || "";
    const extracted: string[] = [];
    if (htmlText) {
      const matches = [...htmlText.matchAll(/<img[^>]+src=["']([^"']+)["']/gi)].map((m) => m[1]);
      for (const u of matches) {
        const clean = u.replace(/&amp;/g, "&");
        if (isMediaUrlCandidate(clean)) extracted.push(clean);
      }
    }
    if (extracted.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      addMediaUrlsToItem(itemId, extracted);
      setFeedbackForCard(itemId, `✓ クリップボードから画像URL ${extracted.length}件を取り込みました`);
    }
  };

  const handleClipboardButton = async (itemId: string) => {
    try {
      if (navigator.clipboard && navigator.clipboard.read) {
        const clipboardItems = await navigator.clipboard.read();
        const files: File[] = [];
        for (const item of clipboardItems) {
          for (const type of item.types) {
            if (type.startsWith("image/") || type.startsWith("video/")) {
              const blob = await item.getType(type);
              const ext = type.split("/")[1] || "png";
              files.push(new File([blob], `clipboard.${ext}`, { type }));
            }
          }
        }
        if (files.length > 0) {
          await uploadLocalFilesForItem(itemId, files);
          return;
        }
      }
      if (navigator.clipboard && navigator.clipboard.readText) {
        const text = await navigator.clipboard.readText();
        const urls = (text.match(/https?:\/\/[^\s"']+/g) || []).filter(isMediaUrlCandidate);
        if (urls.length > 0) {
          addMediaUrlsToItem(itemId, urls);
          setFeedbackForCard(itemId, `✓ クリップボードからメディアURL ${urls.length}件を追加しました`);
          return;
        }
      }
      setFeedbackForCard(
        itemId,
        "ℹ️ クリップボードに画像が見つかりませんでした。カード上で Ctrl+V またはファイル選択をお試しください。"
      );
    } catch {
      setFeedbackForCard(
        itemId,
        "ℹ️ ブラウザ制限のため、カード内をクリックして Ctrl+V（またはファイル選択）で貼り付けてください。"
      );
    }
  };

  // Helper: fetch blob cleanly (direct fetch first, fallback to authenticated CORS-safe proxy_media)
  const fetchMediaBlobForCopyOrShare = async (
    url: string,
    expectedKind: "IMAGE" | "VIDEO"
  ): Promise<Blob> => {
    // 1. Try direct fetch (works for R2 media.toolking.jp and CORS-open CDNs)
    try {
      const directRes = await fetch(url);
      if (directRes.ok) {
        return await directRes.blob();
      }
    } catch {
      // Fallback to authenticated server relay for CORS-restricted Threads/X CDNs
    }

    const proxyRes = await fetch(`/api/accounts/${targetAccountId}/import-post`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "proxy_media",
        mediaUrl: url,
        expectedKind,
      }),
    });
    if (!proxyRes.ok) {
      const errJson = await proxyRes.json().catch(() => ({}));
      throw new Error(errJson.error || `HTTP ${proxyRes.status}`);
    }
    return await proxyRes.blob();
  };

  // Copy text
  const handleCopyText = async (item: ImportTrayItem) => {
    if (!item.text.trim()) return;
    try {
      await navigator.clipboard.writeText(item.text);
      setFeedbackForCard(item.id, "✓ 本文をクリップボードにコピーしました");
    } catch {
      setFeedbackForCard(item.id, "⚠️ クリップボードへのコピーがブロックされました");
    }
  };

  // Copy image to clipboard (supports both X & Threads CDN via CORS-safe relay!)
  const handleCopyImage = async (item: ImportTrayItem, specificUrl?: string) => {
    const imgUrl = specificUrl || item.mediaItems.find((m) => m.type === "image")?.url;
    if (!imgUrl) return;
    try {
      if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) {
        throw new Error("UNSUPPORTED");
      }
      setFeedbackForCard(item.id, "⏳ 画像コピー準備中...");
      const blob = await fetchMediaBlobForCopyOrShare(imgUrl, "IMAGE");
      const pngBlob = blob.type === "image/png" ? blob : await convertBlobToPng(blob);
      await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
      setFeedbackForCard(item.id, "✓ 画像をクリップボードにコピーしました");
    } catch {
      // Mobile/browser fallback: open image in new tab for long-press save
      window.open(imgUrl, "_blank", "noopener,noreferrer");
      setFeedbackForCard(
        item.id,
        "ℹ️ この端末では直接コピー制限があるため画像を開きました（長押し保存またはストック保存をご利用ください）"
      );
    }
  };

  // Save or Share video (Web Share API on mobile -> download + text copy -> direct open fallback)
  const handleSaveOrShareVideo = async (item: ImportTrayItem, specificUrl?: string) => {
    const vidUrl = specificUrl || item.mediaItems.find((m) => m.type === "video")?.url;
    if (!vidUrl) return;

    try {
      setFeedbackForCard(item.id, "⏳ 動画を準備中...");
      const blob = await fetchMediaBlobForCopyOrShare(vidUrl, "VIDEO");
      const file = new File([blob], "x-driver-video.mp4", { type: "video/mp4" });

      if (
        typeof navigator !== "undefined" &&
        typeof navigator.share === "function" &&
        typeof navigator.canShare === "function" &&
        navigator.canShare({ files: [file] })
      ) {
        await navigator.share({
          text: item.text.trim() || undefined,
          files: [file],
        });
        setFeedbackForCard(item.id, "✓ 共有シートを開きました");
        return;
      }

      const dlUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = dlUrl;
      a.download = `x-driver-video-${item.postId || "clip"}.mp4`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(dlUrl);

      if (item.text.trim()) {
        await navigator.clipboard.writeText(item.text).catch(() => {});
      }
      setFeedbackForCard(item.id, "✓ 動画を保存し、本文もコピーしました");
    } catch {
      window.open(vidUrl, "_blank", "noopener,noreferrer");
      setFeedbackForCard(
        item.id,
        "ℹ️ 容量超過またはCORS制限のため動画リンクを別タブで開きました（保存してご利用ください）"
      );
    }
  };

  // Helper: mirror all external media items on a card into X-Driver's isolated R2 path
  const resolveAndMirrorMediaForAccount = async (
    item: ImportTrayItem,
    accountId: string
  ): Promise<{
    ok: boolean;
    mediaItems: UploadedStockMediaItem[];
    newlyMirroredUrls: string[];
    error?: string;
  }> => {
    const images = item.mediaItems.filter((m) => m.type === "image");
    const videos = item.mediaItems.filter((m) => m.type === "video");

    if (images.length > 0 && videos.length > 0) {
      return {
        ok: false,
        mediaItems: [],
        newlyMirroredUrls: [],
        error: "X投稿では画像と動画を同時に添付できません。どちらかを削除してください。",
      };
    }
    if (images.length > 4) {
      return {
        ok: false,
        mediaItems: [],
        newlyMirroredUrls: [],
        error: `画像は最大4枚までです（現在${images.length}枚）。不要な画像を削除してください。`,
      };
    }
    if (videos.length > 1) {
      return {
        ok: false,
        mediaItems: [],
        newlyMirroredUrls: [],
        error: "動画は1投稿あたり1本までです。",
      };
    }

    const resolved: UploadedStockMediaItem[] = [];
    const newlyMirroredUrls: string[] = [];

    for (let i = 0; i < item.mediaItems.length; i++) {
      const m = item.mediaItems[i];
      if (m.isR2Uploaded || isXDriverR2Url(m.url)) {
        resolved.push({
          url: m.url,
          kind: m.type === "video" ? "VIDEO" : "IMAGE",
          name: `media_${i + 1}.${m.type === "video" ? "mp4" : "jpg"}`,
          durationSeconds: m.durationSeconds,
          isNewlyUploaded: Boolean(m.isR2Uploaded),
        });
        continue;
      }

      const res = await fetch(`/api/accounts/${accountId}/import-post`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "ingest_media",
          mediaUrl: m.url,
          expectedKind: m.type === "video" ? "VIDEO" : "IMAGE",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success || !data.url) {
        // Roll back any newly mirrored R2 objects for this card
        for (const u of newlyMirroredUrls) {
          await cleanupUnreferencedUploadedMedia(accountId, u);
        }
        return {
          ok: false,
          mediaItems: [],
          newlyMirroredUrls: [],
          error: `${m.type === "video" ? "動画" : "画像"} #${i + 1} のR2保存に失敗: ${
            data.error || `HTTP ${res.status}`
          }`,
        };
      }

      newlyMirroredUrls.push(data.url);
      resolved.push({
        url: data.url,
        kind: m.type === "video" ? "VIDEO" : "IMAGE",
        name: `imported_${i + 1}.${m.type === "video" ? "mp4" : "jpg"}`,
        sizeBytes: data.sizeBytes,
        durationSeconds: m.durationSeconds,
        isNewlyUploaded: true,
      });
    }

    return { ok: true, mediaItems: resolved, newlyMirroredUrls };
  };

  // Single-card reflect to New Stock Composer (when on Stock page modal)
  const handleReflectCardToForm = async (item: ImportTrayItem) => {
    if (!onApplyToForm || !targetAccountId || applyingCardId) return;
    if (!item.text.trim()) {
      updateTrayItem(item.id, { errorNote: "本文を入力または取得してから反映してください。" });
      return;
    }

    setApplyingCardId(item.id);
    updateTrayItem(item.id, { errorNote: undefined });

    try {
      const mirrored = await resolveAndMirrorMediaForAccount(item, targetAccountId);
      if (!mirrored.ok) {
        updateTrayItem(item.id, { errorNote: mirrored.error });
        return;
      }

      onApplyToForm({
        targetAccountId,
        content: item.text.trim(),
        replyContent: item.replyContent.trim() || undefined,
        mediaItems: mirrored.mediaItems,
        sourceUrl: item.originalUrl || undefined,
      });

      // Remove reflected card from tray (its R2 files now belong to the Stock form)
      setImportTray((prev) => prev.filter((it) => it.id !== item.id));
    } catch (err: any) {
      updateTrayItem(item.id, {
        errorNote: err?.message || "フォーム反映中にエラーが発生しました。",
      });
    } finally {
      setApplyingCardId(null);
    }
  };

  // Batch save entire tray directly to X-Driver's Stock API (matches Auto-Threads batch save!)
  const handleBatchSaveTray = async () => {
    if (!targetAccountId || importTray.length === 0 || batchSaving) return;

    setBatchSaving(true);
    setFetchStatusMsg(null);
    setBatchProgressText(`0 / ${importTray.length} 件を保存中...`);

    const savedIds = new Set<string>();
    const errorMap: Record<string, string> = {};

    try {
      for (let idx = 0; idx < importTray.length; idx++) {
        const item = importTray[idx];
        setBatchProgressText(`${idx + 1} / ${importTray.length} 件をR2取り込み＆ストック保存中...`);

        const textToSave = item.text.trim();
        if (!textToSave) {
          errorMap[item.id] = "本文が空のためスキップしました。本文を入力してください。";
          continue;
        }

        const mirrored = await resolveAndMirrorMediaForAccount(item, targetAccountId);
        if (!mirrored.ok) {
          errorMap[item.id] = mirrored.error || "メディアのR2保存に失敗しました。";
          continue;
        }

        const mediaUrlsStr =
          mirrored.mediaItems.length > 0
            ? mirrored.mediaItems.map((m) => m.url).join(",")
            : undefined;

        const res = await fetch(`/api/accounts/${targetAccountId}/stock`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            content: textToSave,
            mediaUrls: mediaUrlsStr,
            replyContent: item.replyContent.trim() || undefined,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          // Clean up newly mirrored files if stock creation failed
          for (const u of mirrored.newlyMirroredUrls) {
            await cleanupUnreferencedUploadedMedia(targetAccountId, u);
          }
          errorMap[item.id] = data.error || `ストック保存失敗 (HTTP ${res.status})`;
          continue;
        }

        savedIds.add(item.id);
      }

      // Remove saved cards; annotate any failed cards in tray
      setImportTray((prev) =>
        prev
          .filter((it) => !savedIds.has(it.id))
          .map((it) => (errorMap[it.id] ? { ...it, errorNote: errorMap[it.id] } : it))
      );

      const savedCount = savedIds.size;
      const failedCount = Object.keys(errorMap).length;

      if (savedCount > 0 && failedCount === 0) {
        setFetchStatusMsg({
          type: "success",
          text: `🎉 ${savedCount}件の投稿（画像・動画はX-Driver専用R2へ保存済み）をストックに登録しました！`,
        });
      } else if (savedCount > 0 && failedCount > 0) {
        setFetchStatusMsg({
          type: "info",
          text: `${savedCount}件をストック登録しました（${failedCount}件はエラーのためトレイに残しています）。`,
        });
      } else {
        setFetchStatusMsg({
          type: "error",
          text: "ストック登録に失敗しました。各カードのエラー内容を確認してください。",
        });
      }

      if (savedCount > 0 && onBatchSaved) {
        onBatchSaved(savedCount, targetAccountId);
      }
    } catch (err: any) {
      setFetchStatusMsg({
        type: "error",
        text: `一括保存中にエラーが発生しました: ${err?.message || "通信エラー"}`,
      });
    } finally {
      setBatchSaving(false);
      setBatchProgressText("");
    }
  };

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: compact ? "12px" : "16px",
        width: "100%",
        boxSizing: "border-box",
        minWidth: 0,
      }}
    >
      {/* Header & Target Account */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "10px",
          paddingBottom: "10px",
          borderBottom: "1px solid rgba(255,255,255,0.08)",
        }}
      >
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: compact ? "0.96rem" : "1.1rem", fontWeight: "bold", color: "#fff" }}>
            ⚡ X / Threads 投稿コピー＆一括ストック取得（Auto-Threads方式）
          </div>
          <div style={{ fontSize: "0.75rem", color: "#a1a1aa", marginTop: "2px" }}>
            URLを貼るだけで本文・画像・動画を自動取得（追加API費用: $0 / X公式有料API不使用）
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
          <label style={{ fontSize: "0.75rem", color: "#a1a1aa" }}>保存先:</label>
          <select
            value={targetAccountId}
            onChange={(e) => setTargetAccountId(e.target.value)}
            style={{
              padding: "6px 10px",
              borderRadius: "8px",
              background: "rgba(0,0,0,0.45)",
              border: "1px solid rgba(255,255,255,0.18)",
              color: "#60a5fa",
              fontWeight: "bold",
              fontSize: "0.82rem",
              maxWidth: "190px",
            }}
          >
            {accounts.map((a) => (
              <option key={a.id} value={a.id} style={{ background: "#0f172a", color: "#fff" }}>
                @{a.handle.replace(/^@/, "")}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Platform Selector Tabs (Exact Auto-Threads UX) */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "8px" }}>
        <div
          style={{
            display: "inline-flex",
            gap: "6px",
            padding: "4px",
            borderRadius: "10px",
            background: "rgba(0,0,0,0.4)",
            border: "1px solid rgba(255,255,255,0.1)",
          }}
        >
          <button
            type="button"
            onClick={() => setActivePlatform("x")}
            style={{
              padding: "7px 14px",
              borderRadius: "8px",
              border: activePlatform === "x" ? "1px solid rgba(255,255,255,0.22)" : "1px solid transparent",
              background:
                activePlatform === "x"
                  ? "linear-gradient(135deg, #334155, #0f172a)"
                  : "transparent",
              color: activePlatform === "x" ? "#fff" : "#94a3b8",
              fontSize: "0.82rem",
              fontWeight: "bold",
              cursor: "pointer",
            }}
          >
            𝕏 X (Twitter) 取得
          </button>
          <button
            type="button"
            onClick={() => setActivePlatform("threads")}
            style={{
              padding: "7px 14px",
              borderRadius: "8px",
              border: activePlatform === "threads" ? "1px solid rgba(167,139,250,0.4)" : "1px solid transparent",
              background:
                activePlatform === "threads"
                  ? "linear-gradient(135deg, #7c3aed, #6d28d9)"
                  : "transparent",
              color: activePlatform === "threads" ? "#fff" : "#94a3b8",
              fontSize: "0.82rem",
              fontWeight: "bold",
              cursor: "pointer",
            }}
          >
            🧵 Threads 取得
          </button>
        </div>

        <button
          type="button"
          onClick={handleAddEmptyDraftCard}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "4px",
            padding: "6px 10px",
            borderRadius: "7px",
            background: "rgba(255,255,255,0.06)",
            border: "1px solid rgba(255,255,255,0.14)",
            color: "#d4d4d8",
            fontSize: "0.75rem",
            cursor: "pointer",
          }}
        >
          <Plus style={{ width: "13px", height: "13px" }} />
          手動貼り付けカード追加
        </button>
      </div>

      {/* URL Input Form */}
      <form
        onSubmit={handleFetchUrl}
        style={{ display: "flex", gap: "8px", flexWrap: "wrap", width: "100%" }}
      >
        <input
          type="url"
          value={fetchUrlInput}
          onChange={(e) => setFetchUrlInput(e.target.value)}
          placeholder={
            activePlatform === "x"
              ? "X投稿URLを貼り付け (例: https://x.com/user/status/123456...)"
              : "Threads投稿URLを貼り付け (例: https://www.threads.net/@user/post/...)"
          }
          style={{
            flex: "1 1 220px",
            minWidth: 0,
            padding: "10px 12px",
            borderRadius: "9px",
            background: "rgba(0,0,0,0.5)",
            border: "1px solid rgba(255,255,255,0.16)",
            color: "#fff",
            fontSize: "0.86rem",
            boxSizing: "border-box",
          }}
        />
        <button
          type="submit"
          disabled={fetchingUrl || !fetchUrlInput.trim()}
          style={{
            padding: "10px 16px",
            borderRadius: "9px",
            background:
              fetchingUrl || !fetchUrlInput.trim()
                ? "rgba(245, 158, 11, 0.3)"
                : "linear-gradient(135deg, #f59e0b, #ea580c)",
            color: "#09090b",
            border: "none",
            fontWeight: "bold",
            fontSize: "0.84rem",
            cursor: fetchingUrl || !fetchUrlInput.trim() ? "not-allowed" : "pointer",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            gap: "6px",
            whiteSpace: "nowrap",
          }}
        >
          {fetchingUrl ? (
            <>
              <Loader2 style={{ width: "15px", height: "15px", animation: "spin 1s linear infinite" }} />
              取得中...
            </>
          ) : (
            <span>
              {activePlatform === "x"
                ? "𝕏 取得してトレイに追加"
                : "🧵 取得してトレイに追加"}
            </span>
          )}
        </button>
      </form>

      {/* Status Banner */}
      {fetchStatusMsg && (
        <div
          style={{
            padding: "9px 12px",
            borderRadius: "8px",
            fontSize: "0.78rem",
            display: "flex",
            alignItems: "center",
            gap: "8px",
            background:
              fetchStatusMsg.type === "success"
                ? "rgba(16, 185, 129, 0.14)"
                : fetchStatusMsg.type === "error"
                  ? "rgba(239, 68, 68, 0.14)"
                  : "rgba(59, 130, 246, 0.14)",
            border:
              fetchStatusMsg.type === "success"
                ? "1px solid rgba(16, 185, 129, 0.35)"
                : fetchStatusMsg.type === "error"
                  ? "1px solid rgba(239, 68, 68, 0.35)"
                  : "1px solid rgba(59, 130, 246, 0.35)",
            color:
              fetchStatusMsg.type === "success"
                ? "#6ee7b7"
                : fetchStatusMsg.type === "error"
                  ? "#fca5a5"
                  : "#93c5fd",
          }}
        >
          {fetchStatusMsg.type === "success" ? (
            <CheckCircle2 style={{ width: "15px", height: "15px", flexShrink: 0 }} />
          ) : (
            <AlertCircle style={{ width: "15px", height: "15px", flexShrink: 0 }} />
          )}
          <span>{fetchStatusMsg.text}</span>
        </div>
      )}

      {/* Import Tray Header */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "8px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "0.84rem", fontWeight: "bold", color: "#e4e4e7" }}>
          <span>📦 一括保存トレイ</span>
          <span
            style={{
              fontSize: "0.72rem",
              padding: "2px 8px",
              borderRadius: "999px",
              background: "rgba(245, 158, 11, 0.18)",
              border: "1px solid rgba(245, 158, 11, 0.35)",
              color: "#fcd34d",
            }}
          >
            {importTray.length} / 最大{MAX_TRAY_ITEMS}件
          </span>
        </div>
        {importTray.length > 0 && (
          <button
            type="button"
            onClick={clearTray}
            style={{
              background: "none",
              border: "none",
              color: "#94a3b8",
              fontSize: "0.75rem",
              cursor: "pointer",
              textDecoration: "underline",
            }}
          >
            トレイをクリア
          </button>
        )}
      </div>

      {/* Tray Cards */}
      {importTray.length === 0 ? (
        <div
          style={{
            padding: "24px 14px",
            borderRadius: "10px",
            border: "1px dashed rgba(255,255,255,0.14)",
            textAlign: "center",
            color: "#94a3b8",
            fontSize: "0.78rem",
            lineHeight: "1.6",
          }}
        >
          <div style={{ fontWeight: "bold", color: "#d4d4d8", marginBottom: "4px" }}>
            まだトレイに投稿がありません
          </div>
          <div>
            X または Threads の投稿URLを上に入力して取得すると、ここにプレビューカードが追加されます。
            <br />
            複数件をまとめて編集・コピー・ストック登録できます（最大20件まで自動保持）。
          </div>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: compact
                ? "1fr"
                : "repeat(auto-fit, minmax(300px, 1fr))",
              gap: "12px",
            }}
          >
            {importTray.map((item, idx) => {
              const hasImage = item.mediaItems.some((m) => m.type === "image");
              const hasVideo = item.mediaItems.some((m) => m.type === "video");
              const feedback = cardFeedback[item.id];

              return (
                <div
                  key={item.id}
                  onPaste={(e) => handleCardPaste(item.id, e)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    const files = Array.from(e.dataTransfer.files);
                    if (files.length > 0) uploadLocalFilesForItem(item.id, files);
                  }}
                  style={{
                    background: "rgba(9, 9, 11, 0.72)",
                    border: "1px solid rgba(255,255,255,0.14)",
                    borderRadius: "11px",
                    padding: "12px",
                    display: "flex",
                    flexDirection: "column",
                    gap: "10px",
                    minWidth: 0,
                    boxSizing: "border-box",
                  }}
                >
                  {/* Card Top Bar */}
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "6px",
                      flexWrap: "wrap",
                      borderBottom: "1px solid rgba(255,255,255,0.08)",
                      paddingBottom: "7px",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap", fontSize: "0.75rem" }}>
                      <span
                        style={{
                          padding: "1px 6px",
                          borderRadius: "5px",
                          background: "rgba(245, 158, 11, 0.2)",
                          color: "#fcd34d",
                          fontWeight: "bold",
                        }}
                      >
                        #{idx + 1}
                      </span>
                      <span
                        style={{
                          padding: "1px 6px",
                          borderRadius: "5px",
                          background:
                            item.platform === "threads"
                              ? "rgba(139, 92, 246, 0.22)"
                              : "rgba(59, 130, 246, 0.2)",
                          color: item.platform === "threads" ? "#c4b5fd" : "#93c5fd",
                          fontWeight: "bold",
                        }}
                      >
                        {item.platform === "threads" ? "Threads" : "𝕏 X"}
                      </span>
                      {item.authorName && (
                        <span style={{ color: "#e4e4e7", fontWeight: "600" }}>
                          @{item.authorName}
                        </span>
                      )}
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                      {item.originalUrl && (
                        <a
                          href={item.originalUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          style={{
                            fontSize: "0.72rem",
                            color: "#fbbf24",
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "3px",
                            textDecoration: "none",
                          }}
                        >
                          <span>{item.platform === "threads" ? "Threadsで開く" : "Xで開く"}</span>
                          <ExternalLink style={{ width: "11px", height: "11px" }} />
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => removeTrayItem(item.id)}
                        style={{
                          background: "none",
                          border: "none",
                          color: "#94a3b8",
                          cursor: "pointer",
                          padding: "2px",
                        }}
                        title="カードを削除"
                      >
                        <Trash2 style={{ width: "15px", height: "15px" }} />
                      </button>
                    </div>
                  </div>

                  {/* Card Error Note */}
                  {item.errorNote && (
                    <div
                      style={{
                        padding: "7px 10px",
                        borderRadius: "7px",
                        background: "rgba(239, 68, 68, 0.14)",
                        border: "1px solid rgba(239, 68, 68, 0.32)",
                        color: "#fca5a5",
                        fontSize: "0.74rem",
                      }}
                    >
                      ⚠️ {item.errorNote}
                    </div>
                  )}

                  {/* Editable Textarea */}
                  <div>
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        fontSize: "0.72rem",
                        color: "#a1a1aa",
                        marginBottom: "4px",
                      }}
                    >
                      <span>投稿本文（直接編集・画像ペースト対応）</span>
                      <span>{item.text.length} 文字</span>
                    </div>
                    <textarea
                      rows={4}
                      value={item.text}
                      onChange={(e) => updateTrayItem(item.id, { text: e.target.value })}
                      placeholder="取得した投稿本文がここに表示されます（直接編集可）..."
                      style={{
                        width: "100%",
                        padding: "8px 10px",
                        borderRadius: "8px",
                        background: "rgba(0,0,0,0.45)",
                        border: "1px solid rgba(255,255,255,0.14)",
                        color: "#fff",
                        fontSize: "0.84rem",
                        lineHeight: "1.45",
                        boxSizing: "border-box",
                        resize: "vertical",
                      }}
                    />
                  </div>

                  {/* Media Previews with Reorder & Remove */}
                  <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        flexWrap: "wrap",
                        gap: "6px",
                      }}
                    >
                      <span style={{ fontSize: "0.74rem", fontWeight: "bold", color: "#d4d4d8" }}>
                        🖼️ 取得メディア ({item.mediaItems.length}件)
                      </span>
                      <div style={{ display: "flex", gap: "5px", flexWrap: "wrap" }}>
                        <input
                          ref={(el) => {
                            fileInputRefs.current[item.id] = el;
                          }}
                          type="file"
                          accept="image/jpeg,image/png,image/webp,video/mp4"
                          multiple
                          style={{ display: "none" }}
                          onChange={(e) => {
                            if (e.target.files && e.target.files.length > 0) {
                              uploadLocalFilesForItem(item.id, Array.from(e.target.files));
                              e.target.value = "";
                            }
                          }}
                        />
                        <button
                          type="button"
                          onClick={() => handleClipboardButton(item.id)}
                          disabled={item.uploadingMedia}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "3px",
                            padding: "3px 8px",
                            borderRadius: "6px",
                            background: "rgba(59, 130, 246, 0.14)",
                            border: "1px solid rgba(59, 130, 246, 0.3)",
                            color: "#93c5fd",
                            fontSize: "0.71rem",
                            cursor: "pointer",
                          }}
                        >
                          <ClipboardPaste style={{ width: "11px", height: "11px" }} />
                          貼付
                        </button>
                        <button
                          type="button"
                          onClick={() => fileInputRefs.current[item.id]?.click()}
                          disabled={item.uploadingMedia}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "3px",
                            padding: "3px 8px",
                            borderRadius: "6px",
                            background: "rgba(139, 92, 246, 0.14)",
                            border: "1px solid rgba(139, 92, 246, 0.3)",
                            color: "#c4b5fd",
                            fontSize: "0.71rem",
                            cursor: "pointer",
                          }}
                        >
                          <ImageIcon style={{ width: "11px", height: "11px" }} />
                          ファイル追加
                        </button>
                      </div>
                    </div>

                    {item.mediaItems.length > 0 && (
                      <div
                        style={{
                          display: "grid",
                          gridTemplateColumns: "repeat(auto-fill, minmax(112px, 1fr))",
                          gap: "7px",
                          padding: "6px",
                          borderRadius: "8px",
                          background: "rgba(0,0,0,0.5)",
                          border: "1px solid rgba(255,255,255,0.1)",
                        }}
                      >
                        {item.mediaItems.map((m, mIdx) => (
                          <div
                            key={`${m.url}-${mIdx}`}
                            style={{
                              position: "relative",
                              borderRadius: "7px",
                              overflow: "hidden",
                              border: "1px solid rgba(255,255,255,0.14)",
                              background: "#000",
                              height: "108px",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "center",
                            }}
                          >
                            {m.type === "video" ? (
                              <video
                                src={m.url}
                                poster={m.previewUrl}
                                controls
                                preload="metadata"
                                playsInline
                                style={{ width: "100%", height: "100%", objectFit: "contain" }}
                              />
                            ) : (
                              /* eslint-disable-next-line @next/next/no-img-element */
                              <img
                                src={m.previewUrl || m.url}
                                alt={`取得メディア ${mIdx + 1}`}
                                referrerPolicy="no-referrer"
                                style={{ width: "100%", height: "100%", objectFit: "contain" }}
                              />
                            )}

                            {/* Reorder & Remove Controls */}
                            <div
                              style={{
                                position: "absolute",
                                top: "3px",
                                right: "3px",
                                display: "flex",
                                gap: "3px",
                                background: "rgba(0,0,0,0.82)",
                                padding: "2px 4px",
                                borderRadius: "5px",
                                border: "1px solid rgba(255,255,255,0.2)",
                              }}
                            >
                              {mIdx > 0 && (
                                <button
                                  type="button"
                                  onClick={() => reorderMediaInItem(item.id, mIdx, "left")}
                                  style={{
                                    background: "none",
                                    border: "none",
                                    color: "#e4e4e7",
                                    fontSize: "0.72rem",
                                    cursor: "pointer",
                                    padding: "0 2px",
                                  }}
                                  title="左へ移動"
                                >
                                  ←
                                </button>
                              )}
                              {mIdx < item.mediaItems.length - 1 && (
                                <button
                                  type="button"
                                  onClick={() => reorderMediaInItem(item.id, mIdx, "right")}
                                  style={{
                                    background: "none",
                                    border: "none",
                                    color: "#e4e4e7",
                                    fontSize: "0.72rem",
                                    cursor: "pointer",
                                    padding: "0 2px",
                                  }}
                                  title="右へ移動"
                                >
                                  →
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => removeMediaFromItem(item.id, m.url)}
                                style={{
                                  background: "none",
                                  border: "none",
                                  color: "#f87171",
                                  fontSize: "0.72rem",
                                  cursor: "pointer",
                                  padding: "0 2px",
                                }}
                                title="削除"
                              >
                                ✕
                              </button>
                            </div>

                            <span
                              style={{
                                position: "absolute",
                                bottom: "3px",
                                left: "3px",
                                fontSize: "0.62rem",
                                padding: "1px 5px",
                                borderRadius: "4px",
                                background: m.isR2Uploaded
                                  ? "rgba(16,185,129,0.85)"
                                  : "rgba(15,23,42,0.85)",
                                color: "#fff",
                              }}
                            >
                              {m.type === "video" ? "動画" : `画像${mIdx + 1}`}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Self-Reply Input */}
                  <div>
                    <label
                      style={{
                        display: "block",
                        fontSize: "0.72rem",
                        color: "#a1a1aa",
                        marginBottom: "3px",
                      }}
                    >
                      ツリー自動返信（任意）
                    </label>
                    <input
                      type="text"
                      value={item.replyContent}
                      onChange={(e) => updateTrayItem(item.id, { replyContent: e.target.value })}
                      placeholder="例: 【PR】関連リンクはこちら https://..."
                      style={{
                        width: "100%",
                        padding: "7px 10px",
                        borderRadius: "7px",
                        background: "rgba(0,0,0,0.45)",
                        border: "1px solid rgba(255,255,255,0.14)",
                        color: "#fff",
                        fontSize: "0.8rem",
                        boxSizing: "border-box",
                      }}
                    />
                  </div>

                  {/* Copy / Image Copy / Video Save & Share + Reflect Bar */}
                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      gap: "6px",
                      alignItems: "center",
                      paddingTop: "4px",
                      borderTop: "1px solid rgba(255,255,255,0.06)",
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => handleCopyText(item)}
                      disabled={!item.text.trim()}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "4px",
                        padding: "5px 9px",
                        borderRadius: "6px",
                        background: "rgba(255,255,255,0.08)",
                        border: "1px solid rgba(255,255,255,0.15)",
                        color: "#fff",
                        fontSize: "0.73rem",
                        cursor: item.text.trim() ? "pointer" : "not-allowed",
                      }}
                    >
                      <Copy style={{ width: "12px", height: "12px" }} />
                      本文コピー
                    </button>

                    {hasImage && (
                      <button
                        type="button"
                        onClick={() => handleCopyImage(item)}
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "4px",
                          padding: "5px 9px",
                          borderRadius: "6px",
                          background: "rgba(255,255,255,0.08)",
                          border: "1px solid rgba(255,255,255,0.15)",
                          color: "#fff",
                          fontSize: "0.73rem",
                          cursor: "pointer",
                        }}
                      >
                        <ImageIcon style={{ width: "12px", height: "12px" }} />
                        画像コピー
                      </button>
                    )}

                    {hasVideo && (
                      <button
                        type="button"
                        onClick={() => handleSaveOrShareVideo(item)}
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "4px",
                          padding: "5px 9px",
                          borderRadius: "6px",
                          background: "rgba(139, 92, 246, 0.16)",
                          border: "1px solid rgba(139, 92, 246, 0.35)",
                          color: "#ddd6fe",
                          fontSize: "0.73rem",
                          cursor: "pointer",
                        }}
                      >
                        <Share2 style={{ width: "12px", height: "12px" }} />
                        <Download style={{ width: "11px", height: "11px" }} />
                        動画保存・共有
                      </button>
                    )}

                    {onApplyToForm && (
                      <button
                        type="button"
                        onClick={() => handleReflectCardToForm(item)}
                        disabled={applyingCardId === item.id || !item.text.trim()}
                        style={{
                          marginLeft: "auto",
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "4px",
                          padding: "5px 10px",
                          borderRadius: "6px",
                          background: "rgba(59, 130, 246, 0.22)",
                          border: "1px solid rgba(59, 130, 246, 0.45)",
                          color: "#93c5fd",
                          fontSize: "0.74rem",
                          fontWeight: "bold",
                          cursor: applyingCardId === item.id ? "not-allowed" : "pointer",
                        }}
                      >
                        <Film style={{ width: "12px", height: "12px", display: "none" }} />
                        {applyingCardId === item.id ? "R2取込中..." : "📝 フォームへ反映"}
                      </button>
                    )}
                  </div>

                  {feedback && (
                    <div style={{ fontSize: "0.72rem", color: "#6ee7b7" }}>{feedback}</div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Batch Save Button (Exact Auto-Threads workflow) */}
          <button
            type="button"
            onClick={handleBatchSaveTray}
            disabled={batchSaving || importTray.length === 0 || !targetAccountId}
            style={{
              width: "100%",
              padding: "13px 16px",
              borderRadius: "10px",
              border: "none",
              background:
                batchSaving || importTray.length === 0
                  ? "rgba(16, 185, 129, 0.3)"
                  : "linear-gradient(135deg, #10b981, #06b6d4)",
              color: "#042f2e",
              fontWeight: "800",
              fontSize: "0.92rem",
              cursor: batchSaving || importTray.length === 0 ? "not-allowed" : "pointer",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: "8px",
            }}
          >
            {batchSaving ? (
              <>
                <Loader2 style={{ width: "17px", height: "17px", animation: "spin 1s linear infinite" }} />
                <span>{batchProgressText || "ストックへ一括保存中..."}</span>
              </>
            ) : (
              <>
                <Save style={{ width: "17px", height: "17px" }} />
                <span>
                  トレイ内の {importTray.length} 件をストックへ一括保存する（画像・動画はR2へ自動保存）
                </span>
              </>
            )}
          </button>
        </div>
      )}
    </div>
  );
}
