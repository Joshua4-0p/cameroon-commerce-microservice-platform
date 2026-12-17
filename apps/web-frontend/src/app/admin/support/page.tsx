import { forbidden } from "next/navigation";
import { Suspense } from "react";
import { SupportInbox } from "@/components/admin/support-inbox";
import { canOpen } from "@/lib/admin-nav";
import { getSession } from "@/lib/session";

// Messages: the live-chat support inbox (Phase 8, S5/F14), ADMIN + SUPPORT_AGENT (the gateway refuses the others too).
export default async function SupportPage() {
  const { user } = await getSession();
  if (!user || !canOpen(user.role, "/admin/support")) forbidden();
  return (
    <Suspense>
      <SupportInbox />
    </Suspense>
  );
}
