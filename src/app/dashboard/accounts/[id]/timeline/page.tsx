import { redirect } from 'next/navigation';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import TimelineClientPage from './TimelineClientPage';
import { sanitizeAccountForClient } from '@/lib/accountSanitizer';

export default async function TimelinePage({ params }: { params: Promise<{ id: string }> }) {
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
    },
  });

  if (!account) {
    redirect('/dashboard');
  }

  const sanitizedAccount = sanitizeAccountForClient(account);

  return (
    <main className="container" style={{ padding: '12px 10px', maxWidth: '880px', margin: '0 auto', boxSizing: 'border-box', overflowX: 'hidden' }}>
      <TimelineClientPage account={sanitizedAccount} />
    </main>
  );
}
