"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import HeaderNav from "@/components/HeaderNav";

export default function GlobalHeaderWrapper() {
  const pathname = usePathname();

  // ダッシュボード画面ではグローバルトップヘッダーを非表示にする
  if (pathname?.startsWith("/dashboard")) {
    return null;
  }

  return (
    <header className="header" style={{ borderBottom: '1px solid rgba(255,255,255,0.05)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
      <Link href="/" style={{ textDecoration: 'none', display: 'flex', alignItems: 'center', gap: '10px' }}>
        <div style={{ 
          width: '32px', height: '32px', 
          background: 'linear-gradient(135deg, #60a5fa, #34d399)', 
          borderRadius: '8px', 
          display: 'flex', alignItems: 'center', justifyContent: 'center', 
          color: 'white', fontWeight: '900', fontSize: '1rem',
          boxShadow: '0 4px 15px rgba(52, 211, 153, 0.4)'
        }}>
          XD
        </div>
        <div style={{ fontSize: '1.4rem', fontWeight: '800', color: 'white', letterSpacing: '0.5px' }}>X-Driver</div>
      </Link>
      <HeaderNav />
    </header>
  );
}
