import NormalPostsClientShell from "./NormalPostsClientShell";

export function generateStaticParams() {
  return [{ accountId: "_" }];
}

export default async function NormalPostsPage({
  params,
}: {
  params: Promise<{ accountId: string }>;
}) {
  const { accountId } = await params;
  return <NormalPostsClientShell paramAccountId={accountId} />;
}
