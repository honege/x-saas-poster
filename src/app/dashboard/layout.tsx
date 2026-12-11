import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import DashboardSidebar from "@/components/layout/DashboardSidebar";
import { AccountProvider } from "@/components/AccountContext";

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getServerSession(authOptions);

  if (!session || !session.user) {
    redirect("/login");
  }

  if (!(session.user as any).id || (session as any).invalidUser) {
    redirect("/login?error=SessionExpired");
  }

  const userId = (session.user as any).id;

  // Fetch user details for subscription plan
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { name: true, email: true, subscriptionTier: true }
  });

  // Fetch accounts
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
    orderBy: { createdAt: "asc" }
  });

  const todayJst = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Tokyo" });
  const accounts = rawAccounts.map(a => ({
    id: a.id,
    handle: a.handle,
    isActive: a.isActive,
    normalPostEnabled: a.normalPostEnabled,
    dailyPostCount: a.lastPostDate === todayJst ? a.dailyPostCount : 0,
    dailyApiLimit: a.dailyApiLimit,
    hasCredentials: Boolean(a.apiKey && a.accessToken),
    autoReplyEnabled: a.autoReplyEnabled,
  }));

  if (!user) {
    redirect("/login?error=SessionExpired");
  }

  return (
    <AccountProvider initialAccounts={accounts}>
      <div className="dashboard-layout">
        <DashboardSidebar 
          user={user} 
          accounts={accounts} 
        />
        <div className="main-content">
          {children}
        </div>
      </div>
    </AccountProvider>
  );
}
