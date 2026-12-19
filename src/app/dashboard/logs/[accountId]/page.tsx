import LegacyLogsPageShell from "./LegacyLogsPageShell";

export function generateStaticParams() {
  return [{ accountId: "_" }];
}

export default async function LogsPage({
  params,
}: {
  params: Promise<{ accountId: string }>;
}) {
  const { accountId } = await params;
  return <LegacyLogsPageShell paramAccountId={accountId} />;
}
