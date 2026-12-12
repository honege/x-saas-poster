import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { buildAccountsOverviewForUser } from "@/app/api/accounts/overview/route";
import AccountsClientPage from "./AccountsClientPage";

export const dynamic = "force-dynamic";

export default async function AccountsOverviewPage() {
  const session = await getServerSession(authOptions);
  if (!session?.user || !(session.user as any).id) {
    redirect("/login");
  }

  const userId = String((session.user as any).id);
  const initialOverview = await buildAccountsOverviewForUser(userId);

  return (
    <main
      className="container"
      style={{
        padding: "14px 12px",
        maxWidth: "1200px",
        margin: "0 auto",
        boxSizing: "border-box",
        overflowX: "hidden",
      }}
    >
      <AccountsClientPage initialData={initialOverview} />
    </main>
  );
}
