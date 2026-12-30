import { unstable_rethrow } from "next/navigation";
import type { OrderPageResponse } from "@repo/contracts";
import { ChevronRight, Package } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { BackLink, LoadError, OrderStatusBadge } from "@/components/account/orders";
import { buttonVariants } from "@/components/ui/button";
import { MY_ORDERS_PATH } from "@/lib/cart";
import { formatXaf } from "@/lib/format";
import { copies, formatDate } from "@/lib/orders";
import { gatewayGet } from "@/lib/session";

const PAGE_SIZE = 10;

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("orders"))("title") };
}

/** Account > My orders (F04): newest first, number, date, status, copies and total; 10 per page. */
export default async function OrdersPage({ searchParams }: PageProps<"/account/orders">) {
  const [sp, t, locale] = await Promise.all([searchParams, getTranslations("orders"), getLocale()]);
  const page = Math.min(10_000, Math.max(1, Number.parseInt(String(sp.page ?? "1"), 10) || 1));
  let data: OrderPageResponse | null = null;
  let failed = false;
  try {
    data = await gatewayGet<OrderPageResponse>(`${MY_ORDERS_PATH}?page=${page}&pageSize=${PAGE_SIZE}`);
  } catch (e) {
    unstable_rethrow(e); // Next's own interruptions (e.g. the prerender pass ending) are not outages
    console.error("orders unavailable", e);
    failed = true;
  }
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const pageLink = "rounded-full border border-border px-4 py-2 text-sm outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring";

  return (
    <div className="flex max-w-4xl flex-col gap-8">
      <div>
        <BackLink href="/account" label={t("backToAccount")} />
        <h1 className="mt-4 text-[28px] md:text-[40px]">{t("title")}</h1>
      </div>
      {failed || !data ? (
        <LoadError href={`/account/orders?page=${page}`} />
      ) : data.items.length === 0 ? (
        <div className="flex flex-col items-center gap-4 rounded-3xl bg-muted px-6 py-14 text-center">
          <Package className="size-12 text-muted-foreground" strokeWidth={1} aria-hidden />
          <p className="text-muted-foreground">{t(page > 1 ? "emptyPage" : "empty")}</p>
          <Link href={page > 1 ? "/account/orders" : "/"} className={buttonVariants({ variant: "secondary" })}>
            {t(page > 1 ? "firstPage" : "startShopping")}
          </Link>
        </div>
      ) : (
        <>
          <ul className="flex flex-col gap-3">
            {data.items.map((o) => (
              <li key={o.id}>
                <Link
                  href={`/account/orders/${o.id}`}
                  className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1 rounded-xl border border-border p-4 outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring sm:grid-cols-[1fr_auto_auto_auto] md:p-5"
                >
                  <span className="flex flex-col">
                    <span className="font-medium">{t("number", { number: o.number })}</span>
                    <span className="text-sm text-muted-foreground">
                      <time dateTime={o.createdAt}>{formatDate(o.createdAt, locale)}</time>
                      {" · "}
                      {t("copies", { count: copies(o) })}
                    </span>
                  </span>
                  <span className="justify-self-end sm:justify-self-auto">
                    <OrderStatusBadge status={o.status} />
                  </span>
                  <span className="font-medium tabular-nums">{formatXaf(o.totalXaf)}</span>
                  <ChevronRight aria-hidden strokeWidth={1.5} className="hidden size-5 sm:block" />
                </Link>
              </li>
            ))}
          </ul>
          {pages > 1 && (
            <nav aria-label={t("pagination")} className="flex items-center justify-between gap-4">
              {page > 1 ? (
                <Link href={`/account/orders?page=${page - 1}`} className={pageLink}>
                  {t("previous")}
                </Link>
              ) : (
                <span />
              )}
              <p className="text-sm text-muted-foreground">{t("pageOf", { page, pages })}</p>
              {page < pages ? (
                <Link href={`/account/orders?page=${page + 1}`} className={pageLink}>
                  {t("next")}
                </Link>
              ) : (
                <span />
              )}
            </nav>
          )}
        </>
      )}
    </div>
  );
}
