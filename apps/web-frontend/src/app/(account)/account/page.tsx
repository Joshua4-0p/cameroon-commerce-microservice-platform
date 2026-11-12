import { getTranslations } from "next-intl/server";

export default async function AccountPage() {
  const t = await getTranslations();
  return (
    <>
      <h1 className="text-[28px] md:text-[40px]">{t("account.title")}</h1>
      <p className="mt-2 text-muted-foreground">{t("common.comingSoon")}</p>
    </>
  );
}
