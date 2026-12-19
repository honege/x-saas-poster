import StockPageShell from "./StockPageShell";

export function generateStaticParams() {
  return [{ id: "_" }];
}

export default async function StockPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <StockPageShell paramId={id} />;
}
