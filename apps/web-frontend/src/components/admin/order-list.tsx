"use client";

import type { AdminOrderPage } from "@repo/contracts";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ShoppingCart } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { OrderBadges } from "@/components/admin/order-badges";
import { FilterChip, Pagination, SearchBox, ViewTabs } from "@/components/admin/index-table";
import { EmptyState, PageHeader } from "@/components/admin/page-header";
import { Button } from "@/components/ui/button";
import { ADMIN_PAGE_SIZE, NO_ORDER_FILTERS, ORDER_TABS, ORDERS_KEY, type OrderFilters, orderSearch, viewTotal } from "@/lib/admin-orders";
import { api } from "@/lib/api";
import { formatXaf } from "@/lib/format";
import { loadLocations, locName, REGIONS } from "@/lib/locations";
import { copies, formatDate, formatDateTime } from "@/lib/orders";
import { formatPhone, phoneDigits } from "@/lib/phone";

const dateInput =
  "h-9 rounded-full border border-input bg-background px-3 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring data-[set=true]:border-black data-[set=true]:bg-muted";

/**
 * Orders (§11.6 index shape, F09): saved-view tabs with counts, search (order number, phone, name), filter chips
 * (date, region), 50 rows per page (cursor). The filters live in the URL, so Back from an order returns to the same list.
 */
export function OrderList({ initial }: { initial: OrderFilters }) {
  const t = useTranslations("adminOrders");
  const te = useTranslations("errors");
  const locale = useLocale();
  const router = useRouter();
  const [f, setF] = useState(initial);
  const [search, setSearch] = useState(initial.q);
  // cursors[i] = the cursor of page i + 1 (page 1 has none)
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const page = cursors.length;
  const set = (patch: Partial<OrderFilters>) => {
    setF((old) => ({ ...old, ...patch }));
    setCursors([undefined]);
  };

  useEffect(() => {
    const id = setTimeout(() => {
      const q = search.trim();
      if (q === f.q) return;
      setF((old) => ({ ...old, q }));
      setCursors([undefined]);
    }, 300);
    return () => clearTimeout(id);
  }, [search, f.q]);
  useEffect(() => {
    const qs = orderSearch(f);
    window.history.replaceState(window.history.state, "", `/admin/orders${qs ? `?${qs}` : ""}`);
  }, [f]);

  const list = useQuery({
    queryKey: [...ORDERS_KEY, "list", orderSearch(f), cursors.at(-1)],
    queryFn: () => api<AdminOrderPage>(`/admin/orders?${orderSearch(f, { cursor: cursors.at(-1), limit: ADMIN_PAGE_SIZE })}`),
    placeholderData: keepPreviousData,
  });
  const regions = useQuery({ queryKey: ["regions"], queryFn: () => loadLocations(REGIONS), staleTime: Infinity });
  const counts = list.data?.counts;
  const items = list.data?.items ?? [];
  const filtered = orderSearch({ ...f, view: "all" }) !== "";

  return (
    <>
      <PageHeader title={t("title")} description={t("description")} />
      <div className="overflow-hidden rounded-lg border border-border bg-background">
        <ViewTabs
          label={t("views")}
          value={f.view}
          onChange={(view) => set({ view })}
          tabs={ORDER_TABS.map((v) => ({ value: v, label: t(`view.${v}`), count: counts && viewTotal(counts, v) }))}
        />
        <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
          <SearchBox value={search} onChange={setSearch} label={t("search")} placeholder={t("searchPlaceholder")} />
          <label className="flex items-center gap-1.5">
            <span className="text-muted-foreground">{t("from")}</span>
            <input type="date" value={f.from} max={f.to || undefined} data-set={!!f.from} onChange={(e) => set({ from: e.target.value })} className={dateInput} />
          </label>
          <label className="flex items-center gap-1.5">
            <span className="text-muted-foreground">{t("to")}</span>
            <input type="date" value={f.to} min={f.from || undefined} data-set={!!f.to} onChange={(e) => set({ to: e.target.value })} className={dateInput} />
          </label>
          <FilterChip
            label={t("region")}
            value={f.region}
            onChange={(region) => set({ region })}
            allLabel={t("anyRegion")}
            options={(regions.data ?? []).map((r) => ({ value: r.name, label: locName(r, locale) }))}
          />
          {f.customerId && (
            <button type="button" onClick={() => set({ customerId: "" })} className="h-9 rounded-full border border-black bg-muted px-3 font-medium">
              {t("oneCustomer")} <span aria-hidden>×</span>
            </button>
          )}
        </div>

        {list.isPending ? (
          <p role="status" className="p-6 text-muted-foreground">
            {t("loading")}
          </p>
        ) : list.isError ? (
          <p role="alert" className="p-6 text-danger">
            {te("generic")}
          </p>
        ) : items.length === 0 ? (
          filtered || f.view !== "all" ? (
            <EmptyState
              icon={ShoppingCart}
              text={t("noMatch")}
              action={
                <Button
                  variant="secondary"
                  onClick={() => {
                    setSearch("");
                    set(NO_ORDER_FILTERS);
                  }}
                >
                  {t("showAll")}
                </Button>
              }
            />
          ) : (
            <EmptyState
              icon={ShoppingCart}
              text={t("empty")}
              action={
                <Button asChild variant="secondary">
                  <Link href="/">{t("openShop")}</Link>
                </Button>
              }
            />
          )
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-border bg-muted text-muted-foreground">
                  <tr>
                    <th className="h-10 px-4 font-medium">{t("order")}</th>
                    <th className="hidden h-10 px-3 font-medium md:table-cell">{t("date")}</th>
                    <th className="h-10 px-3 font-medium">{t("customer")}</th>
                    <th className="hidden h-10 px-3 font-medium xl:table-cell">{t("deliverTo")}</th>
                    <th className="h-10 px-3 text-right font-medium">{t("total")}</th>
                    <th className="hidden h-10 px-3 font-medium sm:table-cell">{t("status")}</th>
                    <th className="hidden h-10 px-4 text-right font-medium lg:table-cell">{t("items")}</th>
                  </tr>
                </thead>
                <tbody className={list.isPlaceholderData ? "opacity-60" : undefined}>
                  {items.map((o) => (
                    <tr
                      key={o.id}
                      onClick={(e) => !(e.target as HTMLElement).closest("a,button") && router.push(`/admin/orders/${o.id}`)}
                      className="h-12 cursor-pointer border-b border-border last:border-0 hover:bg-muted/60"
                    >
                      <td className="px-4 py-2">
                        <Link href={`/admin/orders/${o.id}`} className="font-medium whitespace-nowrap hover:underline">
                          {o.number}
                        </Link>
                        <p className="text-xs text-muted-foreground md:hidden">{formatDate(o.createdAt, locale)}</p>
                      </td>
                      <td className="hidden px-3 whitespace-nowrap text-muted-foreground md:table-cell">{formatDateTime(o.createdAt, locale)}</td>
                      <td className="px-3 py-2">
                        <p className="line-clamp-1">{o.address.recipientName}</p>
                        <p className="text-muted-foreground tabular-nums whitespace-nowrap">{formatPhone(phoneDigits(o.address.recipientPhone))}</p>
                      </td>
                      <td className="hidden px-3 xl:table-cell">
                        {o.address.city}, {o.address.region}
                      </td>
                      <td className="px-3 text-right whitespace-nowrap tabular-nums">
                        {formatXaf(o.totalXaf)}
                        <OrderBadges order={o} className="mt-1 flex flex-wrap justify-end gap-1 sm:hidden" />
                      </td>
                      <td className="hidden px-3 sm:table-cell">
                        <OrderBadges order={o} />
                      </td>
                      <td className="hidden px-4 text-right text-muted-foreground lg:table-cell">{t("copies", { count: copies(o) })}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination
              page={page}
              pageSize={ADMIN_PAGE_SIZE}
              // the counts honour every filter but the tab; a page past the last answer never shows a "next"
              total={list.data?.nextCursor ? Math.max(counts ? viewTotal(counts, f.view) : 0, page * ADMIN_PAGE_SIZE + 1) : (page - 1) * ADMIN_PAGE_SIZE + items.length}
              onPage={(p) => setCursors((c) => (p < c.length ? c.slice(0, p) : [...c, list.data?.nextCursor]))}
            />
          </>
        )}
      </div>
    </>
  );
}
