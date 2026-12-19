import TimelinePageShell from "./TimelinePageShell";

export function generateStaticParams() {
  return [{ id: "_" }];
}

export default async function TimelinePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <TimelinePageShell paramId={id} />;
}
