import type { OrderStatusChangeView } from "@repo/contracts";
import type { OrderStatus } from "@repo/contracts/constants";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { formatDateTime, STATUS_TONE } from "@/lib/orders";
import { cn } from "@/lib/utils";

// Account > My orders (F04, U4). Server components: no client JS beyond the account layout's.

export function OrderStatusBadge({ status }: { status: OrderStatus }) {
  const t = useTranslations("orders");
  return <Badge tone={STATUS_TONE[status]}>{t(`status.${status}`)}</Badge>;
}

/** Status timeline, oldest first: what happened, and when (Douala time, in the page's language). */
export function OrderTimeline({ history }: { history: OrderStatusChangeView[] }) {
  const t = useTranslations("orders");
  const locale = useLocale();
  return (
    <ol className="flex flex-col gap-5 border-l border-border pl-6">
      {history.map((h, i) => (
        <li key={`${h.toStatus}-${h.at}`} className="relative">
          <span
            aria-hidden
            className={cn("absolute top-1.5 -left-[31px] size-3 rounded-full ring-4 ring-background", i === history.length - 1 ? "bg-black" : "bg-neutral-200")}
          />
          <p className="font-medium">{t(`timeline.${h.toStatus}`)}</p>
          <p className="text-sm text-muted-foreground">
            <time dateTime={h.at}>{formatDateTime(h.at, locale)}</time>
          </p>
          {/* the bookshop's reason for a cancel (written by staff for the customer); other reasons are internal */}
          {h.toStatus === "CANCELLED" && h.reason && <p className="mt-1 text-sm break-words">{t("cancelReason", { reason: h.reason })}</p>}
        </li>
      ))}
    </ol>
  );
}

export function BackLink({ href, label }: { href: string; label: string }) {
  return (
    <Link href={href} className="inline-flex items-center gap-2 text-sm underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring [&_svg]:size-4">
      <ArrowLeft aria-hidden strokeWidth={1.5} />
      {label}
    </Link>
  );
}

/** A page that could not be read: say so and offer a reload (U5). */
export function LoadError({ href }: { href: string }) {
  const t = useTranslations("orders");
  return (
    <div role="alert" className="flex flex-col items-start gap-3">
      <p className="text-danger">{t("loadError")}</p>
      {/* a full reload, so the server reads again */}
      <a href={href} className="text-sm font-medium underline underline-offset-4 hover:text-brand-700">
        {t("retry")}
      </a>
    </div>
  );
}
