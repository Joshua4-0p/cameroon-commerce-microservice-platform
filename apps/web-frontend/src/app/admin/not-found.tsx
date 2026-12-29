import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/admin/page-header";
import { Card, CardDescription } from "@/components/ui/card";

/** /admin/<unknown>: a 404 inside the admin shell, with the way back to admin Home (not the shop's page). */
export default async function AdminNotFound() {
  const t = await getTranslations("notFound");
  return (
    <>
      <PageHeader title={t("title")} />
      <Card className="items-start">
        <CardDescription>{t("admin")}</CardDescription>
        <Link href="/admin" className="text-sm underline underline-offset-4 hover:text-brand-700">
          {t("adminHome")}
        </Link>
      </Card>
    </>
  );
}
