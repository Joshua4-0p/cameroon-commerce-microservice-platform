import type { Metadata } from "next";
import { Search } from "lucide-react";
import Form from "next/form";
import { getLocale, getTranslations } from "next-intl/server";
import { CatalogListing } from "@/components/shop/catalog-listing";
import { catName, getCategories, listProducts } from "@/lib/catalog";
import { apiQuery, filterHref, parseFilters, shownPages } from "@/lib/filters";

export async function generateMetadata({ searchParams }: PageProps<"/search">): Promise<Metadata> {
  const [{ q }, t] = await Promise.all([searchParams, getTranslations("catalog")]);
  const query = parseFilters({ q }).q;
  // result pages are not indexed; category and book pages are
  return { title: query ? t("searchTitle", { q: query }) : t("allBooks"), robots: { index: false } };
}

/** Search by title, author or ISBN (`/search?q=`), with the same filters as a category page. */
export default async function SearchPage({ searchParams }: PageProps<"/search">) {
  const [sp, locale, t] = await Promise.all([searchParams, getLocale(), getTranslations("catalog")]);
  const f = parseFilters(sp);
  if (!f.q && f.sort === "relevance") delete f.sort;
  const [pages, categories] = await Promise.all([
    Promise.all(shownPages(f).map((p) => listProducts(apiQuery(f, p)))),
    getCategories(),
  ]);
  const tops = categories.filter((c) => !c.parentId);
  const categoryLinks = tops.map((c) => ({
    label: catName(c, locale),
    href: filterHref("/search", f, { category: f.category === c.slug ? undefined : c.slug }),
    active: f.category === c.slug,
  }));

  return (
    <>
      <header className="mb-10 rounded-xl bg-neutral-50 px-6 py-8 md:px-12 md:py-12">
        <h1 className="text-[28px] leading-tight break-words md:text-[40px]">{f.q ? t("searchTitle", { q: f.q }) : t("allBooks")}</h1>
        <Form action="/search" role="search" className="relative mt-6 max-w-2xl">
          <Search aria-hidden strokeWidth={1.5} className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-muted-foreground" />
          <input
            type="search"
            name="q"
            required
            maxLength={200}
            defaultValue={f.q}
            aria-label={t("searchLabel")}
            className="h-12 w-full rounded-full border border-input bg-background pr-32 pl-11 text-base outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40"
          />
          <button type="submit" className="absolute top-1 right-1 h-10 rounded-full bg-black px-5 text-sm font-medium text-white outline-none hover:bg-black/85 focus-visible:ring-[3px] focus-visible:ring-ring">
            {t("searchAction")}
          </button>
        </Form>
      </header>
      <CatalogListing
        path="/search"
        filters={f}
        pages={pages}
        sorts={f.q ? ["relevance", "newest", "price_asc", "price_desc"] : ["newest", "price_asc", "price_desc"]}
        categoryFilter={{ title: t("category"), links: categoryLinks }}
        empty={f.q ? { title: t("searchEmpty", { q: f.q }), hint: t("searchHint") } : undefined}
      />
    </>
  );
}
