"use client";

import React, { useState } from "react";
import Link from "next/link";
import { ChevronDown, KeyRound } from "lucide-react";

type ApiStep = {
  id: string;
  title: string;
  body: React.ReactNode;
};

export default function ApiGuideAccordionClient() {
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({});

  const toggleStep = (id: string) => {
    setOpenIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const steps: ApiStep[] = [
    {
      id: "api-step-1",
      title: "1. Developer Portalにログインしてアプリを選択",
      body: (
        <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
          <p style={{ margin: 0, color: "#cbd5e1", fontSize: "0.86rem", lineHeight: 1.65 }}>
            まずは、自動投稿させたいXアカウントでログインした状態で、{" "}
            <a
              href="https://console.x.com/accounts"
              target="_blank"
              rel="noopener noreferrer"
              style={{ color: "#60a5fa", textDecoration: "underline", fontWeight: 700 }}
            >
              X Developer Console
            </a>{" "}
            にアクセスします。
          </p>
          <p style={{ margin: 0, color: "#cbd5e1", fontSize: "0.86rem", lineHeight: 1.65 }}>
            ダッシュボード画面の <strong>「Development」</strong> の欄に、初期状態で作成されているアプリ（黒い四角い枠）があります。これをクリックしてアプリの詳細設定画面に入ります。
          </p>
          <div
            style={{
              background: "rgba(0, 0, 0, 0.3)",
              borderRadius: "10px",
              padding: "8px",
              border: "1px solid rgba(255, 255, 255, 0.1)",
            }}
          >
            <img
              src="/guide/step1.png"
              alt="Step 1: アプリの選択"
              loading="lazy"
              style={{ width: "100%", height: "auto", display: "block", borderRadius: "6px" }}
            />
          </div>
        </div>
      ),
    },
    {
      id: "api-step-2",
      title: "2. アプリの権限（Read and Write）を変更",
      body: (
        <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
          <p style={{ margin: 0, color: "#cbd5e1", fontSize: "0.86rem", lineHeight: 1.65 }}>
            初期状態では「読み取り（見るだけ）」の権限しかないため、これを「書き込み（自動投稿）」ができる権限に変更します。
          </p>
          <ul
            style={{
              margin: 0,
              paddingLeft: "18px",
              color: "#cbd5e1",
              fontSize: "0.84rem",
              lineHeight: 1.65,
              display: "flex",
              flexDirection: "column",
              gap: "5px",
            }}
          >
            <li>
              画面下部にある <strong>「ユーザー認証設定（User authentication set up）」</strong> の{" "}
              <strong>「セットアップ」</strong> をクリックします。
            </li>
            <li>
              アプリの権限：<strong>「読み取りと書き込み」</strong> を選択します。
            </li>
            <li>
              アプリの種類：<strong>「ウェブアプリ、自動化アプリまたはボット」</strong> を選択します。
            </li>
            <li>
              コールバックURI：<code>https://google.com</code> と入力します。
            </li>
            <li>
              ウェブサイトURL：<code>https://google.com</code> と入力します。
            </li>
          </ul>
          <p
            style={{
              margin: 0,
              color: "#cbd5e1",
              fontSize: "0.82rem",
              lineHeight: 1.55,
              background: "rgba(59, 130, 246, 0.1)",
              padding: "9px 11px",
              borderRadius: "8px",
              borderLeft: "3px solid #3b82f6",
            }}
          >
            URLは形式さえ合っていれば問題ありません。入力後、一番下の「保存（Save）」ボタンを押してください。
          </p>
          <div
            style={{
              background: "rgba(0, 0, 0, 0.3)",
              borderRadius: "10px",
              padding: "8px",
              border: "1px solid rgba(255, 255, 255, 0.1)",
            }}
          >
            <img
              src="/guide/step2.png"
              alt="Step 2: 権限の変更"
              loading="lazy"
              style={{ width: "100%", height: "auto", display: "block", borderRadius: "6px" }}
            />
          </div>
        </div>
      ),
    },
    {
      id: "api-step-3",
      title: "3. 4つのAPIキーを発行して貼り付け",
      body: (
        <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
          <p style={{ margin: 0, color: "#cbd5e1", fontSize: "0.86rem", lineHeight: 1.65 }}>
            設定を保存したら、上部タブの <strong>「Keys &amp; Tokens（キーとトークン）」</strong> に戻り、キーを発行します。ポップアップが出たら都度コピーしてください。
          </p>
          <div
            style={{
              background: "rgba(255, 255, 255, 0.04)",
              padding: "10px 12px",
              borderRadius: "8px",
              border: "1px solid rgba(255, 255, 255, 0.07)",
            }}
          >
            <h3 style={{ color: "#f8fafc", fontWeight: 700, fontSize: "0.86rem", margin: "0 0 4px 0" }}>
              ① Consumer Keys（コンシューマーキー）
            </h3>
            <p style={{ color: "#cbd5e1", fontSize: "0.82rem", lineHeight: 1.55, margin: 0 }}>
              「再生成（Regenerate）」ボタンを押し、表示された <strong>API Key</strong> と{" "}
              <strong>API Secret</strong> の2つをX-Driverの上2つの入力欄に貼り付けます。
            </p>
          </div>
          <div
            style={{
              background: "rgba(255, 255, 255, 0.04)",
              padding: "10px 12px",
              borderRadius: "8px",
              border: "1px solid rgba(255, 255, 255, 0.07)",
            }}
          >
            <h3 style={{ color: "#f8fafc", fontWeight: 700, fontSize: "0.86rem", margin: "0 0 4px 0" }}>
              ② Access Tokens（アクセストークン）
            </h3>
            <p style={{ color: "#cbd5e1", fontSize: "0.82rem", lineHeight: 1.55, margin: 0 }}>
              「生成する（Generate）」ボタンを押し、表示された <strong>Access Token</strong> と{" "}
              <strong>Access Secret</strong> の2つをX-Driverの下2つの入力欄に貼り付けます。
            </p>
          </div>
          <div
            style={{
              background: "rgba(0, 0, 0, 0.3)",
              borderRadius: "10px",
              padding: "8px",
              border: "1px solid rgba(255, 255, 255, 0.1)",
            }}
          >
            <img
              src="/guide/step3.png"
              alt="Step 3: キーの発行"
              loading="lazy"
              style={{ width: "100%", height: "auto", display: "block", borderRadius: "6px" }}
            />
          </div>
        </div>
      ),
    },
  ];

  return (
    <main
      className="dashboard-main-container"
      style={{
        maxWidth: "820px",
        margin: "0 auto",
        padding: "16px 12px 28px",
        width: "100%",
        boxSizing: "border-box",
        overflowX: "hidden",
      }}
    >
      <div style={{ marginBottom: "12px" }}>
        <h1
          style={{
            fontSize: "1.25rem",
            fontWeight: 700,
            margin: "0 0 4px 0",
            display: "flex",
            alignItems: "center",
            gap: "8px",
            color: "#f8fafc",
          }}
        >
          <KeyRound size={20} color="#60a5fa" style={{ flexShrink: 0 }} />
          <span>X APIキーの取得手順</span>
        </h1>
        <p style={{ fontSize: "0.75rem", color: "var(--text-muted)", margin: 0, lineHeight: 1.45 }}>
          X Developer Portalで4つのキーを取得します（各工程をタップして展開）
        </p>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
        {steps.map((step) => {
          const isOpen = Boolean(openIds[step.id]);
          return (
            <section
              key={step.id}
              style={{
                border: isOpen
                  ? "1px solid rgba(59, 130, 246, 0.35)"
                  : "1px solid rgba(255, 255, 255, 0.09)",
                borderRadius: "12px",
                background: "rgba(15, 23, 42, 0.72)",
                overflow: "hidden",
                boxSizing: "border-box",
              }}
            >
              <button
                type="button"
                onClick={() => toggleStep(step.id)}
                aria-expanded={isOpen}
                style={{
                  width: "100%",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "12px",
                  padding: "13px 14px",
                  background: "transparent",
                  border: "none",
                  color: "#f8fafc",
                  fontSize: "0.94rem",
                  fontWeight: 700,
                  textAlign: "left",
                  cursor: "pointer",
                  lineHeight: 1.4,
                }}
              >
                <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{step.title}</span>
                <ChevronDown
                  size={18}
                  style={{
                    color: "#60a5fa",
                    flexShrink: 0,
                    transform: isOpen ? "rotate(180deg)" : "rotate(0deg)",
                    transition: "transform 0.2s ease",
                  }}
                />
              </button>
              {isOpen && (
                <div
                  style={{
                    padding: "12px 14px 14px",
                    borderTop: "1px solid rgba(255, 255, 255, 0.07)",
                    boxSizing: "border-box",
                    overflowWrap: "anywhere",
                  }}
                >
                  {step.body}
                </div>
              )}
            </section>
          );
        })}
      </div>

      <div style={{ marginTop: "14px", textAlign: "center" }}>
        <p style={{ color: "#cbd5e1", fontSize: "0.84rem", margin: "0 0 10px 0", fontWeight: 600 }}>
          4つのキーを貼り付けて連携すれば設定完了です
        </p>
        <Link
          href="/dashboard/add-account"
          style={{
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            height: "42px",
            padding: "0 20px",
            borderRadius: "10px",
            background: "#2563eb",
            border: "1px solid rgba(96, 165, 250, 0.45)",
            color: "#ffffff",
            fontSize: "0.86rem",
            fontWeight: 700,
            textDecoration: "none",
          }}
        >
          アカウント追加画面に戻る
        </Link>
      </div>
    </main>
  );
}
