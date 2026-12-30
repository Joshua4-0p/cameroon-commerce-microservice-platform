import type { Metadata } from "next";
import { forbidden, notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/admin/page-header";
import { Card, CardDescription } from "@/components/ui/card";
import { findNavItem } from "@/lib/admin-nav";
import { getSession } from "@/lib/session";

export async function generateMetadata({ params }: PageProps<"/admin/[...section]">): Promise<Metadata> {
  const [{ section }, tn, t404] = await Promise.all([params, getTranslations("adminNav"), getTranslations("notFound")]);
  const item = findNavItem(`/admin/${section[0]}`);
  // Only the root not-found may set metadata, so the admin 404's tab title comes from here.
  return { title: item?.phase ? tn(item.key) : t404("title") };
}

// Placeholder for sidebar items whose page arrives in a later phase; same role rule as the menu.
export default async function AdminPlaceholderPage({ params }: PageProps<"/admin/[...section]">) {
  const [{ section }, { user }, t, tn] = await Promise.all([params, getSession(), getTranslations("admin"), getTranslations("adminNav")]);
  // A details path of a page still to come (/admin/promotions/<id>) shows its section's placeholder; anything else is the admin 404.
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
