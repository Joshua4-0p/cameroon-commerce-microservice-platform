import type { Metadata } from "next";
import type { AdminOrderDetail } from "@repo/contracts";
import { CircleAlert } from "lucide-react";
import Link from "next/link";
import { forbidden, unstable_rethrow } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { DetailsColumns, DetailsHeader } from "@/components/admin/details-layout";
import { OrderActions } from "@/components/admin/order-actions";
import { OrderBadges } from "@/components/admin/order-badges";
import { BookCover } from "@/components/shop/book-cover";
import { Badge } from "@/components/ui/badge";
import { Card, CardTitle } from "@/components/ui/card";
import { canOpen } from "@/lib/admin-nav";
import { STORE_NAME } from "@/lib/brand";
import { formatXaf, languageName } from "@/lib/format";
import { copies, formatDateTime } from "@/lib/orders";
import { failureKey } from "@/lib/payment";
import { formatPhone, phoneDigits } from "@/lib/phone";
import { gatewayGet, getSession } from "@/lib/session";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("adminOrders"))("order") };
}

const PAYMENT_STATUS_TONE = { SUCCESSFUL: "success", PENDING: "warning", FAILED: "danger", EXPIRED: "neutral" } as const;
const phone = (p: string) => formatPhone(phoneDigits(p));

/**
 * One order for staff (§11.6 details shape, F09): items with their editions, payment attempts, the status timeline
 * with who did each step; customer and address (with the landmark) on the side. The next step is the primary button.
 * Printing shows only the packing slip (print stylesheet: the admin chrome and this page's cards are hidden).
 */
export default async function AdminOrderPage({ params }: PageProps<"/admin/orders/[id]">) {
  const [{ id }, { user }, t, tc, tp, ts, locale] = await Promise.all([
    params,
    getSession(),
    getTranslations("adminOrders"),
    getTranslations("catalog"),
    getTranslations("payment"),
    getTranslations("shipping"),
    getLocale(),
  ]);
  if (!user || !canOpen(user.role, "/admin/orders")) forbidden();
  const back = <DetailsHeader backHref="/admin/orders" backLabel={t("back")} title={t("title")} />;
  let detail: AdminOrderDetail | null;
  try {
    detail = await gatewayGet<AdminOrderDetail>(`/admin/orders/${encodeURIComponent(id)}`);
  } catch (e) {
    unstable_rethrow(e); // Next's own interruptions (e.g. the prerender pass ending) are not outages
    console.error("admin order unavailable", e);
    return (
      <>
        {back}
        <p role="alert" className="text-danger">
          {t("loadError")}{" "}
          <a href={`/admin/orders/${encodeURIComponent(id)}`} className="font-medium underline underline-offset-4">
            {t("retry")}
          </a>
        </p>
      </>
    );
  }
  if (!detail)
    return (
      <>
        {back}
        <p>{t("notFound")}</p>
      </>
    );

  const { order: o, payments, customer, actors } = detail;
  const a = o.address;
  const edition = (i: (typeof o.items)[number]) => `${tc(`formats.${i.format}`)} · ${languageName(i.language, locale)}`;
  const refund = payments.find((p) => p.needsRefund);
  const eta = o.etaMinDays === o.etaMaxDays ? ts("etaSame", { days: o.etaMinDays }) : ts("etaRange", { min: o.etaMinDays, max: o.etaMaxDays });
  const place = [a.quarter, a.city, a.subdivision, a.division, a.region].filter(Boolean).join(", ");

  return (
    <>
      <div className="pb-8 print:hidden">
        <DetailsHeader
          backHref="/admin/orders"
          backLabel={t("back")}
          title={o.number}
          badges={<OrderBadges order={o} />}
          actions={<OrderActions key={o.status} id={o.id} number={o.number} status={o.status} paid={!!o.paidAt} role={user.role} />}
        />
        <p className="-mt-4 mb-6 text-muted-foreground">{t("placedOn", { date: formatDateTime(o.createdAt, locale) })}</p>

        {refund && (
          <div role="status" className="mb-6 flex items-start gap-3 rounded-lg border border-warning/40 bg-warning/10 p-4 [&_svg]:size-5">
            <CircleAlert aria-hidden strokeWidth={1.5} className="mt-0.5 shrink-0 text-warning" />
            <p>{t("refundNeeded", { amount: formatXaf(refund.chargedXaf), phone: phone(refund.payerPhone) })}</p>
          </div>
        )}

        <DetailsColumns
          main={
            <>
              <Card>
                <CardTitle className="text-base font-medium">{t("itemsTitle", { count: copies(o) })}</CardTitle>
                <ul className="flex flex-col divide-y divide-border">
                  {o.items.map((i) => (
                    <li key={i.variantId} className="flex items-center gap-4 py-3 first:pt-0">
                      <BookCover src={i.imageUrl} alt="" sizes="48px" className="w-12 shrink-0" />
                      <div className="min-w-0 flex-1">
                        {/* the book's page is for book roles; support agents see the title only */}
                        {canOpen(user.role, "/admin/products") ? (
                          <Link href={`/admin/products/${i.productId}`} className="line-clamp-2 font-medium hover:underline">
                            {i.title}
                          </Link>
                        ) : (
                          <p className="line-clamp-2 font-medium">{i.title}</p>
                        )}
                        <p className="text-muted-foreground">{edition(i)}</p>
                        <p className="text-muted-foreground tabular-nums">ISBN {i.isbn13}</p>
                      </div>
                      <p className="text-right whitespace-nowrap tabular-nums">
                        <span className="text-muted-foreground">
                          {i.quantity} × {formatXaf(i.unitPriceXaf)}
                        </span>
                        <br />
                        <span className="font-medium">{formatXaf(i.lineTotalXaf)}</span>
                      </p>
                    </li>
                  ))}
                </ul>
                <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 border-t border-border pt-4 tabular-nums">
                  <dt className="text-muted-foreground">{t("subtotal")}</dt>
                  <dd className="text-right">{formatXaf(o.subtotalXaf)}</dd>
                  <dt className="text-muted-foreground">{t("delivery")}</dt>
                  <dd className="text-right">{formatXaf(o.shippingFeeXaf)}</dd>
                  <dt className="font-medium">{t("total")}</dt>
                  <dd className="text-right font-medium">{formatXaf(o.totalXaf)}</dd>
                </dl>
              </Card>

              <Card>
                <CardTitle className="text-base font-medium">{t("paymentTitle")}</CardTitle>
                {payments.length === 0 ? (
                  <p className="text-muted-foreground">{t("noPayment")}</p>
                ) : (
                  <ul className="flex flex-col divide-y divide-border">
                    {payments.map((p) => (
                      <li key={p.id} className="flex flex-col gap-1 py-3 first:pt-0 last:pb-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">{tp(`channels.${p.channel}`)}</span>
                          <Badge tone={PAYMENT_STATUS_TONE[p.status]}>{t(`paymentStatus.${p.status}`)}</Badge>
                          {p.orderPaid && <Badge tone="success">{t("paidThisOrder")}</Badge>}
                          {p.needsRefund && <Badge tone="warning">{t("toRefund")}</Badge>}
                          <span className="ml-auto font-medium tabular-nums">{formatXaf(p.chargedXaf)}</span>
                        </div>
                        <p className="text-muted-foreground">
                          {t("paymentLine", { phone: phone(p.payerPhone), date: formatDateTime(p.createdAt, locale) })}
                          {p.providerReference && <> · {t("reference", { ref: p.providerReference })}</>}
                        </p>
                        {p.chargedXaf !== p.amountXaf && <p className="text-muted-foreground">{t("testCharge", { amount: formatXaf(p.amountXaf) })}</p>}
                        {p.failureReason && (
                          <p>
                            <span className="text-danger">{t(`failure.${failureKey(p.failureReason)}`)}</span>{" "}
                            <span className="text-muted-foreground">({p.failureReason})</span>
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </Card>

              <Card>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="text-base font-medium">{t("timelineTitle")}</CardTitle>
                  {user.role === "ADMIN" && (
                    <Link href={`/admin/audit?entity=Order&entityId=${o.id}`} className="underline underline-offset-4 hover:text-brand-700">
                      {t("seeAudit")}
                    </Link>
                  )}
                </div>
                <ol className="flex flex-col gap-4 border-l border-border pl-5">
                  {[...o.history].reverse().map((h, i) => (
                    <li key={`${h.toStatus}-${h.at}`} className="relative">
                      <span aria-hidden className={`absolute top-1.5 -left-[26px] size-3 rounded-full ring-4 ring-background ${i === 0 ? "bg-black" : "bg-neutral-200"}`} />
                      <p className="font-medium">{t(`timeline.${h.toStatus}`)}</p>
                      <p className="text-muted-foreground">
                        <time dateTime={h.at}>{formatDateTime(h.at, locale)}</time> · {h.actorId ? (actors[h.actorId] ?? t("someone")) : t("system")}
                      </p>
                      {/* staff steps only: the system's own reasons ("Payment confirmed") are internal English text */}
                      {h.reason && h.actorId && h.fromStatus && <p className="mt-1 break-words">{t("reasonShown", { reason: h.reason })}</p>}
                    </li>
                  ))}
                </ol>
              </Card>
            </>
          }
          side={
            <>
              <Card>
                <CardTitle className="text-base font-medium">{t("customer")}</CardTitle>
                {customer ? (
                  <div className="flex flex-col gap-1">
                    {canOpen(user.role, "/admin/customers") && customer.role === "CUSTOMER" ? (
                      <Link href={`/admin/customers/${customer.id}`} className="font-medium underline-offset-4 hover:underline">
                        {customer.fullName}
                      </Link>
                    ) : (
                      <p className="font-medium">{customer.fullName}</p>
                    )}
                    <p className="tabular-nums">{phone(customer.phone)}</p>
                    {customer.email && <p className="break-all">{customer.email}</p>}
                    <p className="text-muted-foreground">{t("language", { language: languageName(customer.locale, locale) })}</p>
                  </div>
                ) : (
                  <p className="text-muted-foreground">{t("noCustomer")}</p>
                )}
              </Card>
              <Card>
                <CardTitle className="text-base font-medium">{t("addressTitle")}</CardTitle>
                <address className="flex flex-col gap-1 not-italic">
                  <span className="font-medium">{a.recipientName}</span>
                  <span className="tabular-nums">{phone(a.recipientPhone)}</span>
                  <span>{place}</span>
                  {a.landmark && <span className="rounded-md bg-muted px-2 py-1">{t("landmark", { landmark: a.landmark })}</span>}
                </address>
                <p className="text-muted-foreground">{t("eta", { eta })}</p>
              </Card>
            </>
          }
        />
      </div>

      {/* Packing slip: what goes in the parcel and where it goes. No prices (the parcel may be handed to anyone). */}
      <section aria-label={t("slipTitle")} className="hidden text-[12pt] text-black print:block">
        <header className="mb-6 flex items-start justify-between border-b border-black pb-4">
          <div>
            <p className="text-xl">{STORE_NAME}</p>
            <p>{t("slipTitle")}</p>
          </div>
          <div className="text-right">
            <p className="text-xl font-medium">{o.number}</p>
            <p>{formatDateTime(o.createdAt, locale)}</p>
          </div>
        </header>
        <div className="mb-6">
          <p className="font-medium">{t("shipTo")}</p>
          <p>{a.recipientName}</p>
          <p>{phone(a.recipientPhone)}</p>
          <p>{place}</p>
          {a.landmark && <p>{t("landmark", { landmark: a.landmark })}</p>}
        </div>
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b border-black">
              <th className="py-2 pr-2 font-medium">{t("slipBook")}</th>
              <th className="py-2 pr-2 font-medium">ISBN</th>
              <th className="py-2 pr-2 text-right font-medium">{t("slipQty")}</th>
              <th className="w-10 py-2 font-medium">
                <span className="sr-only">{t("slipPacked")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {o.items.map((i) => (
              <tr key={i.variantId} className="border-b border-neutral-200 break-inside-avoid">
                <td className="py-2 pr-2">
                  {i.title}
                  <br />
                  <span className="text-[10pt]">{edition(i)}</span>
                </td>
                <td className="py-2 pr-2 tabular-nums">{i.isbn13}</td>
                <td className="py-2 pr-2 text-right tabular-nums">{i.quantity}</td>
                <td className="py-2">
                  <span aria-hidden className="inline-block size-4 border border-black" />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-4">{t("slipTotal", { count: copies(o) })}</p>
      </section>
    </>
  );
}
