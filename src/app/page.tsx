import Link from "next/link";
import {
  Users,
  FileUp,
  Layers,
  Image as ImageIcon,
  Sparkles,
  MessageSquare,
  CheckCircle2,
  ShieldCheck,
} from "lucide-react";
import HeroButtons from "@/components/HeroButtons";

const PROOF_ITEMS = [
  { label: "最大30アカウント一括管理", note: "※マスタープラン時" },
  { label: "1000件CSVストック", note: "※マスタープラン時" },
  { label: "AIリライト対応", note: "Gemini連携" },
  { label: "24時間自動投稿", note: "A・B・メディア" },
];

const FEATURES = [
  {
    icon: Users,
    title: "最大30アカウント一括管理",
    note: "※マスタープラン時",
    desc: "ログイン切り替え不要で複数アカウントを1つの画面に集約。表示名と@ハンドルで識別しやすく、スマホ1台で日常運用できます。",
  },
  {
    icon: FileUp,
    title: "CSV一括ストック登録",
    note: "※上限はプラン別（最大1000件）",
    desc: "Excel等で作成したCSVから投稿ストックを一括取り込み。取り込み先カテゴリ（テキストA / B / メディア）の指定や全件入れ替えにも対応しています。",
  },
  {
    icon: Layers,
    title: "テキストA・Bの2ライン自動投稿",
    note: null,
    desc: "24時間ごとの時間別投稿設定・投稿順序（古い順／ランダム）・揺らぎ（±分）に加え、Bラインは曜日・時刻指定の毎週予約に対応しています。",
  },
  {
    icon: ImageIcon,
    title: "画像・動画付き自動投稿",
    note: null,
    desc: "画像やMP4動画を直接アップロードしてストック保存。メディア分類として管理し、スケジュールに従って自動投稿できます。",
  },
  {
    icon: Sparkles,
    title: "AIリライト",
    note: "gemini-3.1-flash-lite",
    desc: "ご自身のGemini APIキーを登録すると、投稿直前に自然な言い換えを自動生成。URL・ハッシュタグ・PR表記を保護し、失敗時は原文のまま投稿します。",
  },
  {
    icon: MessageSquare,
    title: "アフィリエイトリンク付き自動自己リプ",
    note: null,
    desc: "CSVで登録した子リプライ（アフィリエイトURL等）を、親投稿の公開後に指定した待機時間経過後へ自動送信できます。",
  },
];

const PLANS = [
  { name: "トライアル", price: "0円", period: "", limit: "最大1アカウントまで", color: "#cbd5e1", bg: "#334155" },
  { name: "ライト", price: "¥980", period: "/月", limit: "最大3アカウントまで", color: "#60a5fa", bg: "#2563eb" },
  { name: "スタンダード", price: "¥1,980", period: "/月", limit: "最大10アカウントまで", color: "#93c5fd", bg: "#2563eb" },
  { name: "プレミアム", price: "¥2,980", period: "/月", limit: "最大20アカウントまで", color: "#34d399", bg: "#059669" },
  { name: "マスター", price: "¥3,980", period: "/月", limit: "最大30アカウントまで", color: "#fbbf24", bg: "#d97706" },
];

export default function Home() {
  return (
    <main className="container" style={{ width: "100%", boxSizing: "border-box" }}>
      {/* JSON-LD Structured Data for SEO */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            "@context": "https://schema.org",
            "@type": "SoftwareApplication",
            name: "X-Driver",
            operatingSystem: "All",
            applicationCategory: "BusinessApplication",
            offers: {
              "@type": "AggregateOffer",
              priceCurrency: "JPY",
              lowPrice: "0",
              highPrice: "3980",
              offerCount: "5",
            },
            description:
              "X(旧Twitter)の複数アカウント自動投稿・運用効率化システム。CSVストック登録、テキストA/Bライン、画像・動画投稿、AIリライト、自動自己リプに対応。",
          }),
        }}
      />

      {/* 1. Hero Section */}
      <section className="hero-section" style={{ width: "100%", boxSizing: "border-box", paddingLeft: "12px", paddingRight: "12px" }}>
        <h1 className="hero-title">
          X運用を効率化する
          <br />
          <span className="hero-highlight">複数アカウント自動投稿システム</span>
        </h1>

        <ul className="proof-grid">
          {PROOF_ITEMS.map((item) => (
            <li
              key={item.label}
              className="glass-panel"
              style={{
                padding: "10px 8px",
                borderRadius: "14px",
                fontSize: "0.84rem",
                fontWeight: 700,
                color: "#f8fafc",
                border: "1px solid rgba(96, 165, 250, 0.25)",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                minHeight: "62px",
                minWidth: 0,
                width: "100%",
                boxSizing: "border-box",
                textAlign: "center",
                lineHeight: 1.35,
              }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: "4px", maxWidth: "100%", overflowWrap: "anywhere" }}>
                <CheckCircle2 size={14} color="#60a5fa" style={{ flexShrink: 0 }} />
                <span>{item.label}</span>
              </span>
              {item.note && (
                <span style={{ fontSize: "0.66rem", color: "#93c5fd", marginTop: "3px", fontWeight: 500 }}>
                  {item.note}
                </span>
              )}
            </li>
          ))}
        </ul>

        <HeroButtons />
      </section>

      {/* 2. Features (6 current items) */}
      <section id="features" className="landing-section" style={{ padding: "36px 12px", boxSizing: "border-box" }}>
        <h2 className="section-title" style={{ fontSize: "1.45rem", marginBottom: "20px", textAlign: "center" }}>
          主な機能
        </h2>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
            gap: "12px",
            maxWidth: "1000px",
            margin: "0 auto",
            width: "100%",
            boxSizing: "border-box",
          }}
        >
          {FEATURES.map((feat) => {
            const Icon = feat.icon;
            return (
              <div
                key={feat.title}
                className="glass-panel"
                style={{
                  padding: "16px",
                  borderRadius: "14px",
                  border: "1px solid rgba(255, 255, 255, 0.1)",
                  minWidth: 0,
                  width: "100%",
                  boxSizing: "border-box",
                  display: "flex",
                  flexDirection: "column",
                  gap: "8px",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0 }}>
                  <div
                    style={{
                      width: "32px",
                      height: "32px",
                      borderRadius: "9px",
                      background: "rgba(59, 130, 246, 0.16)",
                      border: "1px solid rgba(96, 165, 250, 0.3)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                    }}
                  >
                    <Icon size={17} color="#60a5fa" />
                  </div>
                  <h3 style={{ fontSize: "1rem", fontWeight: 700, margin: 0, color: "#f8fafc", lineHeight: 1.35, minWidth: 0, overflowWrap: "anywhere" }}>
                    {feat.title}
                  </h3>
                </div>
                {feat.note && (
                  <span style={{ fontSize: "0.7rem", color: "#93c5fd", fontWeight: 600 }}>
                    {feat.note}
                  </span>
                )}
                <p style={{ color: "var(--text-muted)", fontSize: "0.84rem", lineHeight: 1.6, margin: 0, overflowWrap: "anywhere" }}>
                  {feat.desc}
                </p>
              </div>
            );
          })}
        </div>
      </section>

      {/* 3. AI Rewrite Free Tier Section */}
      <section
        id="ai-rewrite-free"
        style={{
          maxWidth: "900px",
          margin: "12px auto 28px",
          padding: "20px 16px",
          borderRadius: "16px",
          background: "linear-gradient(135deg, rgba(30, 58, 138, 0.28), rgba(15, 23, 42, 0.85))",
          border: "1px solid rgba(96, 165, 250, 0.35)",
          boxSizing: "border-box",
          width: "100%",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "10px" }}>
          <Sparkles size={20} color="#60a5fa" style={{ flexShrink: 0 }} />
          <h2 style={{ fontSize: "1.2rem", fontWeight: 700, margin: 0, color: "#f8fafc", lineHeight: 1.35 }}>
            AIリライトは無料枠で運用可能
          </h2>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: "8px", color: "#cbd5e1", fontSize: "0.86rem", lineHeight: 1.65 }}>
          <p style={{ margin: 0 }}>
            ご自身のGoogle Gemini APIキーを登録することで、AIによる投稿文のリライトが利用できます。
          </p>
          <p style={{ margin: 0 }}>
            Google AI Studioの無料枠内で利用すれば、AIリライトのAPI利用料は0円です。
          </p>
          <p style={{ margin: 0 }}>
            AIリライトによってX APIの投稿回数が増えることはありません。
          </p>
          <p style={{ margin: 0 }}>
            無料枠の上限に達した場合やAI生成に失敗した場合は、元の投稿文を使用して自動投稿を継続します。
          </p>
          <p style={{ margin: "2px 0 0 0", fontSize: "0.78rem", color: "#93c5fd", fontWeight: 600 }}>
            採用モデル：gemini-3.1-flash-lite
          </p>
        </div>
        <ul
          style={{
            margin: "12px 0 0 0",
            padding: "10px 12px 10px 26px",
            borderRadius: "10px",
            background: "rgba(0, 0, 0, 0.25)",
            border: "1px solid rgba(255, 255, 255, 0.08)",
            color: "#94a3b8",
            fontSize: "0.76rem",
            lineHeight: 1.6,
            display: "flex",
            flexDirection: "column",
            gap: "3px",
          }}
        >
          <li>無料枠はGoogleの提供条件により変動します。</li>
          <li>課金を有効にしたGoogleプロジェクトでは利用料が発生する場合があります。</li>
          <li>X API自体の利用料金は別途必要となる場合があります。</li>
        </ul>
      </section>

      {/* 4. Safety / API Limit Control Note */}
      <section style={{ maxWidth: "900px", margin: "0 auto 28px", padding: "0 12px", boxSizing: "border-box" }}>
        <div
          className="glass-panel"
          style={{
            padding: "16px",
            borderRadius: "14px",
            border: "1px solid rgba(255, 255, 255, 0.1)",
            display: "flex",
            flexDirection: "column",
            gap: "8px",
            boxSizing: "border-box",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <ShieldCheck size={19} color="#60a5fa" style={{ flexShrink: 0 }} />
            <h3 style={{ fontSize: "1rem", fontWeight: 700, margin: 0, color: "#f8fafc" }}>
              1日あたりのAPI利用回数制御
            </h3>
          </div>
          <p style={{ color: "var(--text-muted)", fontSize: "0.84rem", lineHeight: 1.6, margin: 0 }}>
            アカウントごとに1日あたりの実行上限回数を設定できるセーフティ機能を搭載しています。過度な連続投稿を防ぎ、安全性を意識した運用をサポートします。
          </p>
          <p style={{ color: "#fb7185", fontSize: "0.76rem", margin: 0, lineHeight: 1.5 }}>
            ※アカウントの凍結を完全に防ぐものではありません。Xの利用規約を遵守して運用してください。
          </p>
        </div>
      </section>

      {/* 5. ToolKing Official LINE Lead Section (preserved) */}
      <section
        id="line-cta"
        className="landing-section"
        style={{
          background: "linear-gradient(135deg, rgba(6,199,85,0.02) 0%, rgba(6,199,85,0.08) 100%)",
          borderRadius: "18px",
          border: "1px solid rgba(6,199,85,0.18)",
          padding: "24px 16px",
          margin: "0 auto 28px",
          maxWidth: "900px",
          boxSizing: "border-box",
          width: "100%",
        }}
      >
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
            gap: "20px",
            alignItems: "center",
          }}
        >
          <div style={{ minWidth: 0 }}>
            <h2 style={{ fontSize: "1.35rem", fontWeight: 700, lineHeight: 1.4, color: "#fff", margin: "0 0 10px 0" }}>
              ツールキング<span style={{ color: "#06C755" }}>公式LINE</span>先行登録
            </h2>
            <p style={{ color: "var(--text-muted)", fontSize: "0.86rem", lineHeight: 1.6, margin: "0 0 12px 0" }}>
              アップデート情報や限定クーポンのご案内を公式LINEでお届けします。
            </p>
            <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "flex", flexDirection: "column", gap: "6px", fontSize: "0.86rem", color: "#e2e8f0", fontWeight: 600 }}>
              <li><span style={{ color: "#06C755", marginRight: "6px" }}>✓</span> β版優先案内</li>
              <li><span style={{ color: "#06C755", marginRight: "6px" }}>✓</span> リリース通知</li>
              <li><span style={{ color: "#06C755", marginRight: "6px" }}>✓</span> 限定クーポン</li>
            </ul>
          </div>

          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              background: "rgba(255,255,255,0.02)",
              border: "1px solid rgba(255,255,255,0.06)",
              padding: "16px",
              borderRadius: "14px",
              minWidth: 0,
              boxSizing: "border-box",
            }}
          >
            <div style={{ width: "140px", height: "140px", background: "#fff", padding: "6px", borderRadius: "12px", marginBottom: "14px" }}>
              <img
                src="/line-qr.png"
                alt="X-Driver Official LINE QR Code"
                style={{ width: "100%", height: "100%", objectFit: "contain", borderRadius: "6px" }}
              />
            </div>
            <a
              href="https://line.me/R/ti/p/@your-id"
              target="_blank"
              rel="noopener noreferrer"
              className="btn"
              style={{
                background: "#06C755",
                color: "#fff",
                fontWeight: 700,
                padding: "11px 20px",
                borderRadius: "9999px",
                textDecoration: "none",
                textAlign: "center",
                width: "100%",
                maxWidth: "240px",
                fontSize: "0.88rem",
                boxSizing: "border-box",
              }}
            >
              公式LINEを友だち追加
            </a>
          </div>
        </div>
      </section>

      {/* 6. Pricing Summary */}
      <section id="pricing" className="landing-section" style={{ padding: "28px 12px 40px", boxSizing: "border-box" }}>
        <div style={{ textAlign: "center", marginBottom: "20px" }}>
          <h2 className="section-title" style={{ fontSize: "1.4rem", marginBottom: "6px" }}>
            料金プラン
          </h2>
          <p style={{ color: "var(--text-muted)", fontSize: "0.86rem", margin: 0 }}>
            アカウント規模に合わせたプランをお選びいただけます
          </p>
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
            gap: "10px",
            alignItems: "stretch",
            maxWidth: "1000px",
            margin: "0 auto",
          }}
        >
          {PLANS.map((p) => (
            <div
              key={p.name}
              className="glass-panel"
              style={{
                display: "flex",
                flexDirection: "column",
                padding: "14px",
                borderRadius: "12px",
                border: "1px solid rgba(255,255,255,0.1)",
                minWidth: 0,
                boxSizing: "border-box",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "6px", marginBottom: "8px" }}>
                <h3 style={{ fontSize: "0.95rem", fontWeight: 700, margin: 0, color: p.color }}>{p.name}</h3>
                <div style={{ fontSize: "1.15rem", fontWeight: 800, color: "#f8fafc", whiteSpace: "nowrap" }}>
                  {p.price}
                  {p.period && <span style={{ fontSize: "0.72rem", color: "#94a3b8", fontWeight: 400 }}>{p.period}</span>}
                </div>
              </div>
              <p style={{ color: "var(--text-muted)", fontSize: "0.8rem", margin: "0 0 12px 0" }}>{p.limit}</p>
              <Link
                href="/pricing"
                className="btn"
                style={{
                  background: p.bg,
                  color: "white",
                  marginTop: "auto",
                  textAlign: "center",
                  width: "100%",
                  height: "38px",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: "8px",
                  fontSize: "0.82rem",
                  fontWeight: 700,
                  textDecoration: "none",
                  boxSizing: "border-box",
                }}
              >
                詳細・登録
              </Link>
            </div>
          ))}
        </div>
      </section>
    </main>
  );
}
