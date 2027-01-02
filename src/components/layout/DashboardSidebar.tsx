"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams, useParams } from "next/navigation";
import { signOut } from "next-auth/react";
import { useState, useEffect, useRef } from "react";
import {
  LayoutDashboard,
  List,
  Users,
  History,
  HelpCircle,
  BookOpen,
  CreditCard,
  Settings,
  LogOut,
  Menu,
  X,
  ChevronDown,
  User as UserIcon,
} from "lucide-react";
import { useAccount } from "@/components/AccountContext";
import { formatAccountLabel } from "@/lib/accountLabel";
import { extractAccountIdFromPathname } from "@/lib/clientRouteParam";

type SidebarProps = {
  user: { name?: string | null; email?: string | null; subscriptionTier: string };
  accounts?: any[];
};

type NavItem = {
  name: string;
  href: string;
  icon: typeof LayoutDashboard;
  exact?: boolean;
  requiresAccount?: boolean;
  matchPrefix?: string;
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

  const rawPathParam = (params?.accountId as string) || (params?.id as string);
  const pathAccountId =
    (rawPathParam && rawPathParam !== "_" ? rawPathParam : "") ||
    extractAccountIdFromPathname(pathname) ||
    (typeof window !== "undefined" ? extractAccountIdFromPathname(window.location.pathname) : "");
  const queryAccountId = searchParams?.get("accountId");
  const isInitialMountRef = useRef(true);

  useEffect(() => {
    if (pathAccountId && pathAccountId !== contextSelectedId) {
      setSelectedAccountId(pathAccountId);
    } else if (isInitialMountRef.current && queryAccountId && queryAccountId !== contextSelectedId) {
      setSelectedAccountId(queryAccountId);
    }
    isInitialMountRef.current = false;
  }, [pathAccountId, queryAccountId, contextSelectedId, setSelectedAccountId]);

  useEffect(() => {
    setIsMobileOpen(false);
  }, [pathname]);

  // Lock background scrolling while full-screen mobile menu is open
  useEffect(() => {
    if (typeof document === "undefined") return;
    if (!isMobileOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [isMobileOpen]);

  const selectedAccountId =
    contextSelectedId || pathAccountId || queryAccountId || (accounts.length > 0 ? accounts[0].id : undefined);

  const handleAccountChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const id = e.target.value;
    setIsMobileOpen(false);
    if (id) {
      setSelectedAccountId(id);
      if (pathname.startsWith("/dashboard/global-settings") || pathname === "/dashboard/accounts") {
        // stay on overview / global settings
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
        try {
          const url = new URL(window.location.href);
          url.searchParams.set("accountId", id);
          window.history.replaceState(null, "", url.pathname + url.search);
        } catch {
          router.push(`/dashboard?accountId=${id}`);
        }
      }
    } else {
      router.push("/dashboard/add-account");
    }
  };

  // Unified menu definition shared by both PC sidebar and full-screen mobile menu
  const navItems: NavItem[] = [
    { name: "アカウント＆ストック", href: "/dashboard", icon: LayoutDashboard, exact: true },
    { name: "アカウント一覧", href: "/dashboard/accounts", icon: List, exact: true },
    {
      name: "ライバル観察",
      href: selectedAccountId ? `/dashboard/targets/${selectedAccountId}` : "/dashboard",
      icon: Users,
      requiresAccount: true,
      matchPrefix: "/dashboard/targets",
    },
    {
      name: "マイタイムライン",
      href: selectedAccountId ? `/dashboard/accounts/${selectedAccountId}/timeline` : "/dashboard",
      icon: History,
      requiresAccount: true,
      matchPrefix: "/timeline",
    },
    { name: "ご利用ガイド", href: "/guide", icon: HelpCircle, exact: true },
    { name: "API取得手順", href: "/guide/api", icon: BookOpen, exact: true },
    { name: "料金プラン", href: "/pricing", icon: CreditCard, exact: true },
    { name: "システム設定", href: "/dashboard/system-settings", icon: Settings, exact: true },
  ];

  const isNavActive = (item: NavItem) => {
    if (item.exact) return pathname === item.href;
    if (item.matchPrefix) return Boolean(pathname?.includes(item.matchPrefix));
    return Boolean(pathname?.includes(item.href.split("?")[0]));
  };

  const handleLogout = () => {
    setIsMobileOpen(false);
    signOut({ callbackUrl: "/login" });
  };

  return (
    <aside className="sidebar">
      {/* Unified Header / Mobile Top Bar (single close button lives here when open) */}
      <div className="sidebar-topbar">
        <Link href="/" className="sidebar-brand" onClick={() => setIsMobileOpen(false)}>
          <div className="sidebar-brand-badge">XD</div>
          <span className="sidebar-brand-text">X-Driver</span>
        </Link>
        <button
          type="button"
          className="mobile-menu-btn"
          onClick={() => setIsMobileOpen((prev) => !prev)}
          aria-label={isMobileOpen ? "メニューを閉じる" : "メニューを開く"}
          aria-expanded={isMobileOpen}
        >
          {isMobileOpen ? (
            <X size={20} />
          ) : (
            <>
              <Menu size={18} />
              <span>メニュー</span>
            </>
          )}
        </button>
      </div>

      {/* Desktop Sidebar + Full-Screen Mobile Overlay */}
      <div className={`sidebar-content ${isMobileOpen ? "open" : ""}`}>
        {/* PC-only Account Switcher (removed from mobile menu per Phase UI-13) */}
        <div className="sidebar-desktop-switcher">
          <div style={{ fontSize: "0.72rem", color: "#9ca3af", fontWeight: 600, marginBottom: "6px" }}>
            操作中のアカウント
          </div>
          <div style={{ position: "relative" }}>
            <select
              value={selectedAccountId || ""}
              onChange={handleAccountChange}
              aria-label="操作中のアカウント"
              className="at-switcher-select"
              style={{ height: "38px", fontSize: "0.85rem", fontWeight: 600 }}
            >
              {accounts.length === 0 && <option value="">アカウントなし</option>}
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {formatAccountLabel(acc)}
                </option>
              ))}
              <option value="">+ アカウントを追加</option>
            </select>
            <ChevronDown
              size={15}
              style={{
                position: "absolute",
                right: "10px",
                top: "50%",
                transform: "translateY(-50%)",
                color: "#9ca3af",
                pointerEvents: "none",
              }}
            />
          </div>
        </div>

        {/* Navigation Links (Shared definition, scrollable inside menu only) */}
        <nav className="sidebar-nav-scroll">
          <div className="sidebar-nav-list">
            {navItems.map((item) => {
              if (item.requiresAccount && !selectedAccountId) return null;
              const isActive = isNavActive(item);
              const Icon = item.icon;
              return (
                <Link
                  key={item.name}
                  href={item.href}
                  onClick={() => setIsMobileOpen(false)}
                  className="sidebar-nav-link"
                  data-active={isActive ? "true" : "false"}
                >
                  <Icon
                    size={20}
                    style={{ color: isActive ? "#60a5fa" : "#93c5fd", flexShrink: 0 }}
                  />
                  <span>{item.name}</span>
                </Link>
              );
            })}
          </div>
        </nav>

        {/* Bottom User Email & Logout (Auto-Threads layout, X-Driver navy/blue palette) */}
        <div className="sidebar-user-footer">
          <div className="sidebar-user-meta">
            <div className="sidebar-user-avatar">
              <UserIcon size={16} />
            </div>
            <div className="sidebar-user-text">
              <span className="sidebar-user-label">ログイン中</span>
              <span className="sidebar-user-email" title={user.email || ""}>
                {user.email || user.name || "-"}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            className="sidebar-logout-btn"
            title="ログアウト"
            aria-label="ログアウト"
          >
            <LogOut size={15} />
            <span>ログアウト</span>
          </button>
        </div>
      </div>
    </aside>
  );
}
