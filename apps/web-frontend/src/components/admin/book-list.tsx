"use client";

import type { CatalogProduct, ProductMutationResponse, ProductPageResponse } from "@repo/contracts";
import { BOOK_FORMATS } from "@repo/contracts/constants";
import { keepPreviousData, useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Badge, ConfirmDialog, STOCK_TONE } from "@/components/admin/details";
import { FilterChip, Pagination, SearchBox, SelectionBar, ViewTabs } from "@/components/admin/index-table";
import { EmptyState, PageHeader } from "@/components/admin/page-header";
import { toast } from "@/components/admin/toast";
import { BookCover } from "@/components/shop/book-cover";
import { Button } from "@/components/ui/button";
import { LoadError } from "@/components/load-error";
import { RowsPlaceholder } from "@/components/rows-placeholder";
import { api } from "@/lib/api";
import { LANGUAGES } from "@/lib/book-form";
import { revalidateCatalog } from "@/lib/catalog-actions";
import { categoryName, categoryOptions, useCategories } from "@/lib/category-tree";
import { bookStock, cardPrice } from "@/lib/edition";
import { formatXaf, languageName } from "@/lib/format";

type View = "all" | "active" | "inactive";
const VIEWS: View[] = ["all", "active", "inactive"];
const PAGE_SIZE = 50;
const NO_FILTERS = { category: "", format: "", language: "", inStock: "" };

/** Books index (§11.6 index shape): saved views with counts, search + filter chips, bulk activate/deactivate, 50 rows. */
export function BookList() {
  const t = useTranslations("adminBooks");
  const tc = useTranslations("catalog");
  const te = useTranslations("errors");
  const locale = useLocale();
  const router = useRouter();
  const qc = useQueryClient();
  const [view, setView] = useState<View>("all");
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [filters, setFilters] = useState(NO_FILTERS);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [failed, setFailed] = useState<string[]>([]); // titles of the books a bulk change could not change

  // Any change of view, search or filter goes back to page 1 and clears the selection (it is per page).
  const reset = () => {
    setPage(1);
    setSelected(new Set());
    setFailed([]);
  };
  useEffect(() => {
    const id = setTimeout(() => {
      if (search.trim() === q) return;
      setQ(search.trim());
      reset();
    }, 300);
    return () => clearTimeout(id);
  }, [search, q]);

  const query = (status: View, pageSize: number, pg = 1) => {
    const qs = new URLSearchParams({ page: String(pg), pageSize: String(pageSize) });
    if (status !== "all") qs.set("status", status);
    if (q) qs.set("q", q);
    for (const [k, v] of Object.entries(filters)) if (v) qs.set(k, v);
    return `/admin/products?${qs}`;
  };
  const list = useQuery({
    queryKey: ["admin-products", view, q, filters, page],
    queryFn: () => api<ProductPageResponse>(query(view, PAGE_SIZE, page)),
    placeholderData: keepPreviousData,
  });
  const counts = useQueries({
    queries: VIEWS.map((v) => ({
      queryKey: ["admin-products", v, q, filters, "count"],
      queryFn: () => api<ProductPageResponse>(query(v, 1)).then((p) => p.total),
    })),
  });
  const categories = useCategories();
  const catById = new Map((categories.data ?? []).map((c) => [c.id, c]));

  const items = list.data?.items ?? [];
  const filtered = !!q || Object.values(filters).some(Boolean);

  const bulk = useMutation({
    mutationFn: async (isActive: boolean) => {
      const targets = chosen.filter((b) => b.isActive !== isActive);
      const results = await Promise.allSettled(
        targets.map((b) => api<ProductMutationResponse>(`/admin/products/${b.id}`, { method: "PATCH", body: { isActive } })),
      );
      const done = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
      // The shop shows the change on its next request; a failed revalidation only delays it (cache minutes).
      for (const r of done) await revalidateCatalog({ productSlug: r.revalidate.productSlug }).catch(() => undefined);
      return { done: done.length, failed: targets.filter((_, i) => results[i].status === "rejected") };
    },
    onMutate: () => setFailed([]),
    onSuccess: ({ done, failed }, isActive) => {
      toast(failed.length ? t("bulkPartial", { done, failed: failed.length }) : t(isActive ? "bulkActivated" : "bulkDeactivated", { count: done }));
      setSelected(new Set(failed.map((b) => b.id))); // what failed stays selected, to try again (as on Orders)
      setFailed(failed.map((b) => b.title));
      setConfirming(false);
      void qc.invalidateQueries({ queryKey: ["admin-products"] });
      void qc.invalidateQueries({ queryKey: ["admin-product"] });
    },
    onError: () => toast(te("generic")),
  });

  const setFilter = (k: keyof typeof NO_FILTERS) => (v: string) => {
    setFilters((f) => ({ ...f, [k]: v }));
    reset();
  };
  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  // Bulk actions only ever apply to rows on screen; while a new page/search loads, the old rows cannot be selected.
  const chosen = items.filter((b) => selected.has(b.id));
  const loadingRows = list.isPlaceholderData;
  const allSelected = items.length > 0 && chosen.length === items.length;

  const addButton = (
    <Button asChild>
      <Link href="/admin/products/new">{t("add")}</Link>
    </Button>
  );

  return (
    <>
      <PageHeader title={t("title")} description={t("description")} action={addButton} />
      <div className="overflow-hidden rounded-lg border border-border bg-background">
        <ViewTabs
          label={t("views")}
          value={view}
          onChange={(v) => {
            setView(v);
            reset();
          }}
          tabs={VIEWS.map((v, i) => ({ value: v, label: t(`view.${v}`), count: counts[i].data }))}
        />
        <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
          <SearchBox value={search} onChange={setSearch} label={t("search")} placeholder={t("searchPlaceholder")} />
          <FilterChip
            label={tc("category")}
            allLabel={t("allCategories")}
            value={filters.category}
            onChange={setFilter("category")}
            options={categoryOptions(categories.data ?? [], locale)}
          />
          <FilterChip
            label={tc("format")}
            allLabel={t("allFormats")}
            value={filters.format}
            onChange={setFilter("format")}
            options={BOOK_FORMATS.map((f) => ({ value: f, label: tc(`formats.${f}`) }))}
          />
          <FilterChip
            label={tc("language")}
            allLabel={t("allLanguages")}
            value={filters.language}
            onChange={setFilter("language")}
            options={LANGUAGES.map((l) => ({ value: l, label: languageName(l, locale) }))}
          />
          <FilterChip
            label={tc("availability")}
            allLabel={t("anyStock")}
            value={filters.inStock}
            onChange={setFilter("inStock")}
            options={[{ value: "true", label: tc("inStockOnly") }]}
          />
          {Object.values(filters).some(Boolean) && (
            <Button
              variant="link"
              size="sm"
              onClick={() => {
                setFilters(NO_FILTERS);
                reset();
              }}
            >
              {t("clearFilters")}
            </Button>
          )}
        </div>

        {failed.length > 0 && (
          <div role="alert" className="border-b border-border bg-danger/5 px-4 py-3 text-danger">
            <p className="font-medium">{t("bulkFailed", { count: failed.length })}</p>
            <ul className="mt-1 list-inside list-disc">
              {failed.map((title, i) => (
                <li key={i}>{title}</li>
              ))}
            </ul>
          </div>
        )}
        {list.isPending ? (
          <RowsPlaceholder label={t("loading")} />
        ) : list.isError ? (
          <LoadError error={list.error} onRetry={list.refetch} />
        ) : items.length === 0 ? (
          filtered || view !== "all" ? (
            <EmptyState
              icon={BookOpen}
              text={t("noMatch")}
              action={
                <Button
                  variant="secondary"
                  onClick={() => {
                    setSearch("");
                    setQ("");
                    setFilters(NO_FILTERS);
                    setView("all");
                    reset();
                  }}
                >
                  {t("showAll")}
                </Button>
              }
            />
          ) : (
            <EmptyState
              icon={BookOpen}
              text={t("empty")}
              action={
                <Button asChild variant="secondary">
                  <Link href="/admin/products/new">{t("add")}</Link>
                </Button>
              }
            />
          )
        ) : (
          <>
            {chosen.length > 0 && (
              <SelectionBar count={chosen.length} onClear={() => setSelected(new Set())}>
                <Button variant="outline" size="sm" disabled={bulk.isPending} onClick={() => bulk.mutate(true)}>
                  {t("activate")}
                </Button>
                <Button variant="outline" size="sm" disabled={bulk.isPending} onClick={() => setConfirming(true)}>
                  {t("deactivate")}
                </Button>
              </SelectionBar>
            )}
            <div className="relative overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-border bg-muted text-muted-foreground">
                  <tr>
                    <th className="h-10 w-10 px-4">
                      <input
                        type="checkbox"
                        aria-label={t("selectAll")}
                        checked={allSelected}
                        disabled={loadingRows}
                        onChange={() => setSelected(allSelected ? new Set() : new Set(items.map((b) => b.id)))}
                        className="size-4 accent-black"
                      />
                    </th>
                    <th className="h-10 px-2 font-medium">
                      <span className="sr-only">{t("cover")}</span>
                    </th>
                    <th className="h-10 px-4 font-medium">{t("book")}</th>
                    <th className="hidden h-10 px-4 font-medium xl:table-cell">{tc("category")}</th>
                    <th className="hidden h-10 px-4 font-medium xl:table-cell">{t("editions")}</th>
                    <th className="h-10 px-4 font-medium">{t("price")}</th>
                    <th className="h-10 px-4 font-medium">{t("stock")}</th>
                    <th className="h-10 px-4 font-medium">{t("status")}</th>
                  </tr>
                </thead>
                <tbody className={list.isPlaceholderData ? "opacity-60" : undefined}>
                  {items.map((b) => (
                    <BookRow
                      key={b.id}
                      book={b}
                      category={catById.get(b.categoryId)}
                      selected={selected.has(b.id)}
                      disabled={loadingRows}
                      onToggle={() => toggle(b.id)}
                      onOpen={() => router.push(`/admin/products/${b.id}`)}
                    />
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination
              page={page}
              pageSize={PAGE_SIZE}
              total={list.data?.total ?? 0}
              onPage={(p) => {
                setPage(p);
                setSelected(new Set());
              }}
            />
          </>
        )}
      </div>

      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t("confirmBulkDeactivate", { count: chosen.length })}
        consequence={t("deactivateConsequence", { count: chosen.length })}
        confirmLabel={t("deactivate")}
        pending={bulk.isPending}
        onConfirm={() => bulk.mutate(false)}
      />
    </>
  );
}

function BookRow({
  book: b,
  category,
  selected: checked,
  disabled,
  onToggle,
  onOpen,
}: {
  book: CatalogProduct;
  category?: { nameFr: string; nameEn: string };
  selected: boolean;
  disabled: boolean;
  onToggle: () => void;
  onOpen: () => void;
}) {
  const t = useTranslations("adminBooks");
  const tc = useTranslations("catalog");
  const locale = useLocale();
  const active = b.variants.filter((v) => v.isActive);
  const stock = bookStock(active);
  const available = active.reduce((n, v) => n + Math.max(0, v.stockAvailable), 0);
  const price = cardPrice({ priceXaf: b.priceXaf, variants: active.length ? active : b.variants });
  return (
    <tr
      onClick={(e) => !(e.target as HTMLElement).closest("input,a,button") && onOpen()}
      className="h-12 cursor-pointer border-b border-border last:border-0 hover:bg-muted/60"
    >
      <td className="px-4">
        <input type="checkbox" aria-label={t("select", { title: b.title })} checked={checked} disabled={disabled} onChange={onToggle} className="size-4 accent-black" />
      </td>
      <td className="w-12 px-2 py-1">
        <BookCover src={b.imageUrls[0]} alt="" sizes="40px" className="w-10" />
      </td>
      <td className="min-w-44 px-4 py-2">
        <Link href={`/admin/products/${b.id}`} className="line-clamp-2 font-medium hover:underline">
          {b.title}
        </Link>
        <p className="line-clamp-1 text-muted-foreground">{b.authors.join(", ")}</p>
      </td>
      <td className="hidden px-4 xl:table-cell">{category ? categoryName(category, locale) : "—"}</td>
      <td className="hidden px-4 xl:table-cell">
        <span className="text-muted-foreground">
          {b.variants.map((v) => `${v.language.toUpperCase()} · ${tc(`formats.${v.format}`)}`).join(", ")}
        </span>
      </td>
      <td className="px-4 whitespace-nowrap">{price.from ? tc("from", { price: formatXaf(price.amount) }) : formatXaf(price.amount)}</td>
      <td className="px-4">
        <Badge tone={STOCK_TONE[stock.kind]}>{t(`stockBadge.${stock.kind}`, { count: available })}</Badge>
      </td>
      <td className="px-4">
        <Badge tone={b.isActive ? "success" : "neutral"}>{t(b.isActive ? "active" : "inactive")}</Badge>
      </td>
    </tr>
  );
}
