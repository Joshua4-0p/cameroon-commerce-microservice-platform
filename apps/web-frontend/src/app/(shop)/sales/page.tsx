import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { UNDER_PRICE } from "@/components/shop/home-sections";
import { buttonVariants } from "@/components/ui/button";
import { formatXaf } from "@/lib/format";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("sales");
  return { title: t("title") };
}

/** "Deals" placeholder until promotions exist (Phase 12 / flash sales Phase 15). */
export default async function SalesPage() {
  const t = await getTranslations("sales");
  const price = formatXaf(UNDER_PRICE);
  return (
    <section className="rounded-xl bg-neutral-50 px-6 py-16 text-center md:py-24">
      <h1 className="text-[28px] leading-tight text-brand-700 md:text-[40px]">{t("title")}</h1>
      <p className="mx-auto mt-4 max-w-xl text-muted-foreground">{t("text", { price })}</p>
      <Link href={`/search?maxPrice=${UNDER_PRICE}`} className={`${buttonVariants({ variant: "secondary", size: "lg" })} mt-8`}>
        {t("cta", { price })}
      </Link>
    </section>
  );
}
