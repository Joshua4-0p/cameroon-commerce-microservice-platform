import { getTranslations } from "next-intl/server";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";

export default async function AdminHomePage() {
  const t = await getTranslations();
  return (
    <Card>
      <CardTitle>{t("admin.title")}</CardTitle>
      <CardDescription>{t("common.comingSoon")}</CardDescription>
    </Card>
  );
}
