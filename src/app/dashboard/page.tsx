import { prisma } from '@/lib/prisma';
import Link from 'next/link';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { redirect } from 'next/navigation';
import DashboardClient, { AccountSummaryData } from './DashboardClient';
import { XAccountSummary } from '@/components/AccountContext';

export default async function Dashboard({
  searchParams,
}: {
  searchParams: Promise<{ accountId?: string; oauth_success?: string; handle?: string; message?: string }>;
}) {
  const session = await getServerSession(authOptions);
  if (!session || !session.user) {
    redirect('/login');
  }
  if (!(session.user as any).id || (session as any).invalidUser) {
    redirect('/login?error=SessionExpired');
  }

  const userId = (session.user as any).id;
  const resolvedSearchParams = await searchParams;

  // Lightweight accounts list query (no heavy relations like 100+ stocks)
  const rawAccounts = await prisma.xAccount.findMany({
    where: { userId: userId },
    select: {
      id: true,
      handle: true,
      isActive: true,
      normalPostEnabled: true,
      dailyPostCount: true,
      lastPostDate: true,
      dailyApiLimit: true,
      apiKey: true,
      accessToken: true,
      autoReplyEnabled: true,
    },
    orderBy: { createdAt: 'asc' },
  });

  if (rawAccounts.length === 0) {
    return (
      <main className="dashboard-main-container">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '24px' }}>
          <h1 style={{ fontSize: '1.75rem', fontWeight: 'bold', color: '#fff' }}>ダッシュボード</h1>
        </div>
        <div className="glass-panel-dashboard" style={{ textAlign: 'center', padding: '60px 20px' }}>
          <p style={{ color: 'var(--text-muted)', marginBottom: '24px', fontSize: '1.1rem' }}>まだXアカウントが登録されていません。</p>
          <Link href="/dashboard/add-account" className="btn btn-primary" style={{ padding: '12px 32px', fontSize: '1.1rem', borderRadius: '30px' }}>
            + 最初のアカウントを追加する
          </Link>
        </div>
      </main>
    );
  }

  const todayJst = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Tokyo" });
  const initialAccounts: XAccountSummary[] = rawAccounts.map((a) => ({
    id: a.id,
    handle: a.handle,
    isActive: Boolean(a.isActive),
    normalPostEnabled: Boolean(a.normalPostEnabled),
    dailyPostCount: a.lastPostDate === todayJst ? (a.dailyPostCount ?? 0) : 0,
    dailyApiLimit: a.dailyApiLimit ?? 45,
    hasCredentials: Boolean(a.apiKey && a.accessToken),
    autoReplyEnabled: Boolean(a.autoReplyEnabled),
  }));

  // Determine initial selected account
  let selectedAccountId = resolvedSearchParams.accountId;
  let selectedAccount = rawAccounts.find((a) => a.id === selectedAccountId);
  if (!selectedAccount) {
    selectedAccount = rawAccounts[0];
    selectedAccountId = selectedAccount.id;
  }
  const finalSelectedAccountId: string = selectedAccount.id;

  // Fast targeted parallel query for selected account only (DB counts instead of full arrays)
  const [unpostedStockCount, postedStockCount, nextJob, targetCount] = await Promise.all([
    prisma.normalPostStock.count({
      where: { xAccountId: selectedAccountId, isPosted: false },
    }),
    prisma.normalPostStock.count({
      where: { xAccountId: selectedAccountId, isPosted: true },
    }),
    prisma.postJob.findFirst({
      where: { xAccountId: selectedAccountId, status: 'PENDING' },
      orderBy: { scheduledAt: 'asc' },
      select: { id: true, scheduledAt: true, status: true },
    }),
    prisma.targetAccount.count({
      where: { xAccountId: selectedAccountId },
    }),
  ]);

  const initialSummary: AccountSummaryData = {
    accountId: selectedAccount.id,
    handle: selectedAccount.handle,
    isActive: Boolean(selectedAccount.isActive),
    normalPostEnabled: Boolean(selectedAccount.normalPostEnabled),
    hasCredentials: Boolean(selectedAccount.apiKey && selectedAccount.accessToken),
    autoReplyEnabled: Boolean(selectedAccount.autoReplyEnabled),
    targetCount,
    stats: {
      unpostedStockCount,
      postedStockCount,
      totalStockCount: unpostedStockCount + postedStockCount,
      nextJob: nextJob
        ? {
            id: nextJob.id,
            scheduledAt: nextJob.scheduledAt.toISOString(),
            status: nextJob.status,
          }
        : null,
    },
  };

  const oauthNotification = resolvedSearchParams.oauth_success
    ? {
        success: true,
        message: resolvedSearchParams.message,
        handle: resolvedSearchParams.handle,
      }
    : null;

  return (
    <DashboardClient
      initialAccounts={initialAccounts}
      initialSelectedAccountId={finalSelectedAccountId}
      initialSummary={initialSummary}
      oauthNotification={oauthNotification}
    />
  );
}
