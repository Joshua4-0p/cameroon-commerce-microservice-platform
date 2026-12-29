import type { Metadata } from "next";
import { unstable_rethrow } from "next/navigation";
import type { AdminOrderPage, AuditPage, DashboardView, InventoryRow, ProductPageResponse, StaffListResponse, TodoCounts } from "@repo/contracts";
import { Circle, CircleCheck, CreditCard, MessageSquare, Package, PackageX, RotateCcw, ShoppingCart, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { OrderBadges } from "@/components/admin/order-badges";
import { PageHeader } from "@/components/admin/page-header";
import { RevenueChart } from "@/components/admin/revenue-chart";
import { Card, CardTitle } from "@/components/ui/card";
import { canOpen } from "@/lib/admin-nav";
import { change, DASHBOARD_RANGES, daysBefore, orderSearch, NO_ORDER_FILTERS, parseRange, SETUP_LINKS, SETUP_STEPS, type SetupStep, setupDone, storeToday } from "@/lib/admin-orders";
import { formatXaf } from "@/lib/format";
import { formatDate, formatDateTime } from "@/lib/orders";
import { gatewayGet, getSession } from "@/lib/session";
import { cn } from "@/lib/utils";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("admin"))("title") };
}

type Todo = { key: keyof TodoCounts; count: number; href?: string; icon: LucideIcon };

/**
 * Home (§11.6 home shape, F20): greeting + date range; "To do" cards first (every staff role, each a count linking to
 * the pre-filtered list), then for ADMIN only (G6: revenue) KPI tiles vs the previous period, the revenue chart, top
 * books, low stock and recent orders. Server-rendered: no client JS beyond the admin shell.
 */
export default async function AdminHomePage({ searchParams }: PageProps<"/admin">) {
  const [t, locale, { user }, sp] = await Promise.all([getTranslations("adminHome"), getLocale(), getSession(), searchParams]);
  if (!user) return null; // the layout already handled it
  const admin = user.role === "ADMIN";
  const range = parseRange(sp.days);
  const to = storeToday();
  const from = daysBefore(to, range - 1);

  let dash: DashboardView | null = null;
  let todo: TodoCounts | null = null;
  let setup: Record<SetupStep, boolean> | null = null;
  try {
    if (admin) {
      [dash, setup] = await Promise.all([gatewayGet<DashboardView>(`/admin/dashboard?from=${from}&to=${to}`), setupState()]);
      todo = dash?.todo ?? null;
    } else todo = await gatewayGet<TodoCounts>("/admin/todo");
  } catch (e) {
    unstable_rethrow(e); // Next's own interruptions (e.g. the prerender pass ending) are not outages
    console.error("dashboard unavailable", e);
  }

  const books = canOpen(user.role, "/admin/inventory");
  const todos: Todo[] = todo
    ? [
        { key: "ordersToShip" as const, count: todo.ordersToShip, href: "/admin/orders?view=toShip", icon: ShoppingCart },
        { key: "paymentsPending" as const, count: todo.paymentsPending, icon: CreditCard },
        { key: "refundsNeeded" as const, count: todo.refundsNeeded, icon: RotateCcw },
        ...(books
          ? [
              { key: "lowStock" as const, count: todo.lowStock, href: "/admin/inventory?status=low", icon: Package },
              { key: "outOfStock" as const, count: todo.outOfStock, href: "/admin/inventory?status=out", icon: PackageX },
            ]
          : []),
        ...(todo.unassignedChats !== null ? [{ key: "unassignedChats" as const, count: todo.unassignedChats, href: "/admin/support", icon: MessageSquare }] : []),
      ]
    : [];
  const open = todos.filter((x) => x.count > 0);

  return (
    <>
      <PageHeader
        title={t("greeting", { name: user.fullName.split(" ")[0] ?? "" })}
        description={formatDate(new Date().toISOString(), locale)}
        action={
          admin && (
            <nav aria-label={t("range")} className="flex gap-1 rounded-full border border-border bg-background p-1">
              {DASHBOARD_RANGES.map((d) => (
                <Link
                  key={d}
                  href={d === 30 ? "/admin" : `/admin?days=${d}`}
                  aria-current={d === range ? "page" : undefined}
                  className={cn(
                    "rounded-full px-3 py-1.5 outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring",
                    d === range && "bg-black text-white hover:bg-black",
                  )}
                >
                  {t("lastDays", { days: d })}
                </Link>
              ))}
            </nav>
          )
        }
      />

      {!todo ? (
        <p role="alert" className="mb-6 text-danger">
          {t("loadError")}{" "}
          <Link href={range === 30 ? "/admin" : `/admin?days=${range}`} className="font-medium underline underline-offset-4">
            {t("retry")}
          </Link>
        </p>
      ) : (
        <section aria-labelledby="todo-title" className="mb-8">
          <h2 id="todo-title" className="mb-3 text-lg">
            {t("todoTitle")}
          </h2>
          {open.length === 0 ? (
            <p className="flex items-center gap-2 rounded-lg border border-border bg-background p-4 [&_svg]:size-5">
              <CircleCheck aria-hidden strokeWidth={1.5} className="text-success" />
              {t("allDone")}
            </p>
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {open.map((x) => {
                const body = (
                  <>
                    <x.icon aria-hidden strokeWidth={1.5} className="size-5 shrink-0 text-muted-foreground" />
                    <span>
                      <span className="block font-medium">{t(`todo.${x.key}`, { count: x.count })}</span>
                      <span className="block text-muted-foreground">{t(`todoHelp.${x.key}`)}</span>
                    </span>
                  </>
                );
                const box = "flex h-full items-start gap-3 rounded-lg border border-border bg-background p-4";
                return (
                  <li key={x.key}>
                    {x.href ? (
                      <Link href={x.href} className={cn(box, "outline-none hover:border-black focus-visible:ring-[3px] focus-visible:ring-ring")}>
                        {body}
                      </Link>
                    ) : (
                      <div className={box}>{body}</div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {setup && <SetupGuide done={setup} />}
      {dash && <AdminDashboard dash={dash} range={range} locale={locale} />}
    </>
  );
}

/** The setup guide's data (ADMIN), from existing endpoints; null (no guide) if any of them fails. */
// ponytail: 5 small requests per Home load, also once the guide is complete. Add a "setup" field to /admin/dashboard if Home gets slow.
async function setupState(): Promise<Record<SetupStep, boolean> | null> {
  try {
    const [books, rates, places, orders, staff] = await Promise.all([
      gatewayGet<ProductPageResponse>("/admin/products?page=1&pageSize=1"),
      gatewayGet<AuditPage>("/admin/audit?entity=ShippingRate&limit=1"),
      // a bulk "set for all cities" is audited on the place; ponytail: only the 100 latest place changes are looked at
      gatewayGet<AuditPage>("/admin/audit?entity=Location&limit=100"),
      gatewayGet<AdminOrderPage>("/admin/orders?limit=1"),
      gatewayGet<StaffListResponse>("/admin/staff"),
    ]);
    if (!books || !rates || !places || !orders || !staff) return null;
    return setupDone({
      books: books.total,
      feeChanges: rates.items.length + places.items.filter((e) => e.action === "shipping_rate.bulk_set").length,
      orderCounts: orders.counts,
      staff: staff.items,
    });
  } catch (e) {
    unstable_rethrow(e); // Next's own interruptions (e.g. the prerender pass ending) are not outages
    console.error("setup guide unavailable", e);
    return null;
  }
}

/** §11.6: the setup guide stays on Home until every step is done; each step links to the page where it is done. */
async function SetupGuide({ done }: { done: Record<SetupStep, boolean> }) {
  const t = await getTranslations("adminHome");
  const count = SETUP_STEPS.filter((s) => done[s]).length;
  if (count === SETUP_STEPS.length) return null;
  return (
    <section aria-labelledby="setup-title" className="mb-8 rounded-lg border border-border bg-background p-4 md:p-6">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="setup-title" className="text-lg">
          {t("setupTitle")}
        </h2>
        <p className="text-muted-foreground">{t("setupProgress", { done: count, total: SETUP_STEPS.length })}</p>
      </div>
      <ol className="flex flex-col divide-y divide-border">
        {SETUP_STEPS.map((s) => (
          <li key={s} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0 [&_svg]:size-5">
            {done[s] ? (
              <CircleCheck aria-hidden strokeWidth={1.5} className="mt-0.5 shrink-0 text-success" />
            ) : (
              <Circle aria-hidden strokeWidth={1.5} className="mt-0.5 shrink-0 text-muted-foreground" />
            )}
            <span className="min-w-0">
              <span className="sr-only">{t(done[s] ? "stepDone" : "stepToDo")} · </span>
              {done[s] ? (
                <span className="block text-muted-foreground">{t(`setup.${s}`)}</span>
              ) : (
                <Link href={SETUP_LINKS[s]} className="block font-medium underline-offset-4 hover:underline">
                  {t(`setup.${s}`)}
                </Link>
              )}
              {!done[s] && <span className="block text-muted-foreground">{t(`setupHelp.${s}`)}</span>}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

async function AdminDashboard({ dash, range, locale }: { dash: DashboardView; range: number; locale: string }) {
  const t = await getTranslations("adminHome");
  const tc = await getTranslations("catalog");
  const k = dash.kpis;
  const pct = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format;
  const signed = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0, signDisplay: "exceptZero" }).format;
  const n = new Intl.NumberFormat(locale).format;
  const tiles = [
    { key: "revenue", value: formatXaf(k.revenueXaf), delta: change(k.revenueXaf, k.previous.revenueXaf) },
    { key: "orders", value: n(k.orders), delta: change(k.orders, k.previous.orders) },
    { key: "averageBasket", value: formatXaf(k.averageBasketXaf), delta: change(k.averageBasketXaf, k.previous.averageBasketXaf) },
    {
      key: "successRate",
      value: k.paymentSuccessRate === null ? "—" : pct(k.paymentSuccessRate),
      // a rate changes in points, not in percent of itself
      points: k.paymentSuccessRate !== null && k.previous.paymentSuccessRate !== null ? Math.round((k.paymentSuccessRate - k.previous.paymentSuccessRate) * 100) : undefined,
    },
  ];
  const low = dash.lowStockItems as InventoryRow[];
  const best = Math.max(1, ...dash.regions.map((r) => r.revenueXaf));

  return (
    <div className="flex flex-col gap-6">
      <section aria-label={t("kpis", { days: range })} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {tiles.map((x) => {
          const d = "delta" in x ? x.delta : undefined;
          const p = "points" in x ? x.points : undefined;
          const up = (d ?? p ?? 0) > 0;
          const down = (d ?? p ?? 0) < 0;
          return (
            <div key={x.key} className="rounded-lg border border-border bg-background p-4">
              <p className="text-muted-foreground">{t(`kpi.${x.key}`)}</p>
              <p className="mt-1 text-2xl tabular-nums">{x.value}</p>
              <p className={cn("mt-1 text-xs", up ? "text-success" : down ? "text-danger" : "text-muted-foreground")}>
                {d !== undefined
                  ? t("vsPrevious", { change: signed(d) })
                  : p !== undefined
                    ? t("vsPreviousPoints", { points: p > 0 ? `+${p}` : String(p) })
                    : t("noPrevious")}
              </p>
            </div>
          );
        })}
      </section>

      <Card>
        <div>
          <CardTitle className="text-base font-medium">{t("chartTitle")}</CardTitle>
          <p className="text-muted-foreground">{t("chartHelp", { from: formatDate(`${dash.from}T12:00:00Z`, locale), to: formatDate(`${dash.to}T12:00:00Z`, locale) })}</p>
        </div>
        <RevenueChart days={dash.days} />
      </Card>

      <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-3">
        <Card>
          <CardTitle className="text-base font-medium">{t("topBooks")}</CardTitle>
          {dash.topProducts.length === 0 ? (
            <p className="text-muted-foreground">{t("noSales")}</p>
          ) : (
            <ol className="flex flex-col divide-y divide-border">
              {dash.topProducts.map((p, i) => (
                <li key={p.productId} className="flex items-center gap-3 py-2 first:pt-0 last:pb-0">
                  <span className="w-4 text-muted-foreground tabular-nums">{i + 1}</span>
                  <Link href={`/admin/products/${p.productId}`} className="line-clamp-2 min-w-0 flex-1 hover:underline">
                    {p.title}
                  </Link>
                  <span className="text-right whitespace-nowrap tabular-nums">
                    {t("copiesSold", { count: p.quantity })}
                    <span className="block text-xs text-muted-foreground">{formatXaf(p.revenueXaf)}</span>
                  </span>
                </li>
              ))}
            </ol>
          )}
        </Card>

        <Card>
          <CardTitle className="text-base font-medium">{t("regions")}</CardTitle>
          {dash.regions.length === 0 ? (
            <p className="text-muted-foreground">{t("noSales")}</p>
          ) : (
            <ul className="flex flex-col gap-3">
              {dash.regions.map((r) => (
                <li key={r.region}>
                  <div className="flex items-baseline gap-3">
                    <Link
                      href={`/admin/orders?${orderSearch({ ...NO_ORDER_FILTERS, region: r.region, from: dash.from, to: dash.to })}`}
                      className="min-w-0 flex-1 truncate hover:underline"
                    >
                      {r.region}
                    </Link>
                    <span className="text-right whitespace-nowrap tabular-nums">
                      {formatXaf(r.revenueXaf)}
                      <span className="block text-xs text-muted-foreground">{t("ordersCount", { count: r.orders })}</span>
                    </span>
                  </div>
                  {/* share of the best region's revenue (the numbers above say it; the bar only helps the eye) */}
                  <div aria-hidden className="mt-1 h-1.5 rounded-full bg-muted">
                    <div className="h-full rounded-full bg-brand-500" style={{ width: `${(r.revenueXaf / best) * 100}%` }} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base font-medium">{t("lowStock")}</CardTitle>
            <Link href="/admin/inventory?status=low" className="underline underline-offset-4 hover:text-brand-700">
              {t("seeInventory")}
            </Link>
          </div>
          {low.length === 0 ? (
            <p className="text-muted-foreground">{t("noLowStock")}</p>
          ) : (
            <ul className="flex flex-col divide-y divide-border">
              {low.map((r) => (
                <li key={r.variantId} className="flex items-center gap-3 py-2 first:pt-0 last:pb-0">
                  <div className="min-w-0 flex-1">
                    <Link href={`/admin/inventory?q=${r.isbn13}`} className="line-clamp-1 hover:underline">
                      {r.title}
                    </Link>
                    <p className="text-xs text-muted-foreground">
                      {r.language.toUpperCase()} · {tc(`formats.${r.format}`)} · {r.isbn13}
                    </p>
                  </div>
                  <span className="text-warning tabular-nums whitespace-nowrap">{t("left", { count: r.stockAvailable })}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card className="px-0 pb-2">
        <div className="flex flex-wrap items-center justify-between gap-2 px-6">
          <CardTitle className="text-base font-medium">{t("recentOrders")}</CardTitle>
          <Link href="/admin/orders" className="underline underline-offset-4 hover:text-brand-700">
            {t("allOrders")}
          </Link>
        </div>
        {dash.recentOrders.length === 0 ? (
          <p className="px-6 pb-4 text-muted-foreground">{t("noOrders")}</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border border-t border-border">
            {dash.recentOrders.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-6 py-3">
                <Link href={`/admin/orders/${o.id}`} className="font-medium hover:underline">
                  {o.number}
                </Link>
                <span className="text-muted-foreground">{formatDateTime(o.createdAt, locale)}</span>
                <span className="min-w-0 flex-1 truncate">{o.address.recipientName}</span>
                <OrderBadges order={o} />
                <span className="tabular-nums">{formatXaf(o.totalXaf)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
