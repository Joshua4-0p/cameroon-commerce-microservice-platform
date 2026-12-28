import { forbidden } from "next/navigation";
import { AdminShell } from "@/components/admin/admin-shell";
import { Providers } from "@/components/providers";
import { SessionPending } from "@/components/session-pending";
import { isStaff } from "@/lib/admin-nav";
import { requireUser } from "@/lib/session";

// Staff only (ADMIN / INVENTORY_MANAGER / SUPPORT_AGENT); customers get the 403 page. The gateway enforces the
// same roles on every /api/admin route, so this only decides what is rendered. TanStack Query (Providers) is
// admin-only: storefront pages do not ship it.
// Signed-in only: entering this section waits for the session check (requireUser may redirect), so it may block.
export const instant = false;

export default async function AdminLayout({ children }: LayoutProps<"/admin">) {
  const user = await requireUser("/admin");
  if (!user) return <SessionPending />;
  if (!isStaff(user.role)) forbidden();
  return (
    <Providers>
      <AdminShell>{children}</AdminShell>
    </Providers>
  );
}
