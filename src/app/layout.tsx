import type { Metadata, Viewport } from "next";
import "./globals.css";
import GlobalFooterWrapper from "@/components/layout/GlobalFooterWrapper";
import { NextAuthProvider } from "@/components/NextAuthProvider";
import GlobalHeaderWrapper from "@/components/layout/GlobalHeaderWrapper";
import PublicOrDashboardShell from "@/components/layout/PublicOrDashboardShell";

export const viewport: Viewport = {
  themeColor: "#0f172a",
  width: "device-width",
  initialScale: 1,
};

export const metadata: Metadata = {
  title: {
    default: "X-Driver | X(旧Twitter)自動投稿・収益化自動運転システム",
    template: "%s | X-Driver",
  },
  description: "X(旧Twitter)の複数アカウント運用・収益化を24時間完全自動化する「X-Driver」。最大30アカウントの一括管理、CSVによる1000件の一括予約、ターゲットのバズ検知引用リポスト、アフィリエイト用の自動追撃リプライなど、Xマーケティングに必要な機能をすべて搭載した最強の自動投稿ツールです。",
  keywords: ["X自動投稿", "Twitter自動運転", "X収益化", "自動リポスト", "自動リプライ", "複数アカウント管理", "SNSマーケティング", "X-Driver"],
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    title: "X-Driver",
    statusBarStyle: "black-translucent",
  },
  icons: {
    icon: [
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [
      { url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
    ],
  },
  alternates: {
    canonical: "https://x-driver.toolking.jp",
  },
  robots: {
    index: true,
    follow: true,
  },
  openGraph: {
    title: "X-Driver | X(旧Twitter)自動投稿・収益化自動運転システム",
    description: "X(旧Twitter)の複数アカウント運用・収益化を24時間完全自動化する「X-Driver」。最大30アカウント一括管理、CSV一括予約、バズ検知引用投稿、自己リプ機能を搭載。",
    url: "https://x-driver.toolking.jp",
    siteName: "X-Driver",
    locale: "ja_JP",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "X-Driver | X(旧Twitter)自動投稿・収益化自動運転システム",
    description: "X(旧Twitter)の複数アカウント運用・収益化を24時間完全自動化する「X-Driver」。最大30アカウント一括管理、CSV一括予約、バズ検知引用投稿、自己リプ機能を搭載。",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ja">
      <body style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
        <NextAuthProvider>
          <GlobalHeaderWrapper />
          <PublicOrDashboardShell>
            {children}
          </PublicOrDashboardShell>
          <GlobalFooterWrapper />
        </NextAuthProvider>
      </body>
    </html>
  );
}
