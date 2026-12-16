import type { OrderView } from "@repo/contracts";
import { CircleCheck, Clock } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { BackLink, LoadError, OrderStatusBadge, OrderTimeline } from "@/components/account/orders";
import { BookCover } from "@/components/shop/book-cover";
import { ReorderButton } from "@/components/account/reorder-button";
import { Totals } from "@/components/shop/totals";
import { MY_ORDERS_PATH } from "@/lib/cart";
import { formatXaf, languageName } from "@/lib/format";
import { awaitingPayment, formatDateTime, formatTime } from "@/lib/orders";
import { formatPhone, phoneDigits } from "@/lib/phone";
import { gatewayGet } from "@/lib/session";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("orders"))("detailTitle") };
}

const card = "flex flex-col gap-4 rounded-xl border border-border p-5 md:p-6";

/**
 * One order (F04, U4, U5): number, status, the payment state as its own screen, items with their editions, the
 * address snapshot with its landmark, subtotal + delivery + total, and the status timeline.
 * Phase 6: the "Pay with Mobile Money" step goes in the PENDING_PAYMENT panel below.
 */
export default async function OrderPage({ params, searchParams }: PageProps<"/account/orders/[id]">) {
  const [{ id }, sp, t, tc, ts, locale] = await Promise.all([
    params,
    searchParams,
    getTranslations("orders"),
    getTranslations("catalog"),
    getTranslations("shipping"),
    getLocale(),
  ]);
  let order: OrderView | null = null;
  try {
    order = await gatewayGet<OrderView>(`${MY_ORDERS_PATH}/${encodeURIComponent(id)}`);
  } catch (e) {
    console.error("order unavailable", e);
    return (
      <div className="flex flex-col gap-6">
        <BackLink href="/account/orders" label={t("backToOrders")} />
        <LoadError href={`/account/orders/${encodeURIComponent(id)}`} />
      </div>
    );
  }
  if (!order)
    return (
      <div className="flex flex-col items-start gap-6">
        <BackLink href="/account/orders" label={t("backToOrders")} />
        <h1 className="text-[28px]">{t("notFound")}</h1>
        <p className="text-muted-foreground">{t("notFoundHelp")}</p>
      </div>
    );

  const o = order;
  const pending = awaitingPayment(o);
  const lapsed = o.status === "EXPIRED" || (o.status === "PENDING_PAYMENT" && !pending);
  const a = o.address;

  return (
    <div className="flex max-w-5xl flex-col gap-8">
      <div>
        <BackLink href="/account/orders" label={t("backToOrders")} />
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <h1 className="text-[28px] md:text-[40px]">{t("number", { number: o.number })}</h1>
          <OrderStatusBadge status={o.status} />
        </div>
        <p className="mt-1 text-sm text-muted-foreground">{t("placedOn", { date: formatDateTime(o.createdAt, locale) })}</p>
      </div>

      {sp.placed === "1" && pending && (
        <div role="status" className="flex items-start gap-3 rounded-xl bg-success/10 p-5 text-success [&_svg]:size-6">
          <CircleCheck aria-hidden strokeWidth={1.5} className="shrink-0" />
          <p className="font-medium">{t("thanks", { number: o.number })}</p>
        </div>
      )}

      {/* U5: each payment state is its own screen with a way forward. Phase 6 adds "Pay with Mobile Money" here. */}
      {pending && (
        <section className="flex items-start gap-3 rounded-xl border border-warning/40 bg-warning/10 p-5 [&_svg]:size-6">
          <Clock aria-hidden strokeWidth={1.5} className="shrink-0 text-warning" />
          <div className="flex flex-col gap-1">
            <h2 className="font-medium">{t("pendingTitle", { time: formatTime(o.expiresAt, locale) })}</h2>
            <p className="text-sm">{t("pendingText", { total: formatXaf(o.totalXaf) })}</p>
          </div>
        </section>
      )}
      {lapsed && (
        <section className="flex flex-col items-start gap-3 rounded-xl bg-muted p-5">
          <h2 className="font-medium">{t("expiredTitle")}</h2>
          <p className="text-sm">{t("expiredText", { time: formatDateTime(o.expiresAt, locale) })}</p>
          <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
            <ReorderButton lines={o.items.map((i) => ({ variantId: i.variantId, quantity: i.quantity }))} />
            <Link href="/" className="py-3 text-sm underline underline-offset-4 hover:text-brand-700">
              {t("backToShop")}
            </Link>
          </div>
        </section>
      )}
      {o.status === "CANCELLED" && (
        <section className="flex flex-col gap-2 rounded-xl bg-muted p-5">
          <h2 className="font-medium">{t("cancelledTitle")}</h2>
          <p className="text-sm">{t("cancelledText")}</p>
        </section>
      )}

      <div className="grid items-start gap-6 lg:grid-cols-[1fr_360px]">
        <div className="flex flex-col gap-6">
          <section className={card}>
            <h2 className="text-xl">{t("items", { count: o.items.reduce((n, i) => n + i.quantity, 0) })}</h2>
            <ul className="flex flex-col divide-y divide-border">
              {o.items.map((i) => (
                <li key={i.variantId} className="flex gap-4 py-3">
                  <BookCover src={i.imageUrl} alt="" sizes="64px" className="w-16 shrink-0" />
                  <div className="min-w-0 flex-1 text-sm">
                    <Link href={`/p/${i.slug}?edition=${i.isbn13}`} className="font-medium underline-offset-4 hover:underline">
                      {i.title}
                    </Link>
                    <p className="text-muted-foreground">{`${tc(`formats.${i.format}`)} · ${languageName(i.language, locale)}`}</p>
                    <p className="text-muted-foreground">{`${tc("isbn")} ${i.isbn13}`}</p>
                    <p className="text-muted-foreground tabular-nums">{t("qtyTimes", { quantity: i.quantity, price: formatXaf(i.unitPriceXaf) })}</p>
                  </div>
                  <p className="shrink-0 text-sm font-medium tabular-nums">{formatXaf(i.lineTotalXaf)}</p>
                </li>
              ))}
            </ul>
          </section>
          <section className={card}>
            <h2 className="text-xl">{t("timelineTitle")}</h2>
            <OrderTimeline history={o.history} />
          </section>
        </div>
        <div className="flex flex-col gap-6">
          <section className={card}>
            <h2 className="text-xl">{t("paymentSummary")}</h2>
            <Totals subtotalXaf={o.subtotalXaf} feeXaf={o.shippingFeeXaf} />
          </section>
          <section className={`${card} text-sm`}>
            <h2 className="text-xl">{t("deliveryTitle")}</h2>
            <div className="flex flex-col gap-1">
              <p>{`${a.quarter}, ${a.city}`}</p>
              <p className="text-muted-foreground">{[a.subdivision, a.division, a.region].filter(Boolean).join(", ")}</p>
              <p>{t("landmark", { landmark: a.landmark })}</p>
              <p className="text-muted-foreground">{`${a.recipientName}, +237 ${formatPhone(phoneDigits(a.recipientPhone))}`}</p>
            </div>
            <p className="font-medium">
              {t("eta", { eta: o.etaMinDays === o.etaMaxDays ? ts("etaSame", { days: o.etaMinDays }) : ts("etaRange", { min: o.etaMinDays, max: o.etaMaxDays }) })}
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
