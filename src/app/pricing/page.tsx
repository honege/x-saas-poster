"use client";

import Link from "next/link";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  CreditCard,
  Shield,
  Zap,
  CheckCircle2,
  Star,
  Crown,
  Check,
  Minus,
} from "lucide-react";

type PlanFeature = {
  label: string;
  value: string;
  available: boolean;
  note?: string;
};

type PlanDef = {
  tier: "FREE" | "LITE" | "STANDARD" | "PREMIUM" | "MASTER";
  name: string;
  price: string;
  period?: string;
  priceId?: string;
  icon: typeof Shield;
  accentColor: string;
  buttonBg: string;
  features: PlanFeature[];
};

const PLANS: PlanDef[] = [
  {
    tier: "FREE",
    name: "トライアル (FREE)",
    price: "0円",
    icon: Shield,
    accentColor: "#cbd5e1",
    buttonBg: "#334155",
    features: [
      { label: "連携アカウント", value: "1個", available: true },
      { label: "ストック上限", value: "10個", available: true },
      { label: "AIリライト生成", value: "利用不可", available: false, note: "準備中" },
      { label: "単発予約投稿", value: "利用不可", available: false, note: "準備中" },
    ],
  },
  {
    tier: "LITE",
    name: "ライト (LITE)",
    price: "¥980",
    period: "/月",
    priceId: "price_mock_lite",
    icon: Zap,
    accentColor: "#60a5fa",
    buttonBg: "#2563eb",
    features: [
      { label: "連携アカウント", value: "3個", available: true },
      { label: "ストック上限", value: "100個", available: true },
      { label: "AIリライト生成", value: "100回 / 月", available: true, note: "準備中" },
      { label: "単発予約投稿", value: "5個待ちまで", available: true, note: "準備中" },
    ],
  },
  {
    tier: "STANDARD",
    name: "スタンダード (STANDARD)",
    price: "¥1,980",
    period: "/月",
    priceId: "price_mock_standard",
    icon: CheckCircle2,
    accentColor: "#93c5fd",
    buttonBg: "#2563eb",
    features: [
      { label: "連携アカウント", value: "10個", available: true },
      { label: "ストック上限", value: "500個", available: true },
      { label: "AIリライト生成", value: "500回 / 月", available: true, note: "準備中" },
      { label: "単発予約投稿", value: "10個待ちまで", available: true, note: "準備中" },
    ],
  },
  {
    tier: "PREMIUM",
    name: "プレミアム (PREMIUM)",
    price: "¥2,980",
    period: "/月",
    priceId: "price_mock_premium",
    icon: Star,
    accentColor: "#34d399",
    buttonBg: "#059669",
    features: [
      { label: "連携アカウント", value: "20個", available: true },
      { label: "ストック上限", value: "700個", available: true },
      { label: "AIリライト生成", value: "700回 / 月", available: true, note: "準備中" },
      { label: "単発予約投稿", value: "20個待ちまで", available: true, note: "準備中" },
    ],
  },
  {
    tier: "MASTER",
    name: "マスター (MASTER)",
    price: "¥3,980",
    period: "/月",
    priceId: "price_mock_master",
    icon: Crown,
    accentColor: "#fbbf24",
    buttonBg: "#d97706",
    features: [
      { label: "連携アカウント", value: "30個", available: true },
      { label: "ストック上限", value: "1000個", available: true },
      { label: "AIリライト生成", value: "1000回 / 月", available: true, note: "準備中" },
      { label: "単発予約投稿", value: "30個待ちまで", available: true, note: "準備中" },
    ],
  },
];

export default function PricingPage() {
  const { data: session } = useSession();
  const router = useRouter();
  const [loadingTier, setLoadingTier] = useState<string | null>(null);

  const currentTier = (session?.user as any)?.subscriptionTier || "FREE";

  const handleCheckout = async (tier: string, priceId: string) => {
    if (!session) {
      router.push("/login");
      return;
    }

    setLoadingTier(tier);
    try {
      const res = await fetch("/api/stripe/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          priceId,
          userId: (session.user as any).id,
          tier,
        }),
      });
      const data = await res.json();
      if (data.url) {
        window.location.href = data.url;
      } else {
        alert("エラーが発生しました。");
      }
    } catch (err) {
      console.error(err);
      alert("通信エラーが発生しました。");
    } finally {
      setLoadingTier(null);
    }
  };

  return (
    <main
      className="dashboard-main-container"
      style={{
        maxWidth: "960px",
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
            margin: "0 0 3px 0",
            display: "flex",
            alignItems: "center",
            gap: "8px",
            color: "#f8fafc",
          }}
        >
          <CreditCard size={20} color="#60a5fa" style={{ flexShrink: 0 }} />
          <span>料金プラン</span>
        </h1>
        <p style={{ color: "var(--text-muted)", fontSize: "0.75rem", margin: 0, lineHeight: 1.4 }}>
          アカウント規模に合わせたプランをお選びいただけます
        </p>
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
          gap: "10px",
          alignItems: "stretch",
        }}
      >
        {PLANS.map((plan) => {
          const isCurrent = currentTier === plan.tier;
          const Icon = plan.icon;

          return (
            <section
              key={plan.tier}
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "10px",
                padding: "12px",
                borderRadius: "12px",
                background: isCurrent ? "rgba(30, 58, 138, 0.25)" : "rgba(15, 23, 42, 0.72)",
                border: isCurrent
                  ? "1px solid rgba(96, 165, 250, 0.55)"
                  : "1px solid rgba(255, 255, 255, 0.09)",
                boxSizing: "border-box",
                minWidth: 0,
              }}
            >
              {/* Plan Name & Monthly Price on Same Row */}
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "8px",
                  paddingBottom: "8px",
                  borderBottom: "1px solid rgba(255, 255, 255, 0.07)",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "6px", minWidth: 0 }}>
                  <Icon size={16} color={plan.accentColor} style={{ flexShrink: 0 }} />
                  <h2
                    style={{
                      fontSize: "0.92rem",
                      fontWeight: 700,
                      margin: 0,
                      color: plan.accentColor,
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                    }}
                  >
                    {plan.name}
                  </h2>
                </div>
                <div style={{ display: "flex", alignItems: "baseline", gap: "2px", flexShrink: 0, whiteSpace: "nowrap" }}>
                  <span style={{ fontSize: "1.15rem", fontWeight: 800, color: "#f8fafc" }}>{plan.price}</span>
                  {plan.period && (
                    <span style={{ fontSize: "0.72rem", color: "#94a3b8" }}>{plan.period}</span>
                  )}
                </div>
              </div>

              {/* Compact 1-Line Feature Rows */}
              <ul
                style={{
                  listStyle: "none",
                  padding: 0,
                  margin: 0,
                  display: "flex",
                  flexDirection: "column",
                  gap: "6px",
                }}
              >
                {plan.features.map((feat) => (
                  <li
                    key={feat.label}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "8px",
                      fontSize: "0.8rem",
                      lineHeight: 1.35,
                    }}
                  >
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "6px",
                        color: feat.available ? "#cbd5e1" : "#64748b",
                        minWidth: 0,
                        whiteSpace: "nowrap",
                      }}
                    >
                      {feat.available && !feat.note ? (
                        <Check size={14} color="#34d399" style={{ flexShrink: 0 }} />
                      ) : (
                        <Minus size={14} color="#64748b" style={{ flexShrink: 0 }} />
                      )}
                      <span>{feat.label}</span>
                      {feat.note && (
                        <span
                          style={{
                            fontSize: "0.66rem",
                            color: "#94a3b8",
                            border: "1px solid rgba(148, 163, 184, 0.3)",
                            borderRadius: "4px",
                            padding: "0 4px",
                            lineHeight: 1.3,
                          }}
                        >
                          {feat.note}
                        </span>
                      )}
                    </span>
                    <span
                      style={{
                        fontWeight: 700,
                        color: feat.available && !feat.note ? "#f8fafc" : "#94a3b8",
                        whiteSpace: "nowrap",
                        flexShrink: 0,
                      }}
                    >
                      {feat.value}
                    </span>
                  </li>
                ))}
              </ul>

              {/* Compact Unified Button (40px) */}
              {isCurrent ? (
                <button
                  type="button"
                  disabled
                  style={{
                    height: "40px",
                    marginTop: "auto",
                    width: "100%",
                    borderRadius: "9px",
                    border: "1px solid rgba(255, 255, 255, 0.14)",
                    background: "rgba(255, 255, 255, 0.08)",
                    color: "#cbd5e1",
                    fontSize: "0.84rem",
                    fontWeight: 700,
                    cursor: "default",
                  }}
                >
                  現在のプラン
                </button>
              ) : plan.priceId ? (
                <button
                  type="button"
                  onClick={() => handleCheckout(plan.tier, plan.priceId!)}
                  disabled={loadingTier !== null}
                  style={{
                    height: "40px",
                    marginTop: "auto",
                    width: "100%",
                    borderRadius: "9px",
                    border: "1px solid rgba(255, 255, 255, 0.14)",
                    background: plan.buttonBg,
                    color: "#ffffff",
                    fontSize: "0.84rem",
                    fontWeight: 700,
                    cursor: loadingTier !== null ? "wait" : "pointer",
                    opacity: loadingTier !== null && loadingTier !== plan.tier ? 0.65 : 1,
                  }}
                >
                  {loadingTier === plan.tier ? "処理中..." : "このプランを選択"}
                </button>
              ) : (
                <Link
                  href="/login"
                  style={{
                    height: "40px",
                    marginTop: "auto",
                    width: "100%",
                    borderRadius: "9px",
                    border: "1px solid rgba(255, 255, 255, 0.14)",
                    background: plan.buttonBg,
                    color: "#ffffff",
                    fontSize: "0.84rem",
                    fontWeight: 700,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    textDecoration: "none",
                    boxSizing: "border-box",
                  }}
                >
                  このプランを選択
                </Link>
              )}
            </section>
          );
        })}
      </div>

      <p style={{ margin: "10px 2px 0", fontSize: "0.72rem", color: "#94a3b8", lineHeight: 1.5 }}>
        ※ 「準備中」と記載のある機能は現在開発・調整中のため利用できません（契約条件・上限値自体は変更ありません）。
      </p>
    </main>
  );
}
