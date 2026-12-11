import { prisma } from "@/lib/prisma";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { redirect } from "next/navigation";
import Link from "next/link";
import QueueClientPage from "./QueueClientPage";
import { sanitizeAccountForClient } from "@/lib/accountSanitizer";

export default async function QueuePage({ params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session || !session.user || !(session.user as any).id) {
    redirect("/login");
  }

  const userId = (session.user as any).id;
  const { id: accountId } = await params;

  const account = await prisma.xAccount.findFirst({
    where: {
      id: accountId,
      userId: userId,
    },
    include: {
      targetAccounts: true,
      normalPostStocks: { where: { isPosted: false } },
      targetTweetStocks: { orderBy: { createdAt: "desc" }, take: 50 },
    },
  });

  if (!account) {
    redirect("/dashboard");
  }

  const sanitizedAccount = sanitizeAccountForClient(account);

  const jobs = await (prisma.postJob as any).findMany({
    where: { xAccountId: accountId },
    orderBy: { scheduledAt: "desc" },
    take: 100,
  });

  return (
    <main className="container" style={{ padding: "30px 20px", maxWidth: "1100px", margin: "0 auto" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "28px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "16px" }}>
          <Link
            href={`/dashboard?accountId=${account.id}`}
            className="btn"
            style={{ background: "rgba(255,255,255,0.1)", padding: "8px 16px", borderRadius: "8px" }}
          >
            ← ダッシュボードへ戻る
          </Link>
          <h1 style={{ fontSize: "1.75rem", fontWeight: "bold" }}>
            ジョブキュー & 運行管理 <span style={{ fontSize: "1rem", color: "var(--text-muted)", fontWeight: "normal" }}>- {account.handle}</span>
          </h1>
        </div>
      </div>

      <QueueClientPage account={sanitizedAccount} initialJobs={jobs} />
    </main>
  );
}
