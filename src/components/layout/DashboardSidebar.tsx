"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams, useParams } from "next/navigation";
import { signOut } from "next-auth/react";
import { useState, useEffect, useRef } from "react";
import { useAccount } from "@/components/AccountContext";
import { extractAccountIdFromPathname } from "@/lib/clientRouteParam";

type SidebarProps = {
  user: { name?: string | null; email?: string | null; subscriptionTier: string };
  accounts?: any[];
};

export default function DashboardSidebar({ user, accounts: initialAccounts }: SidebarProps) {
  const [isMobileOpen, setIsMobileOpen] = useState(false);
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const params = useParams();

  const {
    accounts: contextAccounts,
    selectedAccountId: contextSelectedId,
    setSelectedAccountId,
  } = useAccount();

  const accounts = contextAccounts.length > 0 ? contextAccounts : initialAccounts || [];

  // URLから現在のaccountIdを取得する（静的出力シェル "_" 時は実URLから抽出）
  const rawPathParam = (params?.accountId as string) || (params?.id as string);
  const pathAccountId =
    (rawPathParam && rawPathParam !== "_" ? rawPathParam : "") ||
    extractAccountIdFromPathname(pathname) ||
    (typeof window !== "undefined" ? extractAccountIdFromPathname(window.location.pathname) : "");
  const queryAccountId = searchParams?.get("accountId");
  const isInitialMountRef = useRef(true);

  // ContextとURLの同期: パスパラメータ (/accounts/[id]/...) が変わった時、または初回マウント時のみ同期
  // クライアント側切り替え時に古いsearchParamsでContextを上書きしない
  useEffect(() => {
    if (pathAccountId && pathAccountId !== contextSelectedId) {
      setSelectedAccountId(pathAccountId);
    } else if (isInitialMountRef.current && queryAccountId && queryAccountId !== contextSelectedId) {
      setSelectedAccountId(queryAccountId);
    }
    isInitialMountRef.current = false;
  }, [pathAccountId, queryAccountId, contextSelectedId, setSelectedAccountId]);

  const selectedAccountId = contextSelectedId || pathAccountId || queryAccountId || (accounts.length > 0 ? accounts[0].id : undefined);

  const handleAccountChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const id = e.target.value;
    setIsMobileOpen(false);
    if (id) {
      setSelectedAccountId(id);

      // パスに応じて適切な新アカウントのURLへ遷移
      if (pathname.startsWith("/dashboard/global-settings") || pathname === "/dashboard/accounts") {
        // 一括設定・全アカウント一覧ページ滞在中はコンテキストのみ更新し画面遷移しない
      } else if (pathname.includes("/stock")) {
        router.push(`/dashboard/accounts/${id}/stock`);
      } else if (pathname.includes("/settings")) {
        router.push(`/dashboard/settings/${id}`);
      } else if (pathname.includes("/timeline")) {
        router.push(`/dashboard/accounts/${id}/timeline`);
      } else if (pathname.includes("/logs")) {
        router.push(`/dashboard/accounts/${id}/logs`);
      } else if (pathname.includes("/targets")) {
        router.push(`/dashboard/targets/${id}`);
      } else if (pathname.includes("/normal-posts")) {
        router.push(`/dashboard/normal-posts/${id}`);
      } else {
        // デフォルト（/dashboard）はクエリパラメータ更新のみでページ全体リロードを回避
        try {
          const url = new URL(window.location.href);
          url.searchParams.set("accountId", id);
          window.history.replaceState(null, "", url.pathname + url.search);
        } catch (e) {
          router.push(`/dashboard?accountId=${id}`);
        }
      }
    } else {
      router.push("/dashboard/add-account");
    }
  };

  const navItems = [
    { name: "ダッシュボード", href: "/dashboard", icon: "📊" },
    { name: "アカウント一覧", href: "/dashboard/accounts", icon: "👥" },
    { name: "🎯 ターゲット設定", href: `/dashboard/targets/${selectedAccountId}`, icon: "", requiresAccount: true },
    { name: "📝 自動ポスト (CSV)", href: `/dashboard/accounts/${selectedAccountId}/stock`, icon: "", requiresAccount: true },
    { name: "⏱️ タイムライン", href: `/dashboard/accounts/${selectedAccountId}/timeline`, icon: "", requiresAccount: true },
    { name: "⚙️ アカウント設定", href: `/dashboard/settings/${selectedAccountId}`, icon: "", requiresAccount: true },
    { name: "⚙️ 一括設定", href: "/dashboard/global-settings", icon: "" },
  ];

  const bottomItems = [
    { name: "ご利用ガイド", href: "/guide", icon: "❓" },
    { name: "料金プラン", href: "/pricing", icon: "💎" },
  ];

  return (
    <aside className="sidebar">
      {/* Logo & Mobile Hamburger */}
      <div style={{ padding: '16px 20px', borderBottom: '1px solid rgba(255,255,255,0.05)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <Link href="/" style={{ textDecoration: 'none', color: '#fff', fontSize: '1.5rem', fontWeight: 'bold', display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span style={{ background: 'linear-gradient(135deg, #3b82f6, #8b5cf6)', WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent' }}>X-Driver</span>
        </Link>
        <button 
          className="mobile-menu-btn"
          onClick={() => setIsMobileOpen(!isMobileOpen)}
          style={{ background: 'none', border: 'none', color: '#fff', fontSize: '1.5rem', cursor: 'pointer' }}
        >
          {isMobileOpen ? '✕' : '☰'}
        </button>
      </div>

      <div className={`sidebar-content ${isMobileOpen ? 'open' : ''}`}>
      {/* Account Switcher */}
      <div style={{ padding: '20px' }}>
        <div style={{ fontSize: '0.8rem', color: 'rgba(255,255,255,0.5)', marginBottom: '8px' }}>操作中のアカウント</div>
        <select 
          value={selectedAccountId || ""} 
          onChange={handleAccountChange}
          style={{
            width: '100%',
            backgroundColor: 'rgba(0,0,0,0.3)',
            color: '#fff',
            border: '1px solid rgba(255,255,255,0.1)',
            padding: '10px 12px',
            borderRadius: '8px',
            outline: 'none',
            fontSize: '0.95rem',
            cursor: 'pointer'
          }}
        >
          {accounts.length === 0 && <option value="">アカウントなし</option>}
          {accounts.map(acc => (
            <option key={acc.id} value={acc.id}>{acc.handle}</option>
          ))}
          <option value="">+ アカウントを追加</option>
        </select>
      </div>

      {/* Main Navigation */}
      <nav style={{ flex: 1, overflowY: 'auto', padding: '0 12px' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
          {navItems.map((item, idx) => {
            if (item.requiresAccount && !selectedAccountId) return null;
            
            // Check active state
            let isActive = false;
            if (item.href === '/dashboard' && pathname === '/dashboard') isActive = true;
            else if (item.href === '/dashboard/accounts' && pathname === '/dashboard/accounts') isActive = true;
            else if (item.href !== '/dashboard' && item.href !== '/dashboard/accounts' && pathname?.includes(item.href.split('?')[0])) isActive = true;

            return (
              <Link 
                key={idx} 
                href={item.href}
                onClick={() => setIsMobileOpen(false)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '12px',
                  padding: '12px 16px',
                  borderRadius: '8px',
                  color: isActive ? '#fff' : 'rgba(255,255,255,0.7)',
                  backgroundColor: isActive ? 'rgba(59, 130, 246, 0.15)' : 'transparent',
                  textDecoration: 'none',
                  fontSize: '0.95rem',
                  fontWeight: isActive ? 'bold' : 'normal',
                  transition: 'all 0.2s'
                }}
              >
                {item.icon && <span>{item.icon}</span>}
                {item.name}
              </Link>
            );
          })}
        </div>

        <div style={{ marginTop: '32px', marginBottom: '16px', borderTop: '1px solid rgba(255,255,255,0.05)', paddingTop: '16px' }}>
          {bottomItems.map((item, idx) => (
            <Link 
              key={idx} 
              href={item.href}
              onClick={() => setIsMobileOpen(false)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '12px',
                padding: '10px 16px',
                borderRadius: '8px',
                color: 'rgba(255,255,255,0.6)',
                textDecoration: 'none',
                fontSize: '0.9rem',
              }}
            >
              <span>{item.icon}</span>
              {item.name}
            </Link>
          ))}
        </div>
      </nav>

      {/* Plan & Usage Info */}
      <div style={{ padding: '20px', borderTop: '1px solid rgba(255,255,255,0.05)' }}>
        <div style={{ backgroundColor: 'rgba(0,0,0,0.3)', borderRadius: '12px', padding: '16px', border: '1px solid rgba(255,255,255,0.05)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
            <span style={{ fontSize: '0.85rem', color: 'rgba(255,255,255,0.7)' }}>現在のプラン</span>
            <span style={{ fontSize: '0.75rem', fontWeight: 'bold', background: 'rgba(59, 130, 246, 0.2)', color: '#60a5fa', padding: '4px 8px', borderRadius: '4px' }}>
              {user.subscriptionTier}
            </span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '0.85rem', color: 'rgba(255,255,255,0.7)' }}>連携アカウント数</span>
            <span style={{ fontSize: '0.9rem', fontWeight: 'bold' }}>
              {accounts.length} <span style={{ fontSize: '0.75rem', color: 'rgba(255,255,255,0.4)' }}>/ 無制限</span>
            </span>
          </div>
        </div>
      </div>

      {/* User Profile / Logout */}
      <div style={{ padding: '20px', borderTop: '1px solid rgba(255,255,255,0.05)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', overflow: 'hidden' }}>
          <div style={{ width: '32px', height: '32px', borderRadius: '50%', backgroundColor: '#3b82f6', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 'bold', fontSize: '0.9rem' }}>
            {user.name ? user.name.charAt(0).toUpperCase() : 'U'}
          </div>
          <div style={{ overflow: 'hidden' }}>
            <div style={{ fontSize: '0.9rem', fontWeight: 'bold', whiteSpace: 'nowrap', textOverflow: 'ellipsis', overflow: 'hidden' }}>{user.name}</div>
            <div style={{ fontSize: '0.75rem', color: 'rgba(255,255,255,0.5)', whiteSpace: 'nowrap', textOverflow: 'ellipsis', overflow: 'hidden' }}>{user.email}</div>
          </div>
        </div>
        <button 
          onClick={() => signOut({ callbackUrl: '/' })}
          style={{ background: 'none', border: 'none', color: 'rgba(255,255,255,0.5)', cursor: 'pointer', padding: '4px' }}
          title="ログアウト"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path>
            <polyline points="16 17 21 12 16 7"></polyline>
            <line x1="21" y1="12" x2="9" y2="12"></line>
          </svg>
        </button>
      </div>
      </div>
    </aside>
  );
}
