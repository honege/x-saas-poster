import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { redirect } from "next/navigation";
import Link from "next/link";
import { sanitizeAccountForClient } from "@/lib/accountSanitizer";
import SettingsClientPage from "./SettingsClientPage";

export default async function SettingsPage({
  params,
}: {
  params: Promise<{ accountId: string }>;
}) {
  const session = await getServerSession(authOptions);
  if (!session?.user || !(session.user as any).id) {
    redirect("/login");
  }

  const userId = (session.user as any).id;
  const { accountId } = await params;

  // Strict ownership check, user global key flags, and stock count query in parallel
  const [account, userGlobalKeys, unpostedStockCount, totalStockCount] = await Promise.all([
    prisma.xAccount.findFirst({
      where: {
        id: accountId,
        userId: userId,
      },
    }),
    prisma.user.findUnique({
      where: { id: userId },
      select: {
        globalTwitterApisApiKey: true,
        globalTwitterApiIoApiKey: true,
      },
    }),
    prisma.normalPostStock.count({
      where: {
        xAccountId: accountId,
        isPosted: false,
      },
    }),
    prisma.normalPostStock.count({
      where: {
        xAccountId: accountId,
      },
    }),
  ]);

  if (!account) {
    redirect("/dashboard");
  }

  const sanitizedAccount = {
    ...sanitizeAccountForClient(account),
    hasGlobalTwitterApisKey: Boolean(userGlobalKeys?.globalTwitterApisApiKey),
    hasGlobalTwitterApiIoKey: Boolean(userGlobalKeys?.globalTwitterApiIoApiKey),
  };

  return (
    <main className="container" style={{ padding: "20px 10px", maxWidth: "700px", margin: "0 auto" }}>
      <div className="flex" style={{ justifyContent: "space-between", alignItems: "center", marginBottom: "20px" }}>
        <h1 style={{ fontSize: "1.5rem", fontWeight: "bold" }}>
          アカウント設定 <span style={{ fontSize: "1rem", color: "var(--text-muted)", fontWeight: "normal" }}>- {account.handle}</span>
        </h1>
        <Link href={`/dashboard?accountId=${account.id}`} className="btn" style={{ background: "rgba(255,255,255,0.1)", padding: "8px 16px", borderRadius: "8px" }}>
          ← 戻る
        </Link>
      </div>

      <SettingsClientPage
        account={sanitizedAccount}
        accountId={accountId}
        stockSummary={{ unposted: unpostedStockCount, total: totalStockCount }}
      />
    </main>
  );
}
