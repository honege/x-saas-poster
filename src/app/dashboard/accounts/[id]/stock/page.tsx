import { prisma } from '@/lib/prisma';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { redirect } from 'next/navigation';
import Link from 'next/link';
import StockClientPage from './StockClientPage';
import { sanitizeAccountForClient } from '@/lib/accountSanitizer';

export default async function StockPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session || !session.user || !(session.user as any).id) {
    redirect('/login');
  }

  const userId = (session.user as any).id;
  const { id: accountId } = await params;

  const account = await prisma.xAccount.findFirst({
    where: {
      id: accountId,
      userId: userId,
    },
  });

  if (!account) {
    redirect('/dashboard');
  }

  const sanitizedAccount = sanitizeAccountForClient(account);

  return (
    <main className="container" style={{ padding: '20px 10px', maxWidth: '1000px', margin: '0 auto' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '16px', marginBottom: '32px' }}>
        <Link href={`/dashboard?accountId=${account.id}`} className="btn" style={{ background: 'rgba(255,255,255,0.1)', padding: '8px 16px', borderRadius: '8px' }}>
          ← 戻る
        </Link>
        <h1 style={{ fontSize: '1.75rem', fontWeight: 'bold' }}>
          自動ポスト (CSV投稿) <span style={{ fontSize: '1rem', color: 'var(--text-muted)', fontWeight: 'normal' }}>- {account.handle}</span>
        </h1>
      </div>

      {/* We pass the initial data to a Client Component to handle interactions */}
      <StockClientPage account={sanitizedAccount} initialStocks={[]} />
    </main>
  );
}
