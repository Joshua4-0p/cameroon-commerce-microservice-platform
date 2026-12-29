import type { Metadata } from "next";
import type { CustomerDetail, SavedAddress } from "@repo/contracts";
import Link from "next/link";
import { forbidden, unstable_rethrow } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { DetailsColumns, DetailsHeader } from "@/components/admin/details-layout";
import { OrderBadges } from "@/components/admin/order-badges";
import { Badge } from "@/components/ui/badge";
import { Card, CardTitle } from "@/components/ui/card";
import { canOpen } from "@/lib/admin-nav";
import { formatXaf, languageName } from "@/lib/format";
import { locName } from "@/lib/locations";
import { formatDate, formatDateTime } from "@/lib/orders";
import { formatPhone, phoneDigits } from "@/lib/phone";
import { gatewayGet, getSession } from "@/lib/session";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("adminOrders"))("customer") };
}

const ORDERS_SHOWN = 20; // the gateway returns the 20 newest

/**
 * One customer (§11.6 details shape, F33): stat cards (paid orders, total spent, average basket), order history
 * linking to each order, contact info and language, saved addresses, their chat conversations. Server-rendered.
 */
export default async function AdminCustomerPage({ params }: PageProps<"/admin/customers/[id]">) {
  const [{ id }, { user }, t, locale] = await Promise.all([params, getSession(), getTranslations("adminCustomers"), getLocale()]);
  if (!user || !canOpen(user.role, "/admin/customers")) forbidden();
  const header = (title: string) => <DetailsHeader backHref="/admin/customers" backLabel={t("back")} title={title} />;
  let detail: CustomerDetail | null;
  try {
    detail = await gatewayGet<CustomerDetail>(`/admin/customers/${encodeURIComponent(id)}`);
  } catch (e) {
    unstable_rethrow(e); // Next's own interruptions (e.g. the prerender pass ending) are not outages
    console.error("admin customer unavailable", e);
    return (
      <>
        {header(t("title"))}
        <p role="alert" className="text-danger">
          {t("loadError")}{" "}
          <a href={`/admin/customers/${encodeURIComponent(id)}`} className="font-medium underline underline-offset-4">
            {t("retry")}
          </a>
        </p>
      </>
    );
  }
  if (!detail)
    return (
      <>
        {header(t("title"))}
        <p>{t("notFound")}</p>
      </>
    );

  const { customer: c, stats, orders, conversations } = detail;
  const addresses = detail.addresses as SavedAddress[];
  const phone = (p: string) => formatPhone(phoneDigits(p));
  const stat = (label: string, value: string) => (
    <div className="rounded-lg border border-border bg-background p-4">
      <p className="text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl tabular-nums">{value}</p>
    </div>
  );

  return (
    <>
      <DetailsHeader
        backHref="/admin/customers"
        backLabel={t("back")}
        title={c.fullName}
        badges={!c.isActive && <Badge tone="neutral">{t("inactive")}</Badge>}
      />
      <p className="-mt-4 mb-6 text-muted-foreground">{t("since", { date: formatDate(c.createdAt, locale) })}</p>
      <DetailsColumns
        main={
          <>
            <section aria-label={t("statsTitle")} className="flex flex-col gap-2">
              <div className="grid gap-3 sm:grid-cols-3">
                {stat(t("orders"), new Intl.NumberFormat(locale).format(stats.ordersCount))}
                {stat(t("spent"), formatXaf(stats.totalSpentXaf))}
                {stat(t("averageBasket"), formatXaf(stats.averageBasketXaf))}
              </div>
              <p className="text-muted-foreground">{t("statsHelp")}</p>
            </section>

            <Card className="px-0 pb-2">
              <div className="flex flex-wrap items-center justify-between gap-2 px-6">
                <CardTitle className="text-base font-medium">{t("historyTitle")}</CardTitle>
                {orders.length >= ORDERS_SHOWN && (
                  <Link href={`/admin/orders?customerId=${c.id}`} className="underline underline-offset-4 hover:text-brand-700">
                    {t("allOrders")}
                  </Link>
                )}
              </div>
              {orders.length === 0 ? (
                <p className="px-6 pb-4 text-muted-foreground">{t("noOrders")}</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-y border-border bg-muted text-muted-foreground">
                      <tr>
                        <th className="h-10 px-6 font-medium">{t("order")}</th>
                        <th className="hidden h-10 px-3 font-medium sm:table-cell">{t("date")}</th>
                        <th className="h-10 px-3 font-medium">{t("status")}</th>
                        <th className="h-10 px-6 text-right font-medium">{t("total")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {orders.map((o) => (
                        <tr key={o.id} className="h-12 border-b border-border last:border-0">
                          <td className="px-6">
                            <Link href={`/admin/orders/${o.id}`} className="font-medium whitespace-nowrap underline-offset-4 hover:underline">
                              {o.number}
                            </Link>
                          </td>
                          <td className="hidden px-3 whitespace-nowrap text-muted-foreground sm:table-cell">{formatDateTime(o.createdAt, locale)}</td>
                          <td className="px-3 py-2">
                            <OrderBadges order={o} />
                          </td>
                          <td className="px-6 text-right whitespace-nowrap tabular-nums">{formatXaf(o.totalXaf)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </>
        }
        side={
          <>
            <Card>
              <CardTitle className="text-base font-medium">{t("contactTitle")}</CardTitle>
              <dl className="flex flex-col gap-2">
                <div>
                  <dt className="text-muted-foreground">{t("phone")}</dt>
                  <dd className="tabular-nums">{phone(c.phone)}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{t("email")}</dt>
                  <dd className="break-all">{c.email ?? "—"}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{t("language")}</dt>
                  <dd>{languageName(c.locale, locale)}</dd>
                </div>
                {stats.lastOrderAt && (
                  <div>
                    <dt className="text-muted-foreground">{t("lastOrder")}</dt>
                    <dd>{formatDate(stats.lastOrderAt, locale)}</dd>
                  </div>
                )}
              </dl>
            </Card>

            <Card>
              <CardTitle className="text-base font-medium">{t("conversationsTitle")}</CardTitle>
              {conversations.length === 0 ? (
                <p className="text-muted-foreground">{t("noConversations")}</p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {conversations.map((cv) => (
                    <li key={cv.id} className="flex flex-wrap items-center gap-2">
                      <Link href={`/admin/support?c=${cv.id}`} className="underline underline-offset-4 hover:text-brand-700">
                        {t("conversationOn", { date: formatDateTime(cv.lastMessageAt, locale) })}
                      </Link>
                      {cv.status === "CLOSED" && <Badge tone="neutral">{t("closed")}</Badge>}
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card>
              <CardTitle className="text-base font-medium">{t("addressesTitle")}</CardTitle>
              {addresses.length === 0 ? (
                <p className="text-muted-foreground">{t("noAddresses")}</p>
              ) : (
                <ul className="flex flex-col divide-y divide-border">
                  {addresses.map((a) => (
                    <li key={a.id} className="flex flex-col gap-0.5 py-3 first:pt-0 last:pb-0">
                      <p className="flex flex-wrap items-center gap-2 font-medium">
                        {a.label || a.recipientName}
                        {a.isDefault && <Badge tone="neutral">{t("default")}</Badge>}
                      </p>
                      {a.label && <p>{a.recipientName}</p>}
                      <p className="tabular-nums">{phone(a.recipientPhone)}</p>
                      <p>
                        {[a.quarter ? locName(a.quarter, locale) : a.quarterText, locName(a.city, locale), locName(a.region, locale)].filter(Boolean).join(", ")}
                      </p>
                      {a.landmark && <p className="text-muted-foreground">{t("landmark", { landmark: a.landmark })}</p>}
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </>
        }
      />
    </>
  );
}
