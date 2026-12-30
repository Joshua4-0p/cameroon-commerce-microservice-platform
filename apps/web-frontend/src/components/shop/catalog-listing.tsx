import type { ProductPageResponse, ProductSort } from "@repo/contracts";
import { Check, ChevronLeft, ChevronRight, X } from "lucide-react";
import Form from "next/form";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { FilterDrawer, SortSelect } from "@/components/shop/listing-controls";
import { ProductGrid } from "@/components/shop/product-card";
import { activeFilterCount, type Filters, filterHref, PAGE_SIZE, shownPages } from "@/lib/filters";
import { formatXaf, languageName } from "@/lib/format";
import { cn } from "@/lib/utils";

export interface FacetLinkItem {
  label: string;
  href: string;
  active: boolean;
}

const AUTHORS_SHOWN = 8;
const textLink = "underline underline-offset-4 outline-none hover:text-brand-700 focus-visible:ring-[3px] focus-visible:ring-ring";

/**
 * §11.5 listing for the category page and search: toolbar (count, sort, mobile "Filters"), filter sidebar
 * (drawer on mobile), 4/2 grid, "Load more" + crawlable page numbers. Every filter is a link or a GET form, so
 * the filters live in the URL and work without JavaScript.
 */
export async function CatalogListing({
  path,
  filters: f,
  pages,
  sorts,
  categoryFilter,
  empty,
}: {
  path: string;
  filters: Filters;
  pages: ProductPageResponse[];
  sorts: ProductSort[];
  categoryFilter?: { title: string; links: FacetLinkItem[] };
  /** Empty-state text (search names the query). */
  empty?: { title: string; hint: string };
}) {
  const [t, locale] = await Promise.all([getTranslations("catalog"), getLocale()]);
  const { total, facets } = pages[0];
  const products = pages.flatMap((p) => p.items);
  const href = (patch: Partial<Filters>) => filterHref(path, f, patch);
  const toggle = <K extends keyof Filters>(key: K, value: Filters[K]) => href({ [key]: f[key] === value ? undefined : value });
  const formatLabel = (v: string) => t(`formats.${v}` as "formats.PAPERBACK");
  const count = activeFilterCount(f);

  const authors = [...(facets?.authors ?? [])];
  if (f.author && !authors.some((a) => a.value === f.author)) authors.unshift({ value: f.author, count: 0 });
  const authorLinks = authors.map((a) => ({ label: a.value, href: toggle("author", a.value), active: a.value === f.author, count: a.count }));

  const panel = (
    <div className="flex flex-col gap-8">
      {categoryFilter && categoryFilter.links.length > 0 && (
        <FilterSection title={categoryFilter.title}>
          {categoryFilter.links.map((l) => (
            <FacetLink key={l.href} {...l} />
          ))}
        </FilterSection>
      )}
      {authorLinks.length > 0 && (
        <FilterSection title={t("author")}>
          {authorLinks.slice(0, AUTHORS_SHOWN).map((l) => (
            <FacetLink key={l.label} {...l} />
          ))}
          {authorLinks.length > AUTHORS_SHOWN && (
            <li>
              <details>
                <summary className={cn("cursor-pointer list-none py-1 text-sm", textLink)}>{t("showMore")}</summary>
                <ul className="mt-1 flex flex-col">
                  {authorLinks.slice(AUTHORS_SHOWN).map((l) => (
                    <FacetLink key={l.label} {...l} />
                  ))}
                </ul>
              </details>
            </li>
          )}
        </FilterSection>
      )}
      {(facets?.languages.length ?? 0) > 0 && (
        <FilterSection title={t("language")}>
          {facets!.languages.map((l) => (
            <FacetLink key={l.value} label={languageName(l.value, locale)} count={l.count} href={toggle("language", l.value)} active={f.language === l.value} />
          ))}
        </FilterSection>
      )}
      {(facets?.formats.length ?? 0) > 0 && (
        <FilterSection title={t("format")}>
          {facets!.formats.map((x) => (
            <FacetLink key={x.value} label={formatLabel(x.value)} count={x.count} href={toggle("format", x.value)} active={f.format === x.value} />
          ))}
        </FilterSection>
      )}
      <section>
        <h2 className="mb-3 text-base tracking-normal">{t("price")}</h2>
        <Form action={path} className="flex flex-col gap-3">
          {/* the other filters ride along; page goes back to 1 */}
          {(["q", "category", "author", "language", "format", "sort"] as const).map((k) =>
            f[k] ? <input key={k} type="hidden" name={k} value={String(f[k])} /> : null,
          )}
          {f.inStock && <input type="hidden" name="inStock" value="true" />}
          <div className="flex items-center gap-2">
            <PriceInput name="minPrice" label={t("minPrice")} value={f.minPrice} placeholder={facets?.minPriceXaf} />
            <span aria-hidden>–</span>
            <PriceInput name="maxPrice" label={t("maxPrice")} value={f.maxPrice} placeholder={facets?.maxPriceXaf} />
          </div>
          <button type="submit" className="h-10 w-fit rounded-full border border-black px-5 text-sm font-medium outline-none hover:bg-black hover:text-white focus-visible:ring-[3px] focus-visible:ring-ring">
            {t("apply")}
          </button>
        </Form>
      </section>
      <FilterSection title={t("availability")}>
        <FacetLink label={t("inStockOnly")} href={toggle("inStock", true)} active={f.inStock === true} />
      </FilterSection>
    </div>
  );

  // Removable chips for the active filters (search keeps its query and sort when cleared).
  const chips: { label: string; href: string }[] = [];
  if (f.category && categoryFilter) {
    const c = categoryFilter.links.find((l) => l.active);
    if (c) chips.push({ label: c.label, href: href({ category: undefined }) });
  }
  if (f.author) chips.push({ label: f.author, href: href({ author: undefined }) });
  if (f.language) chips.push({ label: languageName(f.language, locale), href: href({ language: undefined }) });
  if (f.format) chips.push({ label: formatLabel(f.format), href: href({ format: undefined }) });
  if (f.minPrice !== undefined || f.maxPrice !== undefined) {
    const [min, max] = [f.minPrice, f.maxPrice].map((v) => (v === undefined ? "" : formatXaf(v)));
    const label = !max ? t("priceMin", { min }) : !min ? t("priceMax", { max }) : t("priceRange", { min, max });
    chips.push({ label, href: href({ minPrice: undefined, maxPrice: undefined }) });
  }
  if (f.inStock) chips.push({ label: t("inStockOnly"), href: href({ inStock: undefined }) });
  const clearAll = filterHref(path, { page: 1, q: f.q, sort: f.sort }, {});

  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const shown = shownPages(f);

  return (
    <div className="grid gap-8 lg:grid-cols-[240px_1fr] lg:gap-12">
      <aside aria-label={t("filters")} className="hidden lg:block">
        {panel}
      </aside>
      <div className="min-w-0">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {t("titles", { count: total })}
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <FilterDrawer label={count ? t("filtersCount", { count }) : t("filters")} title={t("filters")} closeLabel={t("close")}>
              {panel}
            </FilterDrawer>
            <SortSelect
              label={t("sortBy")}
              value={f.sort ?? sorts[0]}
              options={sorts.map((s) => ({ value: s, label: t(`sort.${s}`), href: href({ sort: s === sorts[0] ? undefined : s }) }))}
            />
          </div>
        </div>

        {chips.length > 0 && (
          <ul aria-label={t("activeFilters")} className="mb-6 flex flex-wrap items-center gap-2">
            {chips.map((c) => (
              <li key={c.href}>
                <Link
                  href={c.href}
                  aria-label={t("remove", { label: c.label })}
                  className="inline-flex h-8 items-center gap-1.5 rounded-full bg-neutral-50 pr-2.5 pl-3.5 text-sm outline-none hover:bg-neutral-200 focus-visible:ring-[3px] focus-visible:ring-ring [&_svg]:size-3.5"
                >
                  {c.label}
                  <X strokeWidth={1.5} aria-hidden />
                </Link>
              </li>
            ))}
            <li>
              <Link href={clearAll} className={cn("ml-2 text-sm", textLink)}>
                {t("clearAll")}
              </Link>
            </li>
          </ul>
        )}

        {products.length === 0 ? (
          <div className="rounded-xl bg-neutral-50 px-6 py-16 text-center">
            <p className="text-xl break-words">{empty?.title ?? t("empty")}</p>
            <p className="mt-2 text-muted-foreground">{empty?.hint ?? t("emptyHint")}</p>
            <p className="mt-6 flex flex-wrap justify-center gap-6 text-sm">
              {chips.length > 0 && (
                <Link href={clearAll} className={textLink}>
                  {t("clearAll")}
                </Link>
              )}
              <Link href="/categories" className={textLink}>
                {t("allCategories")}
              </Link>
            </p>
          </div>
        ) : (
          <ProductGrid products={products} />
        )}

        {lastPage > 1 && (
          <nav aria-label={t("pagination")} className="mt-14 flex flex-col items-center gap-6">
            {f.page < lastPage && (
              <Link
                href={href({ page: f.page + 1, from: shown[0] })}
                scroll={false}
                rel="nofollow"
                className="inline-flex h-12 items-center rounded-full bg-black px-8 text-base font-medium text-white outline-none hover:bg-black/85 focus-visible:ring-[3px] focus-visible:ring-ring"
              >
                {t("loadMore")}
              </Link>
            )}
            <PageNumbers current={f.page} shown={shown} last={lastPage} href={(page) => href({ page })} labels={(k, v) => t(k, v)} />
          </nav>
        )}
      </div>
    </div>
  );
}

function FilterSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="mb-3 text-base tracking-normal">{title}</h2>
      <ul className="flex flex-col">{children}</ul>
    </section>
  );
}

function FacetLink({ label, href, active, count }: FacetLinkItem & { count?: number }) {
  return (
    <li>
      <Link
        href={href}
        scroll={false}
        aria-current={active ? "true" : undefined}
        className="group flex items-center gap-3 rounded-md py-1.5 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
      >
        <span
          aria-hidden
          className={cn(
            "flex size-4 shrink-0 items-center justify-center rounded border [&_svg]:size-3",
            active ? "border-black bg-black text-white" : "border-neutral-500 group-hover:border-black",
          )}
        >
          {active && <Check strokeWidth={2.5} />}
        </span>
        <span className={cn("min-w-0 flex-1 truncate", active && "font-medium")}>{label}</span>
        {count !== undefined && count > 0 && <span className="text-xs text-muted-foreground">{count}</span>}
      </Link>
    </li>
  );
}

function PriceInput({ name, label, value, placeholder }: { name: string; label: string; value?: number; placeholder?: number }) {
  return (
    <input
      type="number"
      name={name}
      aria-label={label}
      min={0}
      step={100}
      inputMode="numeric"
      defaultValue={value}
      placeholder={placeholder === undefined ? undefined : String(placeholder)}
      className="h-10 w-full min-w-0 rounded-md border border-input px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40"
    />
  );
}

/** 1 … 4 5 6 … 12, with previous/next. Plain links (no "from"), so crawlers see every page. */
function PageNumbers({
  current,
  shown,
  last,
  href,
  labels: t,
}: {
  current: number;
  shown: number[];
  last: number;
  href: (page: number) => string;
  labels: (key: "previous" | "next" | "page", values?: { n: number }) => string;
}) {
  const nums = [...new Set([1, current - 1, current, current + 1, last])].filter((n) => n >= 1 && n <= last).sort((a, b) => a - b);
  const cell = "flex size-10 items-center justify-center rounded-full text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring [&_svg]:size-4";
  return (
    <ul className="flex flex-wrap items-center justify-center gap-1">
      {current > 1 && (
        <li>
          <Link href={href(current - 1)} aria-label={t("previous")} className={cn(cell, "hover:bg-muted")}>
            <ChevronLeft strokeWidth={1.5} />
          </Link>
        </li>
      )}
      {nums.map((n, i) => (
        <li key={n} className="flex items-center gap-1">
          {i > 0 && n - nums[i - 1] > 1 && <span aria-hidden className="px-1 text-muted-foreground">…</span>}
          <Link
            href={href(n)}
            aria-label={t("page", { n })}
            aria-current={n === current ? "page" : undefined}
            className={cn(cell, n === current ? "bg-black text-white" : shown.includes(n) ? "bg-neutral-50" : "hover:bg-muted")}
          >
            {n}
          </Link>
        </li>
      ))}
      {current < last && (
        <li>
          <Link href={href(current + 1)} aria-label={t("next")} className={cn(cell, "hover:bg-muted")}>
            <ChevronRight strokeWidth={1.5} />
          </Link>
        </li>
      )}
    </ul>
  );
}

/** Home / parent / current. */
export async function Breadcrumbs({ items }: { items: { label: string; href?: string }[] }) {
  const t = await getTranslations("catalog");
  return (
    <nav aria-label={t("breadcrumb")} className="mb-6 text-sm text-muted-foreground">
      <ol className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {[{ label: t("home"), href: "/" }, ...items].map((it, i) => (
          <li key={i} className="flex items-center gap-2">
            {i > 0 && <span aria-hidden>/</span>}
            {it.href ? (
              <Link href={it.href} className="outline-none hover:text-foreground hover:underline focus-visible:underline">
                {it.label}
              </Link>
            ) : (
              <span aria-current="page" className="text-foreground">
                {it.label}
              </span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}
