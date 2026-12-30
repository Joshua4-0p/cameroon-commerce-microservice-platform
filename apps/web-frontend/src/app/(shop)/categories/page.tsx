import type { Metadata } from "next";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { Breadcrumbs } from "@/components/shop/catalog-listing";
import { catName, getCategories } from "@/lib/catalog";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("catalog");
  return { title: t("allCategories") };
}

/** "All categories" (§11.8): every top-level category with its sub-categories. */
export default async function AllCategoriesPage() {
  const [t, locale] = await Promise.all([getTranslations("catalog"), getLocale()]);
  const cats = await getCategories();
  const link = "underline-offset-4 outline-none hover:underline focus-visible:underline";
  return (
    <>
      <Breadcrumbs items={[{ label: t("allCategories") }]} />
      <h1 className="text-[28px] leading-tight md:text-[40px]">{t("allCategories")}</h1>
      <p className="mt-3 text-muted-foreground">{t("allCategoriesIntro")}</p>
      <ul className="mt-10 grid gap-x-8 gap-y-10 sm:grid-cols-2 lg:grid-cols-4">
        {cats
          .filter((c) => !c.parentId)
          .map((top) => (
            <li key={top.id}>
              <h2 className="text-xl tracking-normal">
                <Link href={`/c/${top.slug}`} className={link}>
                  {catName(top, locale)}
                </Link>
              </h2>
              <ul className="mt-3 flex flex-col gap-2 text-[15px] text-muted-foreground">
                {cats
                  .filter((c) => c.parentId === top.id)
                  .map((c) => (
                    <li key={c.id}>
                      <Link href={`/c/${c.slug}`} className={`hover:text-foreground ${link}`}>
                        {catName(c, locale)}
                      </Link>
                    </li>
                  ))}
              </ul>
            </li>
          ))}
      </ul>
    </>
  );
}
