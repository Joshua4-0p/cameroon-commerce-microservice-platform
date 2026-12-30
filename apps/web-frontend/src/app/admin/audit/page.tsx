import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { forbidden } from "next/navigation";
import { AuditLog } from "@/components/admin/audit-log";
import { canOpen } from "@/lib/admin-nav";
import { parseAuditFilters } from "@/lib/admin-orders";
import { getSession } from "@/lib/session";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("adminAudit"))("title") };
}

// Settings > Audit log (F24), ADMIN only. ?entity=Order&entityId= comes from an order page's "See in the audit log".
export default async function AuditPage({ searchParams }: PageProps<"/admin/audit">) {
  const [{ user }, sp] = await Promise.all([getSession(), searchParams]);
  if (!user || !canOpen(user.role, "/admin/audit")) forbidden();
  const initial = parseAuditFilters(sp);
  return <AuditLog key={JSON.stringify(initial)} initial={initial} />;
}
