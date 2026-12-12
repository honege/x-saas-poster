"use client";

import React from "react";
import { UploadedStockMediaItem } from "@/lib/clientMediaUpload";
import { X } from "lucide-react";
import {
  ImporterAccountOption,
  PostCopyImporterPanel,
} from "./PostCopyImporterPanel";

interface PostImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentAccountId: string;
  accounts: ImporterAccountOption[];
  onApplyToForm: (result: {
    targetAccountId: string;
    content: string;
    replyContent?: string;
    mediaItems: UploadedStockMediaItem[];
    sourceUrl?: string;
  }) => void;
  onBatchSaved?: (savedCount: number, targetAccountId: string) => void;
}

export function PostImportModal({
  isOpen,
  onClose,
  currentAccountId,
  accounts,
  onApplyToForm,
  onBatchSaved,
}: PostImportModalProps) {
  if (!isOpen) return null;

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
        padding: "10px",
      }}
      onClick={onClose}
    >
      <div
        style={{
          backgroundColor: "#18181b",
          border: "1px solid rgba(255, 255, 255, 0.14)",
          borderRadius: "14px",
          width: "100%",
          maxWidth: "820px",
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
            padding: "12px 16px",
            borderBottom: "1px solid rgba(255, 255, 255, 0.08)",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <span style={{ fontSize: "0.96rem", fontWeight: "bold", color: "#fff" }}>
            📥 投稿コピー・取り込み（X / Threads）
          </span>
          <button
            type="button"
            onClick={onClose}
            style={{
              background: "none",
              border: "none",
              color: "#a1a1aa",
              cursor: "pointer",
              padding: "4px",
            }}
            aria-label="閉じる"
          >
            <X style={{ width: "20px", height: "20px" }} />
          </button>
        </div>

        {/* Scrollable Body */}
        <div style={{ padding: "14px 16px", overflowY: "auto", overflowX: "hidden" }}>
          <PostCopyImporterPanel
            currentAccountId={currentAccountId}
            accounts={accounts}
            compact
            onApplyToForm={(result) => {
              onApplyToForm(result);
              onClose();
            }}
            onBatchSaved={(count, targetId) => {
              if (onBatchSaved) onBatchSaved(count, targetId);
            }}
          />
        </div>
      </div>
    </div>
  );
}
