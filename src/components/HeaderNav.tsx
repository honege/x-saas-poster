"use client";

import Link from "next/link";
import { useSession, signOut } from "next-auth/react";

export default function HeaderNav() {
  const { data: session, status } = useSession();

  if (status === "loading") {
    return <nav><span className="btn" style={{ opacity: 0.5 }}>読込中...</span></nav>;
  }

  if (session) {
    return (
      <nav style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
        <Link href="/dashboard" className="btn" style={{ 
          background: 'linear-gradient(135deg, #60a5fa, #34d399)', 
          color: '#fff', fontWeight: 'bold', borderRadius: '30px', 
          padding: '8px 16px', boxShadow: '0 0 15px rgba(52, 211, 153, 0.3)',
          whiteSpace: 'nowrap', fontSize: '0.9rem'
        }}>
          ダッシュボード
        </Link>
        <button onClick={() => signOut()} className="btn" style={{ 
          background: 'transparent', color: 'var(--text-muted)', 
          padding: '8px', border: 'none', whiteSpace: 'nowrap', fontSize: '0.9rem'
        }}>
          ログアウト
        </button>
      </nav>
    );
  }

  return (
    <nav>
      <Link href="/login" className="btn" style={{ 
        background: 'white', color: '#0f172a', fontWeight: 'bold', 
        borderRadius: '30px', padding: '8px 24px', 
        boxShadow: '0 0 20px rgba(255, 255, 255, 0.4)',
        fontSize: '0.95rem',
        textDecoration: 'none'
      }}>
        無料で始める
      </Link>
    </nav>
  );
}
