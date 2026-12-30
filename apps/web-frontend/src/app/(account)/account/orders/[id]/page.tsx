import { unstable_rethrow } from "next/navigation";
import type { OrderView, PaymentOptionsView, PaymentView } from "@repo/contracts";
import { CircleAlert, CircleCheck, Clock, MessageCircle } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { BackLink, LoadError, OrderStatusBadge, OrderTimeline } from "@/components/account/orders";
import { ChatButton } from "@/components/chat/chat-dock";
import { OrderLive } from "@/components/account/order-live";
import { PaymentStepLazy } from "@/components/account/payment-step-lazy";
import { BookCover } from "@/components/shop/book-cover";
import { ReorderButton } from "@/components/account/reorder-button";
import { Totals } from "@/components/shop/totals";
import { MY_ORDERS_PATH } from "@/lib/cart";
import { formatXaf, languageName } from "@/lib/format";
import { awaitingPayment, formatDateTime, formatTime } from "@/lib/orders";
import { formatPhone, phoneDigits } from "@/lib/phone";
import { gatewayGet, getSession } from "@/lib/session";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("orders"))("detailTitle") };
}

const card = "flex flex-col gap-4 rounded-xl border border-border p-5 md:p-6";

/**
 * One order (F04, U4, U5): number, status, the payment state as its own screen, items with their editions, the
 * address snapshot with its landmark, subtotal + delivery + total, and the status timeline.
 * PENDING_PAYMENT: the Mobile Money step (Phase 6), resumed from the order's latest payment after a reload.
 */
export default async function OrderPage({ params, searchParams }: PageProps<"/account/orders/[id]">) {
  const [{ id }, sp, t, tc, ts, tp, locale, { user }] = await Promise.all([
    params,
    searchParams,
    getTranslations("orders"),
    getTranslations("catalog"),
    getTranslations("shipping"),
    getTranslations("payment"),
    getLocale(),
    getSession(),
  ]);
  const path = `${MY_ORDERS_PATH}/${encodeURIComponent(id)}`;
  // The payment reads never break the order page: without them the step starts from its form.
  const optional = <T,>(p: Promise<T | null>) =>
    p.catch((e: unknown) => {
      unstable_rethrow(e);
      console.error("payment unavailable", e);
      return null;
    });
  let order: OrderView | null = null;
  let latest: PaymentView | null = null;
  let options: PaymentOptionsView | null = null;
  try {
    [order, latest, options] = await Promise.all([
      gatewayGet<OrderView>(path),
      optional(gatewayGet<PaymentView>(`${path}/payment`)),
      optional(gatewayGet<PaymentOptionsView>("/payments/options")),
    ]);
  } catch (e) {
    unstable_rethrow(e); // Next's own interruptions (e.g. the prerender pass ending) are not outages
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
  // eslint-disable-next-line react-hooks/purity -- a server component renders once per request: this is its time
  const now = Date.now();
  const pending = awaitingPayment(o, now);
  const lapsed = o.status === "EXPIRED" || (o.status === "PENDING_PAYMENT" && !pending);
  const a = o.address;
  const eta = o.etaMinDays === o.etaMaxDays ? ts("etaSame", { days: o.etaMinDays }) : ts("etaRange", { min: o.etaMinDays, max: o.etaMaxDays });

  return (
    <div className="flex max-w-5xl flex-col gap-8">
      {(o.status === "PENDING_PAYMENT" || o.status === "PAID") && <OrderLive orderId={o.id} />}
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

      {/* U5: each payment state is its own screen with a way forward. */}
      {pending && (
        <>
          <section className="flex items-start gap-3 rounded-xl border border-warning/40 bg-warning/10 p-5 [&_svg]:size-6">
            <Clock aria-hidden strokeWidth={1.5} className="shrink-0 text-warning" />
            <div className="flex flex-col gap-1">
              <h2 className="font-medium">{t("pendingTitle", { time: formatTime(o.expiresAt, locale) })}</h2>
              <p className="text-sm">{t("pendingText", { total: formatXaf(o.totalXaf) })}</p>
            </div>
          </section>
          <PaymentStepLazy
            orderId={o.id}
            orderNumber={o.number}
            totalXaf={o.totalXaf}
            reservedUntil={formatTime(o.expiresAt, locale)}
            accountPhone={user?.phone}
            latest={latest}
            options={options}
            serverNow={now}
          />
        </>
      )}
      {o.status === "PAID" && (
        <section role="status" className="flex items-start gap-3 rounded-xl bg-success/10 p-5 [&_svg]:size-6">
          <CircleCheck aria-hidden strokeWidth={1.5} className="shrink-0 text-success" />
          <div className="flex flex-col gap-1">
            <h2 className="font-medium">{t("paidTitle")}</h2>
            <p className="text-sm">{t("paidText", { number: o.number, eta })}</p>
          </div>
        </section>
      )}
      {!pending && latest?.needsRefund && (
        <section className="flex items-start gap-3 rounded-xl bg-muted p-5 [&_svg]:size-6">
          <CircleAlert aria-hidden strokeWidth={1.5} className="shrink-0" />
          <div className="flex flex-col items-start gap-1 text-sm">
            <h2 className="text-base font-medium">{tp("refundTitle")}</h2>
            <p>{tp("refundText", { amount: formatXaf(latest.chargedXaf), phone: formatPhone(phoneDigits(latest.payerPhone)) })}</p>
            <ChatButton orderId={o.id} title={o.number} className="font-medium underline underline-offset-4 hover:text-brand-700">
              {tp("contact")}
            </ChatButton>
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
            <p className="font-medium">{t("eta", { eta })}</p>
          </section>
          <section className={`${card} text-sm`}>
            <h2 className="text-xl">{t("questionTitle")}</h2>
            <p className="text-muted-foreground">{t("questionText")}</p>
            <ChatButton
              orderId={o.id}
              title={o.number}
              className="flex items-center gap-2 self-start font-medium underline underline-offset-4 outline-none hover:text-brand-700 focus-visible:ring-[3px] focus-visible:ring-ring [&_svg]:size-5"
            >
              <MessageCircle aria-hidden strokeWidth={1.5} />
              {t("chat")}
            </ChatButton>
          </section>
        </div>
      </div>
    </div>
  );
}
