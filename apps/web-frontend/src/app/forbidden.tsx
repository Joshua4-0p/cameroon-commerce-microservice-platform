import Link from "next/link";
import { getTranslations } from "next-intl/server";

export default async function Forbidden() {
  const t = await getTranslations("forbidden");
  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-4 px-4 py-24 text-center">
      <h1 className="text-[28px] md:text-[40px]">{t("title")}</h1>
      <p className="max-w-md text-muted-foreground">{t("text")}</p>
      <Link href="/" className="underline underline-offset-4 hover:text-brand-700">
        {t("home")}
      </Link>
    </main>
  );
}
