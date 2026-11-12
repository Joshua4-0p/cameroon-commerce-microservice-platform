import { getTranslations } from "next-intl/server";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";

// Placeholder; the real form (react-hook-form + @repo/contracts schema) comes in Phase 1.
export default async function SignInPage() {
  const t = await getTranslations();
  return (
    <Card>
      <CardTitle>{t("auth.signInTitle")}</CardTitle>
      <CardDescription>{t("common.comingSoon")}</CardDescription>
    </Card>
  );
}
