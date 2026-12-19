import TargetsPageShell from "./TargetsPageShell";

export function generateStaticParams() {
  return [{ accountId: "_" }];
}

export default async function TargetsPage({
  params,
}: {
  params: Promise<{ accountId: string }>;
}) {
  const { accountId } = await params;
  return <TargetsPageShell paramAccountId={accountId} />;
}
