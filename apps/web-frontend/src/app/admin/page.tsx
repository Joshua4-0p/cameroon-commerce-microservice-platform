import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/admin/page-header";
import { Card, CardDescription } from "@/components/ui/card";
import { getSession } from "@/lib/session";

// Home page shape (§11.6). To-do cards, KPIs and the setup guide arrive with the dashboard (Phase 9).
export default async function AdminHomePage() {
  const [t, { user }] = await Promise.all([getTranslations("admin"), getSession()]);
  return (
    <>
      <PageHeader title={t("greeting", { name: user?.fullName.split(" ")[0] ?? "" })} />
      <Card>
        <CardDescription>{t("comingIn", { phase: 9 })}</CardDescription>
      </Card>
    </>
  );
}
