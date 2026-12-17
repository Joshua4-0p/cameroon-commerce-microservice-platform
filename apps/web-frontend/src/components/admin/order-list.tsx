"use client";

import type { AdminOrderPage, AdminOrderView } from "@repo/contracts";
import type { Role, StaffOrderTarget } from "@repo/contracts/constants";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ShoppingCart } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { lazy, Suspense, useEffect, useState } from "react";
import { OrderBadges } from "@/components/admin/order-badges";
import { FilterChip, Pagination, SearchBox, SelectionBar, ViewTabs } from "@/components/admin/index-table";
import { EmptyState, PageHeader } from "@/components/admin/page-header";
import { toast } from "@/components/admin/toast";
import { Button } from "@/components/ui/button";
import {
  ADMIN_PAGE_SIZE,
  bulkNext,
  canFulfil,
  NO_ORDER_FILTERS,
  ORDER_TABS,
  orderActions,
  ORDERS_KEY,
  type OrderFilters,
  orderSearch,
  TODO_KEY,
  viewTotal,
} from "@/lib/admin-orders";
import { ApiRequestError, api } from "@/lib/api";
import { formatXaf } from "@/lib/format";
import { loadLocations, locName, REGIONS } from "@/lib/locations";
import { copies, formatDate, formatDateTime } from "@/lib/orders";
import { formatPhone, phoneDigits } from "@/lib/phone";

// Radix AlertDialog: fetched on the first bulk action, not with the list (U1).
const ConfirmDialog = lazy(() => import("@/components/admin/details").then((m) => ({ default: m.ConfirmDialog })));
/** Bulk status changes run this many at once (each is a guarded transaction in order-service). */
const BULK_BATCH = 5;

const dateInput =
  "h-9 rounded-full border border-input bg-background px-3 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring data-[set=true]:border-black data-[set=true]:bg-muted";

/**
 * Orders (§11.6 index shape, F09): saved-view tabs with counts, search (order number, phone, name), filter chips
 * (date, region), 50 rows per page (cursor). The filters live in the URL, so Back from an order returns to the same list.
 * Fulfilment roles get checkboxes and one bulk action: the next step shared by every selected order (R3).
 */
export function OrderList({ initial, role }: { initial: OrderFilters; role: Role }) {
  const t = useTranslations("adminOrders");
  const te = useTranslations("errors");
  const locale = useLocale();
  const router = useRouter();
  const qc = useQueryClient();
  const [f, setF] = useState(initial);
  const [search, setSearch] = useState(initial.q);
  // cursors[i] = the cursor of page i + 1 (page 1 has none)
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const page = cursors.length;
  // the selection is per page: any new list clears it
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [failures, setFailures] = useState<{ number: string; why: string }[]>([]);
  const select = (ids: Set<string>) => {
    setSelected(ids);
    setFailures([]);
  };
  const set = (patch: Partial<OrderFilters>) => {
    setF((old) => ({ ...old, ...patch }));
    setCursors([undefined]);
    select(new Set());
  };

  useEffect(() => {
    const id = setTimeout(() => {
      const q = search.trim();
      if (q === f.q) return;
      setF((old) => ({ ...old, q }));
      setCursors([undefined]);
      select(new Set());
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

  const bulkable = canFulfil(role);
  const actionable = items.filter((o) => orderActions(o.status, role).next);
  const chosen = items.filter((o) => selected.has(o.id));
  const target = bulkNext(
    chosen.map((o) => o.status),
    role,
  );
  const allSelected = actionable.length > 0 && actionable.every((o) => selected.has(o.id));
  const why = (e: unknown) =>
    !(e instanceof ApiRequestError) ? te("network") : e.status === 409 ? t("bulkChanged") : e.status === 403 ? te("forbidden") : te("generic");
  // Each order goes through the same guarded transition as its page (expectedStatus = the status on screen).
  const bulk = useMutation({
    retry: false,
    mutationFn: async ({ to, orders }: { to: StaffOrderTarget; orders: AdminOrderView[] }) => {
      const failed: { id: string; number: string; why: string }[] = [];
      for (let i = 0; i < orders.length; i += BULK_BATCH) {
        const batch = orders.slice(i, i + BULK_BATCH);
        const results = await Promise.allSettled(
          batch.map((o) => api(`/admin/orders/${o.id}/status`, { method: "PATCH", body: { status: to, expectedStatus: o.status } })),
        );
        results.forEach((r, j) => r.status === "rejected" && failed.push({ id: batch[j].id, number: batch[j].number, why: why(r.reason) }));
      }
      return { done: orders.length - failed.length, failed };
    },
    onSuccess: ({ done, failed }, { to }) => {
      setConfirming(false);
      setSelected(new Set(failed.map((x) => x.id))); // what failed stays selected, to retry once checked
      setFailures(failed);
      if (done) toast(t(`bulkDone.${to}`, { count: done }));
      void qc.invalidateQueries({ queryKey: ORDERS_KEY });
      void qc.invalidateQueries({ queryKey: TODO_KEY });
    },
  });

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
            {chosen.length > 0 && (
              <SelectionBar count={chosen.length} onClear={() => select(new Set())}>
                {target ? (
                  <Button variant="outline" size="sm" disabled={bulk.isPending} onClick={() => setConfirming(true)}>
                    {t(`next.${target}`)}
                  </Button>
                ) : (
                  <span className="text-muted-foreground">{t("bulkMixed")}</span>
                )}
              </SelectionBar>
            )}
            {failures.length > 0 && (
              <div role="alert" className="border-b border-border bg-danger/5 px-4 py-3 text-danger">
                <p className="font-medium">{t("bulkFailed", { count: failures.length })}</p>
                <ul className="mt-1 list-inside list-disc">
                  {failures.map((x) => (
                    <li key={x.number}>{t("bulkFailedItem", { number: x.number, reason: x.why })}</li>
                  ))}
                </ul>
              </div>
            )}
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-border bg-muted text-muted-foreground">
                  <tr>
                    {bulkable && (
                      <th className="h-10 w-10 pl-4">
                        <input
                          type="checkbox"
                          aria-label={t("selectAll")}
                          checked={allSelected}
                          disabled={list.isPlaceholderData || actionable.length === 0 || bulk.isPending}
                          onChange={() => select(allSelected ? new Set() : new Set(actionable.map((o) => o.id)))}
                          className="size-4 accent-black"
                        />
                      </th>
                    )}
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
                      onClick={(e) => !(e.target as HTMLElement).closest("a,button,label") && router.push(`/admin/orders/${o.id}`)}
                      className="h-12 cursor-pointer border-b border-border last:border-0 hover:bg-muted/60"
                    >
                      {bulkable && (
                        <td className="w-10 pl-4">
                          <label className="flex h-12 items-center">
                            <input
                              type="checkbox"
                              aria-label={t("select", { number: o.number })}
                              checked={selected.has(o.id)}
                              disabled={list.isPlaceholderData || !orderActions(o.status, role).next || bulk.isPending}
                              onChange={() => {
                                const n = new Set(selected);
                                if (!n.delete(o.id)) n.add(o.id);
                                select(n);
                              }}
                              className="size-4 accent-black"
                            />
                          </label>
                        </td>
                      )}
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
              onPage={(p) => {
                setCursors((c) => (p < c.length ? c.slice(0, p) : [...c, list.data?.nextCursor]));
                select(new Set());
              }}
            />
          </>
        )}
      </div>

      {confirming && target && (
        <Suspense fallback={null}>
          <ConfirmDialog
            open
            onOpenChange={(o) => !o && !bulk.isPending && setConfirming(false)}
            title={t(`bulkConfirm.${target}`, { count: chosen.length })}
            consequence={t("bulkConsequence")}
            confirmLabel={bulk.isPending ? t("saving") : t(`next.${target}`)}
            pending={bulk.isPending}
            onConfirm={() => bulk.mutate({ to: target, orders: chosen })}
          />
        </Suspense>
      )}
    </>
  );
}
