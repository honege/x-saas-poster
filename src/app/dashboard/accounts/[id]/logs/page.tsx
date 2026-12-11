import { redirect } from 'next/navigation';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import LogsClientPage from './LogsClientPage';
import Link from 'next/link';
import { sanitizeAccountForClient } from '@/lib/accountSanitizer';

export default async function LogsPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user || !(session.user as any).id) {
    redirect('/login');
  }
  const userId = (session.user as any).id;

  const { id: accountId } = await params;

  const account = await prisma.xAccount.findFirst({
    where: {
      id: accountId,
      userId: userId,
    }
  });

  if (!account) {
    redirect('/dashboard');
  }

  const sanitizedAccount = sanitizeAccountForClient(account);

  return (
    <main className="container" style={{ padding: '20px 10px', maxWidth: '1000px', margin: '0 auto' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '16px', marginBottom: '32px', flexWrap: 'wrap' }}>
        <Link href={`/dashboard/accounts/${account.id}/timeline`} className="btn" style={{ background: 'rgba(59, 130, 246, 0.2)', color: '#60a5fa', border: '1px solid rgba(59, 130, 246, 0.4)', padding: '8px 16px', borderRadius: '8px', textDecoration: 'none' }}>
          ⏱️ タイムラインへ
        </Link>
        <Link href={`/dashboard?accountId=${account.id}`} className="btn" style={{ background: 'rgba(255,255,255,0.1)', padding: '8px 16px', borderRadius: '8px', textDecoration: 'none' }}>
          ← ダッシュボード
        </Link>
        <h1 style={{ fontSize: '1.75rem', fontWeight: 'bold' }}>
          システム詳細ログ <span style={{ fontSize: '1rem', color: 'var(--text-muted)', fontWeight: 'normal' }}>- {account.handle}</span>
        </h1>
      </div>

      <LogsClientPage account={sanitizedAccount} />
    </main>
  );
}
