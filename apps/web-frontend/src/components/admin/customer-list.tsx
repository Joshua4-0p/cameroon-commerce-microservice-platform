"use client";

import type { CustomerPageResponse } from "@repo/contracts";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Users } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { FilterChip, Pagination, SearchBox, ViewTabs } from "@/components/admin/index-table";
import { EmptyState, PageHeader } from "@/components/admin/page-header";
import { Button } from "@/components/ui/button";
import { ADMIN_PAGE_SIZE, type CustomerFilters, CUSTOMER_TABS, customerSearch } from "@/lib/admin-orders";
import { api } from "@/lib/api";
import { formatXaf } from "@/lib/format";
import { formatDate } from "@/lib/orders";
import { formatPhone, phoneDigits } from "@/lib/phone";

/**
 * Customers (§11.6 index shape, F33): tabs All customers · Buyers · Never ordered with counts, search (name, phone,
 * email), 50 rows per page; Buyers can be sorted by total spent or last order. Stats = paid orders. Filters in the URL.
 */
export function CustomerList({ initial }: { initial: CustomerFilters }) {
  const t = useTranslations("adminCustomers");
  const te = useTranslations("errors");
  const locale = useLocale();
  const router = useRouter();
  const [f, setF] = useState(initial);
  const [search, setSearch] = useState(initial.q);
  const set = (patch: Partial<CustomerFilters>) => setF((old) => ({ ...old, page: 1, ...patch }));

  useEffect(() => {
    const id = setTimeout(() => {
      const q = search.trim();
      if (q !== f.q) setF((old) => ({ ...old, q, page: 1 }));
    }, 300);
    return () => clearTimeout(id);
  }, [search, f.q]);
  useEffect(() => {
    const qs = customerSearch(f);
    window.history.replaceState(window.history.state, "", `/admin/customers${qs ? `?${qs}` : ""}`);
  }, [f]);

  const list = useQuery({
    queryKey: ["admin-customers", customerSearch(f)],
    queryFn: () => api<CustomerPageResponse>(`/admin/customers?${customerSearch(f, ADMIN_PAGE_SIZE)}`),
    placeholderData: keepPreviousData,
  });
  const items = list.data?.items ?? [];
  const counts = list.data?.counts;
  const n = new Intl.NumberFormat(locale).format;

  return (
    <>
      <PageHeader title={t("title")} description={t("description")} />
      <div className="overflow-hidden rounded-lg border border-border bg-background">
        <ViewTabs label={t("views")} value={f.view} onChange={(view) => set({ view })} tabs={CUSTOMER_TABS.map((v) => ({ value: v, label: t(`view.${v}`), count: counts?.[v] }))} />
        <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
          <SearchBox value={search} onChange={setSearch} label={t("search")} placeholder={t("searchPlaceholder")} />
          {f.view === "buyers" && !f.q && (
            <FilterChip
              label={t("sort")}
              value={f.sort === "recent" ? "recent" : ""}
              onChange={(v) => set({ sort: v === "recent" ? "recent" : "spent" })}
              allLabel={t("sortSpent")}
              options={[{ value: "recent", label: t("sortRecent") }]}
            />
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
          <EmptyState
            icon={Users}
            text={f.q || f.view !== "all" ? t("noMatch") : t("empty")}
            action={
              (f.q || f.view !== "all") && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setSearch("");
                    set({ view: "all", q: "" });
                  }}
                >
                  {t("showAll")}
                </Button>
              )
            }
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-border bg-muted text-muted-foreground">
                  <tr>
                    <th className="h-10 px-4 font-medium">{t("name")}</th>
                    <th className="hidden h-10 px-3 font-medium sm:table-cell">{t("phone")}</th>
                    <th className="h-10 px-3 text-right font-medium">{t("orders")}</th>
                    <th className="h-10 px-3 text-right font-medium">{t("spent")}</th>
                    <th className="hidden h-10 px-3 font-medium md:table-cell">{t("lastOrder")}</th>
                    <th className="hidden h-10 px-4 font-medium lg:table-cell">{t("signedUp")}</th>
                  </tr>
                </thead>
                <tbody className={list.isPlaceholderData ? "opacity-60" : undefined}>
                  {items.map((c) => (
                    <tr
                      key={c.id}
                      onClick={(e) => !(e.target as HTMLElement).closest("a,button") && router.push(`/admin/customers/${c.id}`)}
                      className="h-12 cursor-pointer border-b border-border last:border-0 hover:bg-muted/60"
                    >
                      <td className="px-4 py-2">
                        <Link href={`/admin/customers/${c.id}`} className="font-medium hover:underline">
                          {c.fullName}
                        </Link>
                        {!c.isActive && <span className="ml-2 text-xs text-muted-foreground">{t("inactive")}</span>}
                        {c.email && <p className="hidden break-all text-muted-foreground md:block">{c.email}</p>}
                        <p className="text-muted-foreground tabular-nums sm:hidden">{formatPhone(phoneDigits(c.phone))}</p>
                      </td>
                      <td className="hidden px-3 whitespace-nowrap tabular-nums sm:table-cell">{formatPhone(phoneDigits(c.phone))}</td>
                      <td className="px-3 text-right tabular-nums">{n(c.ordersCount)}</td>
                      <td className="px-3 text-right whitespace-nowrap tabular-nums">{formatXaf(c.totalSpentXaf)}</td>
                      <td className="hidden px-3 whitespace-nowrap text-muted-foreground md:table-cell">{c.lastOrderAt ? formatDate(c.lastOrderAt, locale) : "—"}</td>
                      <td className="hidden px-4 whitespace-nowrap text-muted-foreground lg:table-cell">{formatDate(c.createdAt, locale)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination page={f.page} pageSize={ADMIN_PAGE_SIZE} total={list.data?.total ?? 0} onPage={(page) => setF((old) => ({ ...old, page }))} />
          </>
        )}
      </div>
    </>
  );
}
