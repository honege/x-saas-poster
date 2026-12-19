import SettingsPageShell from "./SettingsPageShell";

export function generateStaticParams() {
  return [{ accountId: "_" }];
}

export default async function SettingsPage({
  params,
}: {
  params: Promise<{ accountId: string }>;
}) {
  const { accountId } = await params;
  return <SettingsPageShell paramAccountId={accountId} />;
}
