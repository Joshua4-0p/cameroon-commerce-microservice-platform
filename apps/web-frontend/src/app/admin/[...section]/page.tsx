import { forbidden, notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/admin/page-header";
import { Card, CardDescription } from "@/components/ui/card";
import { findNavItem } from "@/lib/admin-nav";
import { getSession } from "@/lib/session";

// Placeholder for sidebar items whose page arrives in a later phase; same role rule as the menu.
export default async function AdminPlaceholderPage({ params }: PageProps<"/admin/[...section]">) {
  const [{ section }, { user }, t, tn] = await Promise.all([params, getSession(), getTranslations("admin"), getTranslations("adminNav")]);
  // A details path of a page still to come (a notification links to /admin/orders/<id>) shows its section's placeholder.
  const item = findNavItem(`/admin/${section.join("/")}`) ?? findNavItem(`/admin/${section[0]}`);
  if (!item?.phase) notFound();
  if (!user || !(item.roles as readonly string[]).includes(user.role)) forbidden();
  return (
    <>
      <PageHeader title={tn(item.key)} />
      <Card>
        <CardDescription>{t("comingIn", { phase: item.phase })}</CardDescription>
      </Card>
    </>
  );
}
