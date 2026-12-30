import type { CatalogProduct } from "@repo/contracts";
import { ChevronDown, MessageCircle, Truck } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import { ChatButton } from "@/components/chat/chat-dock";
import { Carousel } from "@/components/shop/carousel";
import { Breadcrumbs } from "@/components/shop/catalog-listing";
import { CoverGallery } from "@/components/shop/cover-gallery";
import { DeliveryEstimate } from "@/components/shop/delivery-estimate";
import { EditionPicker } from "@/components/shop/edition-picker";
import { ProductCard } from "@/components/shop/product-card";
import { catName, getCategories, getProduct, listProducts } from "@/lib/catalog";
import { type Edition, languagesOf } from "@/lib/edition";
import { languageName } from "@/lib/format";
import { SITE_URL, STORE_NAME } from "@/lib/brand";
import { bookJsonLd, jsonLdScript, ogLocale } from "@/lib/seo";

export async function generateMetadata({ params }: PageProps<"/p/[slug]">): Promise<Metadata> {
  const [{ slug }, locale] = await Promise.all([params, getLocale()]);
  const book = await getProduct(slug);
  if (!book) return {};
  const description = (book.description || [book.subtitle, book.authors.join(", ")].filter(Boolean).join(" · ")).slice(0, 160);
  const isbn = book.variants.find((v) => v.isActive)?.isbn13;
  return {
    title: `${book.title} – ${book.authors.join(", ")}`,
    description,
    alternates: { canonical: `/p/${book.slug}` },
    openGraph: {
      type: "book",
      siteName: STORE_NAME,
      locale: ogLocale(locale),
      url: `/p/${book.slug}`,
      title: book.title,
      description,
      images: book.imageUrls.slice(0, 1),
      authors: book.authors,
      ...(isbn && { isbn }),
      ...(book.publishedYear && { releaseDate: String(book.publishedYear) }),
    },
  };
}

const safe = <T,>(p: Promise<T>) => p.catch(() => null);
const others = (page: { items: CatalogProduct[] } | null, id: string) => (page?.items ?? []).filter((p) => p.id !== id).slice(0, 8);

/** §11.5 product page: gallery left; author, title, price, edition picker, cart buttons, stock right; accordions; rows. */
export default async function ProductPage({ params, searchParams }: PageProps<"/p/[slug]">) {
  const [{ slug }, sp, locale, t] = await Promise.all([params, searchParams, getLocale(), getTranslations("catalog")]);
  const book = await getProduct(slug);
  if (!book) notFound();

  const [categories, byAuthor, similar] = await Promise.all([
    safe(getCategories()),
    book.authors[0] ? safe(listProducts({ author: book.authors[0], pageSize: 9 })) : null,
    safe(listProducts({ category: book.categoryId, pageSize: 9 })),
  ]);
  const cat = categories?.find((c) => c.id === book.categoryId);
  const parent = cat?.parentId ? categories?.find((c) => c.id === cat.parentId) : undefined;
  const crumbs = [parent, cat].filter((c) => c !== undefined).map((c) => ({ label: catName(c, locale), href: `/c/${c.slug}` }));

  const editions: Edition[] = book.variants.map(({ id, isbn13, format, language, priceOverrideXaf, stockAvailable, lowStockThreshold }) => ({
    id,
    isbn13,
    format,
    language,
    priceOverrideXaf,
    stockAvailable,
    lowStockThreshold,
  }));
  const languageLabels = Object.fromEntries(languagesOf(editions).map((l) => [l, languageName(l, locale)]));
  const edition = typeof sp.edition === "string" ? sp.edition : undefined;
  const moreByAuthor = others(byAuthor, book.id);
  const alsoLike = others(similar, book.id).filter((p) => !moreByAuthor.some((m) => m.id === p.id));

  const details: [string, React.ReactNode][] = [
    [t("publisher"), book.publisher],
    [t("year"), book.publishedYear],
    [t("pages"), book.pageCount],
  ].filter((d): d is [string, string | number] => d[1] !== undefined && d[1] !== "");

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript(bookJsonLd(book, `${SITE_URL}/p/${book.slug}`)) }} />
      <Breadcrumbs items={[...crumbs, { label: book.title }]} />
      <div className="grid gap-10 lg:grid-cols-2 lg:gap-16">
        <div className="lg:sticky lg:top-20 lg:self-start">
          <CoverGallery images={book.imageUrls} title={book.title} />
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          <div>
            <p className="text-xs tracking-[0.08em] uppercase">
              {book.authors.map((a, i) => (
                <span key={a}>
                  {i > 0 && ", "}
                  <Link
                    href={`/search?author=${encodeURIComponent(a)}`}
                    aria-label={t("authorLink", { author: a })}
                    className="underline-offset-4 outline-none hover:text-brand-700 hover:underline focus-visible:underline"
                  >
                    {a}
                  </Link>
                </span>
              ))}
            </p>
            <h1 className="mt-3 text-[28px] leading-tight break-words md:text-[40px]">{book.title}</h1>
            {book.subtitle && <p className="mt-2 text-lg text-muted-foreground">{book.subtitle}</p>}
          </div>

          <EditionPicker
            book={{ productId: book.id, slug: book.slug, title: book.title, authors: book.authors, imageUrl: book.imageUrls[0] }}
            basePriceXaf={book.priceXaf}
            editions={editions}
            initialIsbn={edition}
            languageLabels={languageLabels}
          />

          <ul className="flex flex-col gap-3 border-t border-border pt-6 text-sm">
            {/* Delivery estimate for the chosen city or the default address (streamed); then "Chat with us" (Phase 8). */}
            <Suspense
              fallback={
                <li className="flex items-start gap-3 [&_svg]:size-5">
                  <Truck aria-hidden strokeWidth={1.5} className="shrink-0" />
                  {t("deliveryEstimate")}
                </li>
              }
            >
              <DeliveryEstimate />
            </Suspense>
            <li className="flex items-center gap-3 [&_svg]:size-5">
              <MessageCircle aria-hidden strokeWidth={1.5} className="shrink-0" />
              <ChatButton
                productId={book.id}
                title={book.title}
                className="underline underline-offset-4 outline-none hover:text-brand-700 focus-visible:ring-[3px] focus-visible:ring-ring"
              >
                {t("chat")}
              </ChatButton>
            </li>
          </ul>

          <div className="divide-y divide-border border-y border-border">
            <Accordion title={t("description")} open>
              <p className="leading-relaxed whitespace-pre-line text-muted-foreground">{book.description || t("noDescription")}</p>
            </Accordion>
            <Accordion title={t("details")}>
              {details.length > 0 && (
                <dl className="mb-4 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
                  {details.map(([k, v]) => (
                    <div key={k} className="contents">
                      <dt className="text-muted-foreground">{k}</dt>
                      <dd>{v}</dd>
                    </div>
                  ))}
                </dl>
              )}
              <table className="w-full text-left text-sm">
                <thead className="text-muted-foreground">
                  <tr>
                    <th className="py-1 pr-4 font-normal">{t("format")}</th>
                    <th className="py-1 pr-4 font-normal">{t("language")}</th>
                    <th className="py-1 font-normal">{t("isbn")}</th>
                  </tr>
                </thead>
                <tbody>
                  {book.variants.map((v) => (
                    <tr key={v.id}>
                      <td className="py-1 pr-4">{t(`formats.${v.format}`)}</td>
                      <td className="py-1 pr-4">{languageLabels[v.language]}</td>
                      <td className="py-1 tabular-nums">{v.isbn13}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Accordion>
            <Accordion title={t("deliveryReturns")}>
              <p className="text-muted-foreground">{t("deliveryText")}</p>
              <p className="mt-3 text-muted-foreground">{t("returnsText")}</p>
            </Accordion>
          </div>
        </div>
      </div>

      {moreByAuthor.length > 0 && <BookRow title={t("moreByAuthor", { author: book.authors[0] })} books={moreByAuthor} />}
      {alsoLike.length > 0 && <BookRow title={t("alsoLike")} books={alsoLike} />}
    </>
  );
}

function Accordion({ title, open, children }: { title: string; open?: boolean; children: React.ReactNode }) {
  return (
    <details open={open} className="group">
      <summary className="flex cursor-pointer list-none items-center justify-between py-4 text-lg outline-none focus-visible:ring-[3px] focus-visible:ring-ring">
        {title}
        <ChevronDown aria-hidden strokeWidth={1.5} className="size-5 transition-transform duration-200 group-open:rotate-180" />
      </summary>
      <div className="pb-6">{children}</div>
    </details>
  );
}

function BookRow({ title, books }: { title: string; books: CatalogProduct[] }) {
  return (
    <section className="mt-14 md:mt-24">
      <h2 className="mb-8 text-[28px] leading-tight md:text-[40px]">{title}</h2>
      <Carousel label={title} indicator="progress" itemClassName="w-[calc((100%-16px)/2)] md:w-[calc((100%-72px)/4)]">
        {books.map((p) => (
          <ProductCard key={p.id} product={p} />
        ))}
      </Carousel>
    </section>
  );
}
