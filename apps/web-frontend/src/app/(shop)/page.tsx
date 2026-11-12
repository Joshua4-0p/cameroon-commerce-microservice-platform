import { getTranslations } from "next-intl/server";
import { Button } from "@/components/ui/button";
import { formatXaf } from "@/lib/format";

// Placeholder home page; the §11.4 sections arrive in Phase 2.
export default async function HomePage() {
  const t = await getTranslations("shop");
  return (
    <section className="rounded-xl bg-muted px-6 py-14 md:px-16 md:py-24">
      <h1 className="text-[40px] leading-tight md:text-[64px]">{t("title")}</h1>
      <p className="mt-4 max-w-xl text-muted-foreground">{t("intro")}</p>
      <p className="mt-2 text-brand-700">{t("priceExample", { price: formatXaf(12500) })}</p>
      <div className="mt-8 flex flex-wrap gap-3">
        <Button>{t("browse")}</Button>
        <Button variant="secondary">{t("help")}</Button>
      </div>
    </section>
  );
}
