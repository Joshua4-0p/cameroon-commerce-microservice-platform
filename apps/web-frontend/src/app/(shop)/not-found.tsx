import Link from "next/link";
import { getTranslations } from "next-intl/server";

/** Unknown book or category slug (notFound()), inside the shop chrome. */
export default async function ShopNotFound() {
  const t = await getTranslations("notFound");
  return (
    <section className="flex flex-col items-center gap-4 py-16 text-center md:py-24">
      <h1 className="text-[28px] md:text-[40px]">{t("title")}</h1>
      <p className="max-w-md text-muted-foreground">{t("text")}</p>
      <Link href="/" className="underline underline-offset-4 hover:text-brand-700">
        {t("home")}
      </Link>
    </section>
  );
}
