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
  description: "X(旧Twitter)の複数アカウント自動投稿・運用効率化システム。CSVストック登録、テキストA/Bライン、画像・動画投稿、AIリライト、自動自己リプに対応。",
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
    description: "X(旧Twitter)の複数アカウント自動投稿・運用効率化システム。CSVストック登録、テキストA/Bライン、画像・動画投稿、AIリライト、自動自己リプに対応。",
    url: "https://x-driver.toolking.jp",
    siteName: "X-Driver",
    locale: "ja_JP",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "X-Driver | X(旧Twitter)自動投稿・収益化自動運転システム",
    description: "X(旧Twitter)の複数アカウント自動投稿・運用効率化システム。CSVストック登録、テキストA/Bライン、画像・動画投稿、AIリライト、自動自己リプに対応。",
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
