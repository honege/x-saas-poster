import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { redirect } from "next/navigation";
import Link from "next/link";
import { sanitizeGlobalKeysForClient } from "@/lib/globalSettingsService";
import GlobalSettingsClientPage from "./GlobalSettingsClientPage";

export const dynamic = "force-dynamic";

export default async function GlobalSettingsPage() {
  const session = await getServerSession(authOptions);
  if (!session?.user || !(session.user as any).id) {
    redirect("/login");
  }

  const userId = (session.user as any).id as string;

  const [user, xAccounts] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: {
        globalTwitterApisApiKey: true,
        globalTwitterApiIoApiKey: true,
      },
    }),
    prisma.xAccount.findMany({
      where: { userId },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        handle: true,
        isActive: true,
        normalPostEnabled: true,
        postingApiProvider: true,
        normalPostOrder: true,
        normalPostFluctuation: true,
        twitterApisApiKey: true,
        twitterApiIoApiKey: true,
      },
    }),
  ]);

  const globalKeyStatus = sanitizeGlobalKeysForClient(user);

  const sanitizedAccounts = xAccounts.map((acc) => ({
    id: acc.id,
    handle: acc.handle,
    isActive: acc.isActive,
    normalPostEnabled: acc.normalPostEnabled,
    postingApiProvider: (acc.postingApiProvider || "OFFICIAL") as
      | "OFFICIAL"
      | "TWITTER_APIS"
      | "TWITTERAPI_IO",
    normalPostOrder: (acc.normalPostOrder || "SEQUENTIAL") as
      | "SEQUENTIAL"
      | "RANDOM",
    normalPostFluctuation: acc.normalPostFluctuation ?? 15,
    hasIndividualTwitterApisKey: Boolean(
      acc.twitterApisApiKey && acc.twitterApisApiKey.trim().length > 0
    ),
    hasIndividualTwitterApiIoKey: Boolean(
      acc.twitterApiIoApiKey && acc.twitterApiIoApiKey.trim().length > 0
    ),
  }));

  return (
    <main
      className="container"
      style={{ padding: "20px 10px", maxWidth: "780px", margin: "0 auto" }}
    >
      <div
        className="flex"
        style={{
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: "20px",
          flexWrap: "wrap",
          gap: "12px",
        }}
      >
        <div>
          <h1 style={{ fontSize: "1.5rem", fontWeight: "bold", margin: 0 }}>
            ⚙️ 一括設定
          </h1>
          <p style={{ fontSize: "0.85rem", color: "var(--text-muted)", margin: "4px 0 0 0" }}>
            共通APIキー管理・複数アカウントへの設定一括適用（個別設定は引き続き各アカウント設定画面で自由に変更できます）
          </p>
        </div>
        <Link
          href="/dashboard"
          className="btn"
          style={{
            background: "rgba(255,255,255,0.1)",
            padding: "8px 16px",
            borderRadius: "8px",
            textDecoration: "none",
          }}
        >
          ← ダッシュボードへ戻る
        </Link>
      </div>

      <GlobalSettingsClientPage
        initialHasGlobalTwitterApisKey={globalKeyStatus.hasGlobalTwitterApisKey}
        initialHasGlobalTwitterApiIoKey={globalKeyStatus.hasGlobalTwitterApiIoKey}
        initialAccounts={sanitizedAccounts}
      />
    </main>
  );
}
