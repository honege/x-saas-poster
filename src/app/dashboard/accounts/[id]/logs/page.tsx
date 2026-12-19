import LogsPageShell from "./LogsPageShell";

export function generateStaticParams() {
  return [{ id: "_" }];
}

export default async function LogsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <LogsPageShell paramId={id} />;
}
