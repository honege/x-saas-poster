import { redirect } from "next/navigation";

export default async function AccountSettingsRedirect({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  redirect(`/dashboard/settings/${id}`);
}
