"use client";

import Link from "next/link";
import { useSession, signOut } from "next-auth/react";

export default function HeaderNav() {
  const { data: session, status } = useSession();

  if (status === "loading") {
    return (
      <nav style={{ display: "flex", gap: "6px", alignItems: "center", flexShrink: 0 }}>
        <span className="btn" style={{ opacity: 0.5, padding: "7px 12px", fontSize: "0.8rem" }}>
          読込中...
        </span>
      </nav>
    );
  }

  if (session) {
    return (
      <nav style={{ display: "flex", gap: "6px", alignItems: "center", flexShrink: 0 }}>
        <Link
          href="/dashboard"
          className="btn"
          style={{
            background: "linear-gradient(135deg, #2563eb, #3b82f6)",
            color: "#fff",
            fontWeight: 700,
            borderRadius: "9999px",
            padding: "7px 13px",
            border: "1px solid rgba(96, 165, 250, 0.45)",
            whiteSpace: "nowrap",
            fontSize: "0.8rem",
            textDecoration: "none",
          }}
        >
          ダッシュボード
        </Link>
        <button
          type="button"
          onClick={() => signOut({ callbackUrl: "/login" })}
          className="btn"
          style={{
            background: "rgba(255, 255, 255, 0.06)",
            color: "#cbd5e1",
            padding: "7px 10px",
            border: "1px solid rgba(255, 255, 255, 0.12)",
            borderRadius: "9999px",
            whiteSpace: "nowrap",
            fontSize: "0.78rem",
            cursor: "pointer",
          }}
        >
          ログアウト
        </button>
      </nav>
    );
  }

  return (
    <nav style={{ display: "flex", gap: "6px", alignItems: "center", flexShrink: 0 }}>
      <Link
        href="/login"
        className="btn"
        style={{
          background: "rgba(255, 255, 255, 0.08)",
          color: "#f8fafc",
          fontWeight: 600,
          borderRadius: "9999px",
          padding: "7px 12px",
          border: "1px solid rgba(255, 255, 255, 0.18)",
          fontSize: "0.8rem",
          whiteSpace: "nowrap",
          textDecoration: "none",
        }}
      >
        ログイン
      </Link>
      <Link
        href="/register"
        className="btn"
        style={{
          background: "#2563eb",
          color: "#ffffff",
          fontWeight: 700,
          borderRadius: "9999px",
          padding: "7px 13px",
          border: "1px solid rgba(96, 165, 250, 0.5)",
          fontSize: "0.8rem",
          whiteSpace: "nowrap",
          textDecoration: "none",
        }}
      >
        無料登録
      </Link>
    </nav>
  );
}
