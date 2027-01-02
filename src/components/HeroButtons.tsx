"use client";

import Link from "next/link";
import { useSession } from "next-auth/react";

export default function HeroButtons() {
  const { data: session, status } = useSession();
  const isLoggedIn = status === "authenticated" && Boolean(session?.user);

  return (
    <div className="hero-buttons" style={{ width: "100%", maxWidth: "460px", boxSizing: "border-box" }}>
      <Link
        href={isLoggedIn ? "/dashboard" : "/register"}
        className="btn btn-primary"
        style={{
          padding: "13px 24px",
          fontSize: "0.98rem",
          fontWeight: 700,
          borderRadius: "12px",
          background: "linear-gradient(135deg, #2563eb, #3b82f6)",
          border: "1px solid rgba(96, 165, 250, 0.5)",
          color: "#fff",
          textDecoration: "none",
          textAlign: "center",
          boxSizing: "border-box",
          whiteSpace: "nowrap",
        }}
      >
        {isLoggedIn ? "ダッシュボードを開く" : "今すぐ無料で始める"}
      </Link>
      <a
        href="#features"
        className="btn"
        style={{
          padding: "13px 22px",
          fontSize: "0.95rem",
          fontWeight: 600,
          borderRadius: "12px",
          background: "rgba(255, 255, 255, 0.08)",
          border: "1px solid rgba(255, 255, 255, 0.16)",
          color: "#f8fafc",
          textDecoration: "none",
          textAlign: "center",
          boxSizing: "border-box",
          whiteSpace: "nowrap",
        }}
      >
        機能を見る
      </a>
    </div>
  );
}
