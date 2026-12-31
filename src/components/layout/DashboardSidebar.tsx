"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams, useParams } from "next/navigation";
import { signOut } from "next-auth/react";
import { useState, useEffect, useRef } from "react";
import {
  LayoutDashboard,
  Users,
  FileText,
  History,
  Settings,
  SlidersHorizontal,
  Target,
  HelpCircle,
  CreditCard,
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

  const navItems = [
    { name: "アカウント＆ストック", href: "/dashboard", icon: LayoutDashboard, exact: true },
    { name: "アカウント一覧", href: "/dashboard/accounts", icon: Users, exact: true },
    {
      name: "自動ポスト (CSV)",
      href: `/dashboard/accounts/${selectedAccountId}/stock`,
      icon: FileText,
      requiresAccount: true,
    },
    {
      name: "マイタイムライン",
      href: `/dashboard/accounts/${selectedAccountId}/timeline`,
      icon: History,
      requiresAccount: true,
    },
    {
      name: "ターゲット設定",
      href: `/dashboard/targets/${selectedAccountId}`,
      icon: Target,
      requiresAccount: true,
    },
    {
      name: "アカウント設定",
      href: `/dashboard/settings/${selectedAccountId}`,
      icon: Settings,
      requiresAccount: true,
    },
    { name: "一括設定", href: "/dashboard/global-settings", icon: SlidersHorizontal },
  ];

  const bottomItems = [
    { name: "ご利用ガイド", href: "/guide", icon: HelpCircle },
    { name: "料金プラン", href: "/pricing", icon: CreditCard },
  ];

  return (
    <aside className="sidebar">
      {/* Unified Auto-Threads Style Compact Header / Mobile Top Bar */}
      <div className="sidebar-topbar">
        <Link href="/" className="sidebar-brand">
          <div className="sidebar-brand-badge">XD</div>
          <span className="sidebar-brand-text">X-Driver</span>
        </Link>
        <button
          type="button"
          className="mobile-menu-btn"
          onClick={() => setIsMobileOpen(!isMobileOpen)}
          aria-label="メニュー"
        >
          {isMobileOpen ? <X size={18} /> : <><Menu size={17} /><span>メニュー</span></>}
        </button>
      </div>

      <div className={`sidebar-content ${isMobileOpen ? "open" : ""}`}>
        {/* Compact Sidebar Account Switcher (PC / Drawer) */}
        <div style={{ padding: "14px 14px 10px" }}>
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

        {/* Main Navigation */}
        <nav style={{ flex: 1, overflowY: "auto", padding: "6px 12px" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
            {navItems.map((item) => {
              if (item.requiresAccount && !selectedAccountId) return null;
              const isActive = item.exact
                ? pathname === item.href
                : Boolean(pathname?.includes(item.href.split("?")[0]));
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
                    size={18}
                    style={{ color: isActive ? "#60a5fa" : "#94a3b8", flexShrink: 0 }}
                  />
                  <span>{item.name}</span>
                </Link>
              );
            })}
          </div>

          <div
            style={{
              marginTop: "18px",
              paddingTop: "12px",
              borderTop: "1px solid rgba(255,255,255,0.06)",
              display: "flex",
              flexDirection: "column",
              gap: "2px",
            }}
          >
            {bottomItems.map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={item.name}
                  href={item.href}
                  onClick={() => setIsMobileOpen(false)}
                  className="sidebar-nav-link"
                  style={{ fontSize: "0.82rem", padding: "8px 13px" }}
                >
                  <Icon size={16} style={{ color: "#9ca3af", flexShrink: 0 }} />
                  <span>{item.name}</span>
                </Link>
              );
            })}
          </div>
        </nav>

        {/* Plan Badge & Account Count */}
        <div style={{ padding: "10px 14px", borderTop: "1px solid rgba(255,255,255,0.06)" }}>
          <div
            style={{
              backgroundColor: "rgba(255,255,255,0.03)",
              borderRadius: "12px",
              padding: "10px 12px",
              border: "1px solid rgba(255,255,255,0.06)",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              fontSize: "0.78rem",
            }}
          >
            <span
              style={{
                fontWeight: 700,
                background: "rgba(59, 130, 246, 0.2)",
                border: "1px solid rgba(59, 130, 246, 0.35)",
                color: "#60a5fa",
                padding: "2px 8px",
                borderRadius: "6px",
              }}
            >
              {user.subscriptionTier}
            </span>
            <span style={{ color: "#d1d5db", fontWeight: 600 }}>
              連携 {accounts.length}件
            </span>
          </div>
        </div>

        {/* User Profile & Logout */}
        <div
          style={{
            padding: "12px 14px",
            borderTop: "1px solid rgba(255,255,255,0.06)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "8px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "10px", overflow: "hidden" }}>
            <div
              style={{
                width: "32px",
                height: "32px",
                borderRadius: "9999px",
                background: "#3b82f6",
                border: "1px solid rgba(96, 165, 250, 0.4)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: "#ffffff",
                flexShrink: 0,
              }}
            >
              <UserIcon size={15} />
            </div>
            <div style={{ overflow: "hidden" }}>
              <div
                style={{
                  fontSize: "0.78rem",
                  fontWeight: 600,
                  color: "#fff",
                  whiteSpace: "nowrap",
                  textOverflow: "ellipsis",
                  overflow: "hidden",
                }}
              >
                {user.name || "ログイン中"}
              </div>
              <div
                style={{
                  fontSize: "0.68rem",
                  color: "#9ca3af",
                  whiteSpace: "nowrap",
                  textOverflow: "ellipsis",
                  overflow: "hidden",
                }}
              >
                {user.email}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => signOut({ callbackUrl: "/login" })}
            style={{
              background: "rgba(239, 68, 68, 0.1)",
              border: "1px solid rgba(239, 68, 68, 0.22)",
              color: "#fca5a5",
              cursor: "pointer",
              padding: "6px 8px",
              borderRadius: "9px",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
            title="ログアウト"
            aria-label="ログアウト"
          >
            <LogOut size={15} />
          </button>
        </div>
      </div>
    </aside>
  );
}
