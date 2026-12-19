import CommentsClientShell from "./CommentsClientShell";

export function generateStaticParams() {
  return [{ accountId: "_" }];
}

export default async function CommentStockSettingsPage({
  params,
}: {
  params: Promise<{ accountId: string }>;
}) {
  const { accountId } = await params;
  return <CommentsClientShell paramAccountId={accountId} />;
}
