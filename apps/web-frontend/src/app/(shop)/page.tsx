import { unstable_rethrow } from "next/navigation";
import type { ProductPageResponse } from "@repo/contracts";
import { getLocale, getTranslations } from "next-intl/server";
import {
  BookOfTheMonth,
  Collage,
  Collections,
  Faq,
  HelpGrid,
  Hero,
  Numbers,
  QuickLinks,
  SaleBanner,
  ShopByCategory,
  SignUpBand,
  TabbedBooks,
  WhyUs,
} from "@/components/shop/home-sections";
import { catName, getCategories, getProduct, listProducts } from "@/lib/catalog";

export const metadata = { alternates: { canonical: "/" } };

// 8 books per tab (2 pages of 4 on desktop): 6 tabs are server-rendered, 4 of them hidden (home HTML weight).
const ROW = 8;

/** A section whose data fails is left out; the rest of the home page still renders. */
const safe = <T,>(p: Promise<T>): Promise<T | null> =>
  p.catch((e) => {
    unstable_rethrow(e);
    console.error("home section data unavailable", e);
    return null;
  });
const items = (page: ProductPageResponse | null) => page?.items ?? [];

/**
 * §11.4 home page: every R1 section, in order (1 hero · 2 categories · 3 collage · 4 tabbed carousel · 5 why us ·
 * 6 sale banner · 7 second tabbed carousel · 8 book of the month · 9 numbers · 11 collections · 12 help grid ·
 * 13 quick links · 16 FAQ · 17 sign-up band). 10 (R2), 14 (R3) and 15 (publisher logos, when available) are not built.
 */
export default async function HomePage() {
  const [locale, t, tMeta] = await Promise.all([getLocale(), getTranslations("home"), getTranslations("meta")]);
  const botmSlug = process.env.BOOK_OF_THE_MONTH_SLUG;
  const [categories, newest, bestSellers, staffPicks, school, children, business, configuredBotm] = await Promise.all([
    safe(getCategories()),
    safe(listProducts({ sort: "newest", pageSize: 24 })),
    // Best sellers / staff picks: deterministic stand-ins until order data exists (Phase 9 "top books"):
    // the cheapest books in stock, and our African literature shelf.
    safe(listProducts({ inStock: true, sort: "price_asc", pageSize: ROW })),
    safe(listProducts({ category: "litterature-africaine", pageSize: ROW })),
    safe(listProducts({ category: "scolaire", pageSize: ROW })),
    safe(listProducts({ category: "jeunesse", pageSize: ROW })),
    safe(listProducts({ category: "business-economie", pageSize: ROW })),
    botmSlug ? safe(getProduct(botmSlug)) : null,
  ]);
  const tops = (categories ?? []).filter((c) => !c.parentId);
  const topName = (slug: string, fallback: string) => {
    const c = tops.find((x) => x.slug === slug);
    return c ? catName(c, locale) : fallback;
  };
  // Book of the month: BOOK_OF_THE_MONTH_SLUG, else the first staff pick (African literature) with a description,
  // else the newest book with one.
  const botm = configuredBotm ?? [...items(staffPicks), ...items(newest)].find((p) => p.description) ?? items(newest)[0] ?? null;

  return (
    <div className="flex flex-col gap-14 md:gap-24">
      <h1 className="sr-only">{tMeta("title")}</h1>
      <Hero />
      <ShopByCategory categories={tops.slice(0, 8)} />
      <Collage />
      <TabbedBooks
        id="featured"
        title={t("featured.title")}
        text={t("featured.text")}
        tabs={[
          { label: t("featured.newArrivals"), books: items(newest).slice(0, ROW) },
          { label: t("featured.bestSellers"), books: items(bestSellers) },
          { label: t("featured.staffPicks"), books: items(staffPicks) },
        ]}
      />
      <WhyUs />
      <SaleBanner />
      <TabbedBooks
        title={t("shelves.title")}
        tabs={[
          { label: topName("scolaire", t("shelves.school")), books: items(school) },
          { label: topName("jeunesse", t("shelves.children")), books: items(children) },
          { label: topName("business-economie", t("shelves.business")), books: items(business) },
        ]}
      />
      <BookOfTheMonth book={botm} />
      <Numbers titles={newest?.total ?? 0} shelves={tops.length} />
      <Collections />
      <HelpGrid />
      <QuickLinks />
      <Faq />
      <SignUpBand />
    </div>
  );
}
