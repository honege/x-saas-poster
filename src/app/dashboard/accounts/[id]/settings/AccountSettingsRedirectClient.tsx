"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useRuntimeAccountId } from "@/lib/clientRouteParam";

export default function AccountSettingsRedirectClient({ paramId }: { paramId: string }) {
  const router = useRouter();
  const accountId = useRuntimeAccountId(paramId);

  useEffect(() => {
    if (accountId) {
      router.replace(`/dashboard/settings/${encodeURIComponent(accountId)}`);
    } else {
      router.replace("/dashboard");
    }
  }, [accountId, router]);

  return null;
}
