import AccountSettingsRedirectClient from "./AccountSettingsRedirectClient";

export function generateStaticParams() {
  return [{ id: "_" }];
}

export default async function AccountSettingsRedirect({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <AccountSettingsRedirectClient paramId={id} />;
}
