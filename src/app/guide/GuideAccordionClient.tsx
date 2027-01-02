"use client";

import React, { useState } from "react";
import Link from "next/link";
import { ChevronDown, BookOpen } from "lucide-react";

type FaqItem = {
  id: string;
  question: string;
  answer: React.ReactNode;
};

type GuideSection = {
  id: string;
  title: string;
  body: React.ReactNode;
};

const FAQ_ITEMS: FaqItem[] = [
  {
    id: "faq-suspend",
    question: "Q. アカウントが凍結されるリスクはありますか？",
    answer: (
      <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
        <p style={{ margin: 0, color: "#cbd5e1", fontSize: "0.86rem", lineHeight: 1.65 }}>
          短時間に大量投稿したり、スパム的な内容や規約違反リンクを投稿したりすると凍結リスクが高まります。時間別投稿設定と揺らぎ（±分）を活用し、無理のない間隔で運用してください。
        </p>
        <div
          style={{
            padding: "10px 12px",
            background: "rgba(244, 63, 94, 0.1)",
            borderLeft: "3px solid #f43f5e",
            borderRadius: "6px",
          }}
        >
          <p style={{ color: "#fb7185", fontWeight: 700, fontSize: "0.82rem", margin: "0 0 4px 0" }}>
            【重要】連鎖凍結（巻き添え凍結）に関する注意
          </p>
          <p style={{ color: "#cbd5e1", fontSize: "0.8rem", lineHeight: 1.55, margin: 0 }}>
            X側で関連アカウントと判断された場合、1アカウントの規約違反が他アカウントの制限・凍結に影響する可能性があります。過激な表現や規約違反リンクは避けて運用してください。
          </p>
        </div>
      </div>
    ),
  },
  {
    id: "faq-multi-account",
    question: "Q. 複数のXアカウントを連携できますか？",
    answer: (
      <p style={{ margin: 0, color: "#cbd5e1", fontSize: "0.86rem", lineHeight: 1.65 }}>
        はい。契約プランに応じて複数アカウントを連携し、画面上部のアカウント切り替えや「アカウント一覧」画面から管理できます（連携上限はプランにより異なります）。
      </p>
    ),
  },
  {
    id: "faq-display-name",
    question: "Q. 管理画面に表示されるアカウント名は変更できますか？",
    answer: (
      <p style={{ margin: 0, color: "#cbd5e1", fontSize: "0.86rem", lineHeight: 1.65 }}>
        はい。新規連携時にXプロフィールの表示名を自動取得して反映します。「アカウント＆ストック管理」の「アカウント基本設定」にある表示名入力欄から管理用の名前を変更でき、入力後に自動保存されます（X本体のプロフィール名は変更されません）。
      </p>
    ),
  },
  {
    id: "faq-api-cost",
    question: "Q. API利用料金はかかりますか？",
    answer: (
      <p style={{ margin: 0, color: "#cbd5e1", fontSize: "0.86rem", lineHeight: 1.65 }}>
        X公式API（BYOK）を使用する場合、X社側の利用プラン・従量課金条件に従って請求が発生します。なお、「マイタイムライン」の閲覧や投稿ストック管理はDB同期のため、画面表示でX APIを消費しません。
      </p>
    ),
  },
  {
    id: "faq-external-api",
    question: "Q. 外部API（TwitterAPIs / TwitterAPI.io）はすぐ自動投稿に使えますか？",
    answer: (
      <p style={{ margin: 0, color: "#cbd5e1", fontSize: "0.86rem", lineHeight: 1.65 }}>
        現在の実運用は「X公式API」を標準としています。外部APIについては接続確認・設定管理まで対応しており、実投稿は安全・規約確認のため標準では有効化していません。
      </p>
    ),
  },
];

function FaqAccordion() {
  const [openFaqIds, setOpenFaqIds] = useState<Record<string, boolean>>({});

  const toggleFaq = (id: string) => {
    setOpenFaqIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
      {FAQ_ITEMS.map((faq) => {
        const isOpen = Boolean(openFaqIds[faq.id]);
        return (
          <div
            key={faq.id}
            style={{
              border: "1px solid rgba(255, 255, 255, 0.08)",
              borderRadius: "10px",
              background: "rgba(15, 23, 42, 0.55)",
              overflow: "hidden",
            }}
          >
            <button
              type="button"
              onClick={() => toggleFaq(faq.id)}
              aria-expanded={isOpen}
              style={{
                width: "100%",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "10px",
                padding: "11px 12px",
                background: "transparent",
                border: "none",
                color: "#f8fafc",
                fontSize: "0.84rem",
                fontWeight: 600,
                textAlign: "left",
                cursor: "pointer",
                lineHeight: 1.45,
              }}
            >
              <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{faq.question}</span>
              <ChevronDown
                size={16}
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
                  padding: "0 12px 12px",
                  borderTop: "1px solid rgba(255, 255, 255, 0.06)",
                  paddingTop: "10px",
                }}
              >
                {faq.answer}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export default function GuideAccordionClient() {
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({});

  const toggleSection = (id: string) => {
    setOpenIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const sections: GuideSection[] = [
    {
      id: "step-register",
      title: "1. アカウント登録",
      body: (
        <p style={{ margin: 0, color: "#cbd5e1", fontSize: "0.86rem", lineHeight: 1.65 }}>
          ログイン画面（<code>/login</code>）または新規登録画面（<code>/register</code>）からメールアドレス・パスワード（またはGoogleログイン）でX-Driverのアカウントを作成します。
        </p>
      ),
    },
    {
      id: "step-connect",
      title: "2. Xアカウントの連携",
      body: (
        <div style={{ display: "flex", flexDirection: "column", gap: "8px", color: "#cbd5e1", fontSize: "0.86rem", lineHeight: 1.65 }}>
          <p style={{ margin: 0 }}>
            「アカウント＆ストック管理」の <strong>「アカ追加」</strong> ボタンからXアカウントを連携します。X Developer Portalで取得した4つのAPIキー（API Key / API Secret / Access Token / Access Secret）を入力し、接続確認後に登録してください。
          </p>
          <p style={{ margin: 0 }}>
            詳細な取得手順は{" "}
            <Link href="/guide/api" style={{ color: "#60a5fa", textDecoration: "underline", fontWeight: 600 }}>
              API取得手順ページ
            </Link>{" "}
            を確認してください。
          </p>
        </div>
      ),
    },
    {
      id: "step-dashboard",
      title: "3. アカウント＆ストック管理",
      body: (
        <ul style={{ margin: 0, paddingLeft: "18px", color: "#cbd5e1", fontSize: "0.86rem", lineHeight: 1.7, display: "flex", flexDirection: "column", gap: "4px" }}>
          <li>上部のアカウント切り替えで、操作対象のアカウントを即時に切り替えられます。</li>
          <li>集計欄で「登録数」「全ストック」「テキストA」「テキストB」「メディア」の件数を確認できます。</li>
          <li>「アカウント基本設定」では、管理用表示名の自動保存編集や、<strong>「API設定・変更」</strong> ボタンからの個別API設定画面への移動が可能です。</li>
          <li>「ストック中のネタ一覧」をタップして展開すると、その場で投稿の検索・編集・削除・分類変更が行えます。</li>
        </ul>
      ),
    },
    {
      id: "step-stock-csv",
      title: "4. ストック登録・CSV登録",
      body: (
        <ul style={{ margin: 0, paddingLeft: "18px", color: "#cbd5e1", fontSize: "0.86rem", lineHeight: 1.7, display: "flex", flexDirection: "column", gap: "4px" }}>
          <li>「アカウント＆ストック管理」の <strong>「ストック追加」</strong> または <strong>「CSV登録」</strong> から登録画面を開きます。</li>
          <li>CSV一括登録時は、取り込み先カテゴリ（自動判定 / テキストA / テキストB / メディア）を選択できます。</li>
          <li>ストック一覧では、チェックボックスによる一括削除・一括コピー・一括分類変更・絞り込み表示に対応しています。</li>
          <li>「全件お掃除」を実行すると、投稿済みの履歴を保持したまま未投稿ストック（予約済みPENDING分を含む）を安全に入れ替えられます。</li>
        </ul>
      ),
    },
    {
      id: "step-auto-post",
      title: "5. 自動投稿設定（テキストA・Bライン）",
      body: (
        <ul style={{ margin: 0, paddingLeft: "18px", color: "#cbd5e1", fontSize: "0.86rem", lineHeight: 1.7, display: "flex", flexDirection: "column", gap: "4px" }}>
          <li>「アカウント＆ストック管理」の <strong>「自動投稿設定」</strong> スイッチでON / OFFを切り替えます（OFF時は設定値を保持したまま1行表示に折りたたまれます）。</li>
          <li>ONにすると、同じカード内に「投稿順序（古い順 / ランダム）」「24時間ごとの時間別投稿設定」「揺らぎ設定（±分）」「B投稿の毎週予約」「変更を保存する」ボタンが表示されます。</li>
          <li>テキストA・テキストB・メディアの各ラインを独立して運用でき、指定分類のストックが不足しても別分類から自動補充は行いません。</li>
          <li>マスターの自動投稿スイッチがOFFのときは全ラインの予約送信が停止します。</li>
        </ul>
      ),
    },
    {
      id: "step-media",
      title: "6. 画像・動画付きメディア投稿",
      body: (
        <ul style={{ margin: 0, paddingLeft: "18px", color: "#cbd5e1", fontSize: "0.86rem", lineHeight: 1.7, display: "flex", flexDirection: "column", gap: "4px" }}>
          <li>ストック追加・編集時に画像またはMP4動画を直接アップロードして保存できます（Cloudflare R2保存）。</li>
          <li>画像・動画が添付されたストックは「メディア」分類として集計され、ストック一覧上でプレビュー確認できます。</li>
          <li>投稿スケジュールでメディア投稿枠を設定すると、メディア分類のストックから自動投稿されます。</li>
        </ul>
      ),
    },
    {
      id: "step-ai-rewrite",
      title: "AIリライト機能（Gemini連携）",
      body: (
        <ul style={{ margin: 0, paddingLeft: "18px", color: "#cbd5e1", fontSize: "0.86rem", lineHeight: 1.7, display: "flex", flexDirection: "column", gap: "4px" }}>
          <li>「システム設定」→「Gemini API設定」に、ご自身のGoogle AI Studioで取得したGemini APIキーを登録します（利用料金はGoogleアカウント側で管理されます）。</li>
          <li>「システム設定」→「AIリライト度合い調整」で弱め・標準・強めを選択できます。</li>
          <li>「アカウント＆ストック管理」→「AIリライト設定」でアカウントごとにON / OFFを切り替えます（初期状態OFF）。</li>
          <li>APIキー未登録・制限超過・通信エラー・文字数超過などの場合は、投稿を止めず<strong>原文のまま投稿</strong>します。元ストック本文やURL・ハッシュタグ・PR表記・子リプライは変更されません。</li>
        </ul>
      ),
    },
    {
      id: "step-targets",
      title: "7. ライバル観察",
      body: (
        <p style={{ margin: 0, color: "#cbd5e1", fontSize: "0.86rem", lineHeight: 1.65 }}>
          左メニュー（スマホは右上「メニュー」）の <strong>「ライバル観察」</strong> から、選択中アカウントの監視対象アカウントを管理できます（※バズ監視・LINE通知・自動追撃リプライは費用抑制のため現在停止中です）。
        </p>
      ),
    },
    {
      id: "step-timeline",
      title: "8. マイタイムライン",
      body: (
        <p style={{ margin: 0, color: "#cbd5e1", fontSize: "0.86rem", lineHeight: 1.65 }}>
          <strong>「マイタイムライン」</strong> では、選択中アカウントの実投稿履歴と次回予約予定を確認できます。DBに同期済みの履歴を表示するため、閲覧時にX APIは消費しません。技術的な障害調査が必要な場合は画面右上の <strong>「詳細ログ」</strong> を参照してください。
        </p>
      ),
    },
    {
      id: "step-global",
      title: "9. 全アカウント一括設定",
      body: (
        <p style={{ margin: 0, color: "#cbd5e1", fontSize: "0.86rem", lineHeight: 1.65 }}>
          <strong>「アカウント一覧」</strong> 画面上部の <strong>「全アカウント一括設定」</strong> ボタンから一括設定画面を開けます。対象アカウントをチェックで選び、自動投稿の一括ON / OFFや投稿設定、共通外部APIキーの管理・接続確認を行えます。適用前には対象アカウントと変更内容の確認モーダルが表示されます。
        </p>
      ),
    },
    {
      id: "step-faq",
      title: "10. よくある質問（Q&A）",
      body: <FaqAccordion />,
    },
  ];

  return (
    <main
      className="dashboard-main-container"
      style={{
        maxWidth: "820px",
        margin: "0 auto",
        padding: "16px 12px 32px",
        width: "100%",
        boxSizing: "border-box",
        overflowX: "hidden",
      }}
    >
      <div style={{ marginBottom: "14px" }}>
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
          <BookOpen size={20} color="#60a5fa" style={{ flexShrink: 0 }} />
          <span>ご利用ガイド・Q&amp;A</span>
        </h1>
        <p style={{ fontSize: "0.75rem", color: "var(--text-muted)", margin: 0, lineHeight: 1.4 }}>
          各項目をタップすると手順が開きます
        </p>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
        {sections.map((section) => {
          const isOpen = Boolean(openIds[section.id]);
          return (
            <section
              key={section.id}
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
                onClick={() => toggleSection(section.id)}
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
                  fontSize: "0.9rem",
                  fontWeight: 700,
                  textAlign: "left",
                  cursor: "pointer",
                  lineHeight: 1.4,
                }}
              >
                <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{section.title}</span>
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
                  {section.body}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </main>
  );
}
