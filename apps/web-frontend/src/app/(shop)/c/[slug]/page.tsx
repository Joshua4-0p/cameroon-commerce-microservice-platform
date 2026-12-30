import type { Metadata } from "next";
import Image from "next/image";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { Breadcrumbs, CatalogListing } from "@/components/shop/catalog-listing";
import { catName, getCategories, listProducts } from "@/lib/catalog";
import { STORE_NAME } from "@/lib/brand";
import { apiQuery, filterHref, parseFilters, shownPages } from "@/lib/filters";
import { ogLocale } from "@/lib/seo";

async function findCategory(slug: string) {
  const cats = await getCategories();
  const cat = cats.find((c) => c.slug === slug);
  if (!cat) return null;
  const parent = cat.parentId ? cats.find((c) => c.id === cat.parentId) : undefined;
  const top = parent ?? cat;
  return { cat, parent, top, children: cats.filter((c) => c.parentId === top.id) };
}

export async function generateMetadata({ params }: PageProps<"/c/[slug]">): Promise<Metadata> {
  const [{ slug }, locale, t] = await Promise.all([params, getLocale(), getTranslations("catalog")]);
  const found = await findCategory(slug);
  if (!found) return {};
  const name = catName(found.cat, locale);
  const image = found.cat.imageUrl ?? found.top.imageUrl;
  const description = t("categoryDescription", { name });
  return {
    title: name,
    description,
    alternates: { canonical: `/c/${found.cat.slug}` },
    openGraph: { siteName: STORE_NAME, locale: ogLocale(locale), url: `/c/${found.cat.slug}`, title: name, description, ...(image && { images: [image] }) },
  };
}

/** §11.5 category page: title + description banner, filters (sub-category, author, language, format, price, stock). */
export default async function CategoryPage({ params, searchParams }: PageProps<"/c/[slug]">) {
  const [{ slug }, sp, locale, t] = await Promise.all([params, searchParams, getLocale(), getTranslations("catalog")]);
  const found = await findCategory(slug);
  if (!found) notFound();
  const { cat, parent, top, children } = found;

  const f = parseFilters(sp);
  delete f.category; // the route is the category
  delete f.q;
  if (f.sort === "relevance") delete f.sort; // relevance needs a query; "best sellers" waits for order data
  const pages = await Promise.all(shownPages(f).map((p) => listProducts(apiQuery(f, p, slug))));
  const name = catName(cat, locale);

  // Sub-categories are their own pages; switching keeps the other filters.
  const subLinks = [
    { label: t("allIn", { name: catName(top, locale) }), href: filterHref(`/c/${top.slug}`, f, {}), active: !parent },
    ...children.map((c) => ({ label: catName(c, locale), href: filterHref(`/c/${c.slug}`, f, {}), active: c.id === cat.id })),
  ];
  const image = cat.imageUrl ?? top.imageUrl;

  return (
    <>
      <Breadcrumbs items={parent ? [{ label: catName(parent, locale), href: `/c/${parent.slug}` }, { label: name }] : [{ label: name }]} />
      <header className="mb-10 flex items-center justify-between gap-6 rounded-xl bg-neutral-50 px-6 py-8 md:px-12 md:py-12">
        <div>
          <h1 className="text-[28px] leading-tight md:text-[40px]">{name}</h1>
          <p className="mt-3 max-w-2xl text-muted-foreground">
            {t("titles", { count: pages[0].total })}
            {!parent && children.length > 0 && ` · ${t("categoryIntro", { list: children.slice(0, 4).map((c) => catName(c, locale)).join(", ") })}`}
          </p>
        </div>
        {image && (
          <div className="relative hidden size-32 shrink-0 overflow-hidden rounded-lg sm:block md:size-40">
            <Image src={image} alt="" fill sizes="160px" className="object-cover" />
          </div>
        )}
      </header>
      <CatalogListing
        path={`/c/${slug}`}
        filters={f}
        pages={pages}
        sorts={["newest", "price_asc", "price_desc"]}
        categoryFilter={children.length > 0 ? { title: t("subcategories"), links: subLinks } : undefined}
      />
    </>
  );
}
