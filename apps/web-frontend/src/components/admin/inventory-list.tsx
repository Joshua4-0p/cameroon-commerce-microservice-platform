"use client";

import type { InventoryPageResponse, InventoryRow, StaffListResponse, StockAdjustmentResponse, StockMovementPageResponse } from "@repo/contracts";
import { STOCK_ADJUST_REASONS, type StockAdjustReason } from "@repo/contracts/constants";
import { keepPreviousData, type QueryClient, useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { History, PackageOpen } from "lucide-react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useId, useState } from "react";
import { Badge, STOCK_TONE } from "@/components/admin/details";
import { Pagination, SearchBox, ViewTabs } from "@/components/admin/index-table";
import { EmptyState, PageHeader } from "@/components/admin/page-header";
import { toast } from "@/components/admin/toast";
import { Field, FormError, fieldAria } from "@/components/form-field";
import { useUser } from "@/components/session-provider";
import { BookCover } from "@/components/shop/book-cover";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetClose, SheetContent } from "@/components/ui/sheet";
import { ApiRequestError, api } from "@/lib/api";
import { revalidateCatalog } from "@/lib/catalog-actions";
import { type AdjustForm, type AdjustPlan, planAdjust, withStock } from "@/lib/inventory";
import { cn } from "@/lib/utils";

type View = "all" | "low" | "out";
const VIEWS: View[] = ["all", "low", "out"];
const PAGE_SIZE = 50;
const KEY = ["admin-inventory"];
const LIST = [...KEY, "list"];
const control =
  "w-full rounded-md border border-input bg-background px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40 aria-invalid:border-destructive";

const path = (view: View, q: string, page: number, pageSize: number) => {
  const qs = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  if (view !== "all") qs.set("status", view);
  if (q) qs.set("q", q);
  return `/admin/inventory?${qs}`;
};

/** Inventory (§11.6 index shape): one row per edition, saved views All / Low stock / Out of stock, 50 rows. */
export function InventoryList({ initialQ }: { initialQ: string }) {
  const t = useTranslations("adminInventory");
  const te = useTranslations("errors");
  const [view, setView] = useState<View>("all");
  const [search, setSearch] = useState(initialQ);
  const [q, setQ] = useState(initialQ.trim());
  const [page, setPage] = useState(1);
  const [restocking, setRestocking] = useState<string | null>(null);
  const [adjusting, setAdjusting] = useState<InventoryRow | null>(null);
  const [history, setHistory] = useState<InventoryRow | null>(null);

  useEffect(() => {
    const id = setTimeout(() => {
      if (search.trim() === q) return;
      setQ(search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(id);
  }, [search, q]);

  const list = useQuery({
    queryKey: [...LIST, view, q, page],
    queryFn: () => api<InventoryPageResponse>(path(view, q, page, PAGE_SIZE)),
    placeholderData: keepPreviousData,
  });
  const counts = useQueries({
    queries: VIEWS.map((v) => ({
      queryKey: [...KEY, "count", v, q],
      queryFn: () => api<InventoryPageResponse>(path(v, q, 1, 1)).then((p) => p.total),
    })),
  });
  const items = list.data?.items ?? [];
  // Dialogs follow the row's latest numbers while it is on screen.
  const live = (r: InventoryRow | null) => r && (items.find((i) => i.variantId === r.variantId) ?? r);

  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("description")}
        action={
          <Button asChild>
            <Link href="/admin/imports">{t("importBooks")}</Link>
          </Button>
        }
      />
      <div className="overflow-hidden rounded-lg border border-border bg-background">
        <ViewTabs
          label={t("views")}
          value={view}
          onChange={(v) => {
            setView(v);
            setPage(1);
          }}
          tabs={VIEWS.map((v, i) => ({ value: v, label: t(`view.${v}`), count: counts[i].data }))}
        />
        <div className="border-b border-border p-3">
          <SearchBox value={search} onChange={setSearch} label={t("search")} placeholder={t("searchPlaceholder")} />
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
          q || view !== "all" ? (
            <EmptyState
              icon={PackageOpen}
              text={t("noMatch")}
              action={
                <Button
                  variant="secondary"
                  onClick={() => {
                    setSearch("");
                    setQ("");
                    setView("all");
                    setPage(1);
                  }}
                >
                  {t("showAll")}
                </Button>
              }
            />
          ) : (
            <EmptyState
              icon={PackageOpen}
              text={t("empty")}
              action={
                <Button asChild variant="secondary">
                  <Link href="/admin/products/new">{t("addBook")}</Link>
                </Button>
              }
            />
          )
        ) : (
          <>
            <div className="relative overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-border bg-muted text-muted-foreground">
                  <tr>
                    <th className="hidden h-10 w-14 pl-4 xl:table-cell">
                      <span className="sr-only">{t("cover")}</span>
                    </th>
                    <th className="h-10 px-4 font-medium">{t("book")}</th>
                    <th className="hidden h-10 px-3 text-right font-medium lg:table-cell">{t("onHand")}</th>
                    <th className="hidden h-10 px-3 text-right font-medium lg:table-cell">{t("reserved")}</th>
                    <th className="hidden h-10 px-3 text-right font-medium lg:table-cell">{t("available")}</th>
                    <th className="hidden h-10 px-3 text-right font-medium xl:table-cell">{t("threshold")}</th>
                    <th className="hidden h-10 px-3 font-medium lg:table-cell">{t("stock")}</th>
                    <th className="h-10 px-4">
                      <span className="sr-only">{t("actions")}</span>
                    </th>
                  </tr>
                </thead>
                <tbody className={list.isPlaceholderData ? "opacity-60" : undefined}>
                  {items.map((r) => (
                    <StockRow
                      key={r.variantId}
                      row={r}
                      restocking={restocking === r.variantId}
                      onRestock={() => setRestocking(restocking === r.variantId ? null : r.variantId)}
                      onAdjust={() => setAdjusting(r)}
                      onHistory={() => setHistory(r)}
                      onRestockClose={() => setRestocking(null)}
                    />
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination page={page} pageSize={PAGE_SIZE} total={list.data?.total ?? 0} onPage={setPage} />
          </>
        )}
      </div>

      <Sheet open={!!adjusting} onOpenChange={(o) => !o && setAdjusting(null)}>
        {adjusting && <AdjustDialog key={adjusting.variantId} row={live(adjusting)!} onDone={() => setAdjusting(null)} />}
      </Sheet>
      <Sheet open={!!history} onOpenChange={(o) => !o && setHistory(null)}>
        {history && <MovementsDrawer key={history.variantId} row={live(history)!} />}
      </Sheet>
    </>
  );
}

function useEdition() {
  const tc = useTranslations("catalog");
  return (r: Pick<InventoryRow, "language" | "format">) => `${r.language.toUpperCase()} · ${tc(`formats.${r.format}`)}`;
}

function StockRow({
  row: r,
  restocking,
  onRestock,
  onRestockClose,
  onAdjust,
  onHistory,
}: {
  row: InventoryRow;
  restocking: boolean;
  onRestock: () => void;
  onRestockClose: () => void;
  onAdjust: () => void;
  onHistory: () => void;
}) {
  const t = useTranslations("adminInventory");
  const edition = useEdition();
  const name = `${r.title} (${edition(r)})`;
  const badge = <Badge tone={STOCK_TONE[r.status]}>{t(`badge.${r.status}`)}</Badge>;
  return (
    <>
      <tr className={cn("border-b border-border", restocking ? "bg-muted/40" : "last:border-0")}>
        <td className="hidden w-14 py-2 pl-4 xl:table-cell">
          <BookCover src={r.imageUrl} alt="" sizes="40px" className="w-10" />
        </td>
        <td className="min-w-40 px-4 py-2">
          <Link href={`/admin/products/${r.productId}`} className="line-clamp-2 font-medium hover:underline">
            {r.title}
          </Link>
          <p className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
            <span>{edition(r)}</span>
            <span className="tabular-nums">{r.isbn13}</span>
            {!(r.isActive && r.productActive) && <Badge tone="neutral">{t("notSold")}</Badge>}
          </p>
          {/* Phone and tablet: the numbers live under the title. */}
          <div className="mt-1 flex flex-wrap items-center gap-2 lg:hidden">
            {badge}
            <span className="text-muted-foreground tabular-nums">
              {t("numbers", { available: r.stockAvailable, onHand: r.stockOnHand, reserved: r.stockReserved, threshold: r.lowStockThreshold })}
            </span>
          </div>
        </td>
        <td className="hidden px-3 text-right tabular-nums lg:table-cell">{r.stockOnHand}</td>
        <td className="hidden px-3 text-right tabular-nums lg:table-cell">{r.stockReserved}</td>
        <td className="hidden px-3 text-right font-medium tabular-nums lg:table-cell">{r.stockAvailable}</td>
        <td className="hidden px-3 text-right tabular-nums xl:table-cell">{r.lowStockThreshold}</td>
        <td className="hidden px-3 lg:table-cell">
          {badge}
          <p className="text-xs text-muted-foreground xl:hidden">{t("alertAt", { count: r.lowStockThreshold })}</p>
        </td>
        <td className="px-4 py-2">
          <div className="flex flex-col items-end gap-1 sm:flex-row sm:items-center sm:justify-end lg:flex-col lg:items-end xl:flex-row xl:items-center">
            <Button size="sm" variant="outline" aria-label={t("restockOf", { name })} aria-expanded={restocking} onClick={onRestock}>
              {t("restock")}
            </Button>
            <Button size="sm" variant="outline" aria-label={t("adjustOf", { name })} onClick={onAdjust}>
              {t("adjust")}
            </Button>
            <Button size="icon" variant="ghost" className="size-9 [&_svg]:size-5" aria-label={t("historyOf", { name })} title={t("history")} onClick={onHistory}>
              <History strokeWidth={1.5} />
            </Button>
          </div>
        </td>
      </tr>
      {restocking && (
        <tr className="border-b border-border bg-muted/40">
          <td colSpan={8} className="px-4 pb-3">
            <RestockForm row={r} onClose={onRestockClose} />
          </td>
        </tr>
      )}
    </>
  );
}

type Planned = Extract<AdjustPlan, { ok: true }>;

const patchRows = (qc: QueryClient, variantId: string, fn: (r: InventoryRow) => InventoryRow) =>
  qc.setQueriesData<InventoryPageResponse>({ queryKey: LIST }, (p) => p && { ...p, items: p.items.map((r) => (r.variantId === variantId ? fn(r) : r)) });

/**
 * POST the adjustment: the row shows the new count at once and rolls back if the service refuses. Never retried
 * (no idempotency key: a retry could add a restock twice); callers disable their button while it is in flight.
 */
function useAdjustStock() {
  const t = useTranslations("adminInventory");
  const qc = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: ({ row, plan }: { row: InventoryRow; plan: Planned }) =>
      api<StockAdjustmentResponse>(`/admin/variants/${row.variantId}/stock`, { method: "POST", body: plan.body }),
    onMutate: async ({ row, plan }) => {
      await qc.cancelQueries({ queryKey: LIST });
      const before = qc.getQueriesData<InventoryPageResponse>({ queryKey: LIST });
      patchRows(qc, row.variantId, (r) => withStock(r, { stockOnHand: plan.onHand }));
      return { before };
    },
    onError: (_e, _v, ctx) => {
      for (const [key, data] of ctx?.before ?? []) qc.setQueryData(key, data);
      void qc.invalidateQueries({ queryKey: KEY }); // e.g. a 409: someone else changed it, show the real numbers
    },
    onSuccess: (res, { row }) => {
      patchRows(qc, row.variantId, (r) => withStock(r, res.variant));
      toast(t("saved", { title: row.title, onHand: res.variant.stockOnHand }));
      // The shop's stock badge; a failed revalidation only delays it by the cache minutes.
      void revalidateCatalog({ productSlug: res.revalidate.productSlug }).catch(() => undefined);
      void qc.invalidateQueries({ queryKey: [...KEY, "count"] });
      void qc.invalidateQueries({ queryKey: ["admin-movements", row.variantId] });
      void qc.invalidateQueries({ queryKey: ["admin-product", row.productId] });
    },
  });
}

function useMessages() {
  const t = useTranslations("adminInventory");
  const te = useTranslations("errors");
  return {
    plan: (p: AdjustPlan, row: Pick<InventoryRow, "stockReserved">) => (p.ok ? undefined : t(`errors.${p.error}`, { reserved: row.stockReserved })),
    server: (e: unknown) =>
      !(e instanceof ApiRequestError)
        ? te("network")
        : e.status === 409
          ? t("errors.conflict")
          : e.status === 404
            ? t("errors.missing")
            : e.status === 403
              ? te("forbidden")
              : te("generic"),
  };
}

/** Inline "Restock": N copies received -> RESTOCK +N. Stays open (with the error next to the field) until it is saved. */
function RestockForm({ row, onClose }: { row: InventoryRow; onClose: () => void }) {
  const t = useTranslations("adminInventory");
  const id = useId();
  const msg = useMessages();
  const adjust = useAdjustStock();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string>();
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (adjust.isPending) return;
    const plan = planAdjust(row, { reason: "RESTOCK", mode: "delta", value, note: "" });
    if (!plan.ok) return setError(msg.plan(plan, row));
    setError(undefined);
    adjust.mutate({ row, plan }, { onSuccess: onClose, onError: (err) => setError(msg.server(err)) });
  };
  return (
    <form onSubmit={submit} onKeyDown={(e) => e.key === "Escape" && onClose()} noValidate className="flex flex-wrap items-center gap-2">
      <label htmlFor={id} className="font-medium">
        {t("copiesToAdd")}
      </label>
      <Input
        {...fieldAria(id, error)}
        autoFocus
        inputMode="numeric"
        autoComplete="off"
        placeholder="0"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        className="h-9 w-24"
      />
      <Button type="submit" size="sm" variant="secondary" disabled={adjust.isPending}>
        {adjust.isPending ? t("saving") : t("addCopies")}
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={onClose}>
        {t("cancel")}
      </Button>
      {error && (
        <p id={`${id}-error`} role="alert" className="basis-full text-sm text-danger">
          {error}
        </p>
      )}
    </form>
  );
}

/** "Adjust stock": reason, copies (or the counted number / a signed change for a correction), note, resulting counts. */
function AdjustDialog({ row, onDone }: { row: InventoryRow; onDone: () => void }) {
  const t = useTranslations("adminInventory");
  const edition = useEdition();
  const id = useId();
  const msg = useMessages();
  const adjust = useAdjustStock();
  const [f, setF] = useState<AdjustForm>({ reason: "RESTOCK", mode: "count", value: "", note: "" });
  const [submitted, setSubmitted] = useState(false);
  const [serverError, setServerError] = useState<string>();
  // While saving, the row already shows the new count (optimistic): plan against the numbers it was sent with.
  const base = adjust.isPending && adjust.variables ? adjust.variables.row : row;
  const plan = planAdjust(base, f);
  const error = submitted || f.value.trim() ? msg.plan(plan, base) : undefined;
  const field = f.reason === "CORRECTION" ? (f.mode === "count" ? "count" : "delta") : f.reason === "DAMAGE" ? "removed" : "added";

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
    if (!plan.ok || adjust.isPending) return;
    setServerError(undefined);
    adjust.mutate({ row: base, plan }, { onSuccess: onDone, onError: (err) => setServerError(msg.server(err)) });
  };

  return (
    <SheetContent side="center" title={t("adjustTitle")} closeLabel={t("close")} className="max-h-[calc(100dvh-32px)] overflow-y-auto">
      <div className="text-sm">
        <p className="font-medium">{row.title}</p>
        <p className="text-muted-foreground">
          {edition(row)} · <span className="tabular-nums">{row.isbn13}</span>
        </p>
        <p className="mt-1 tabular-nums">{t("current", { onHand: base.stockOnHand, reserved: base.stockReserved, available: base.stockAvailable })}</p>
      </div>
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        <Field id={`${id}-reason`} label={t("reason")} help={t(`reasonHelp.${f.reason}`)}>
          <select
            {...fieldAria(`${id}-reason`, undefined, true)}
            value={f.reason}
            onChange={(e) => {
              setSubmitted(false);
              setF({ ...f, reason: e.target.value as StockAdjustReason, value: "" });
            }}
            className={cn(control, "h-11")}
          >
            {STOCK_ADJUST_REASONS.map((r) => (
              <option key={r} value={r}>
                {t(`reasons.${r}`)}
              </option>
            ))}
          </select>
        </Field>
        {f.reason === "CORRECTION" && (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-sm font-medium">{t("mode")}</legend>
            <div className="flex flex-wrap gap-2">
              {(["count", "delta"] as const).map((m) => (
                <label
                  key={m}
                  className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-full border border-input px-4 text-sm has-checked:border-black has-checked:bg-muted has-focus-visible:ring-[3px] has-focus-visible:ring-ring"
                >
                  <input type="radio" name={`${id}-mode`} checked={f.mode === m} onChange={() => {
                      setSubmitted(false);
                      setF({ ...f, mode: m, value: "" });
                    }} className="accent-black" />
                  {t(m === "count" ? "modeCount" : "modeDelta")}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <Field id={`${id}-value`} label={t(`fields.${field}`)} help={field === "delta" ? t("deltaHelp") : undefined} error={error}>
          <Input
            {...fieldAria(`${id}-value`, error, field === "delta")}
            autoFocus
            autoComplete="off"
            inputMode={field === "delta" ? "text" : "numeric"}
            placeholder={field === "delta" ? "-2" : "0"}
            value={f.value}
            onChange={(e) => setF({ ...f, value: e.target.value })}
          />
        </Field>
        {plan.onHand !== undefined && (
          <p aria-live="polite" className={cn("rounded-md bg-muted px-3 py-2 text-sm tabular-nums", !plan.ok && "text-danger")}>
            {t("after", { onHand: plan.onHand, available: plan.available ?? 0 })}
          </p>
        )}
        <Field id={`${id}-note`} label={t("note")} help={t("noteHelp")}>
          <textarea
            {...fieldAria(`${id}-note`, undefined, true)}
            rows={2}
            maxLength={500}
            value={f.note}
            onChange={(e) => setF({ ...f, note: e.target.value })}
            className={cn(control, "py-2")}
          />
        </Field>
        <FormError message={serverError} />
        <div className="flex flex-wrap justify-end gap-2">
          <SheetClose asChild>
            <Button type="button" variant="outline" size="sm">
              {t("cancel")}
            </Button>
          </SheetClose>
          <Button type="submit" size="sm" disabled={adjust.isPending}>
            {adjust.isPending ? t("saving") : t("saveAdjustment")}
          </Button>
        </div>
      </form>
    </SheetContent>
  );
}

/** Side drawer: the edition's stock movements, newest first, 20 per page. */
function MovementsDrawer({ row }: { row: InventoryRow }) {
  const t = useTranslations("adminInventory");
  const locale = useLocale();
  const edition = useEdition();
  const user = useUser();
  const [page, setPage] = useState(1);
  const movements = useQuery({
    queryKey: ["admin-movements", row.variantId, page],
    queryFn: () => api<StockMovementPageResponse>(`/admin/variants/${row.variantId}/movements?page=${page}&pageSize=20`),
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
  // Names come from the staff list, which only admins may read; others see "you" or "a staff member".
  const staff = useQuery({ queryKey: ["staff"], queryFn: () => api<StaffListResponse>("/admin/staff"), enabled: user?.role === "ADMIN" });
  const names = new Map(staff.data?.items.map((u) => [u.id, u.fullName]));
  const actor = (id?: string) => (!id ? t("system") : id === user?.id ? t("you") : (names.get(id) ?? t("staffMember")));
  const when = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  const items = movements.data?.items ?? [];

  return (
    <SheetContent side="right" title={t("movements")} closeLabel={t("close")} className="w-full max-w-md overflow-y-auto">
      <div className="text-sm">
        <p className="font-medium">{row.title}</p>
        <p className="text-muted-foreground">
          {edition(row)} · <span className="tabular-nums">{row.isbn13}</span>
        </p>
        <p className="mt-1 tabular-nums">{t("current", { onHand: row.stockOnHand, reserved: row.stockReserved, available: row.stockAvailable })}</p>
      </div>
      {movements.isPending ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t("movementsLoading")}
        </p>
      ) : movements.isError ? (
        <p role="alert" className="text-sm text-danger">
          {t("errors.movements")}
        </p>
      ) : items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("noMovements")}</p>
      ) : (
        <>
          <ol className={cn("flex flex-col text-sm", movements.isPlaceholderData && "opacity-60")}>
            {items.map((m) => (
              <li key={m.id} className="flex flex-col gap-1 border-b border-border py-3 last:border-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="neutral">{t(`movementReason.${m.reason}`)}</Badge>
                  <span className={cn("font-medium tabular-nums", m.delta > 0 ? "text-success" : "text-danger")}>{m.delta > 0 ? `+${m.delta}` : `−${-m.delta}`}</span>
                  <time dateTime={m.createdAt} className="ml-auto text-muted-foreground">
                    {when.format(new Date(m.createdAt))}
                  </time>
                </div>
                <p className="text-muted-foreground">{t("by", { name: actor(m.actorId) })}</p>
                {m.note && <p className="break-words">{m.note}</p>}
              </li>
            ))}
          </ol>
          <Pagination page={page} pageSize={20} total={movements.data?.total ?? 0} onPage={setPage} />
        </>
      )}
    </SheetContent>
  );
}
