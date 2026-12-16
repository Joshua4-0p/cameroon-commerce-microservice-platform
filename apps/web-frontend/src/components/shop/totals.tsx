import { useTranslations } from "next-intl";
import { formatXaf } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * Subtotal + delivery + total (U4: visible before sign-in). `feeXaf` null = no place chosen yet: the total then says
 * it excludes delivery. `estimated` = a quote, not yet the order's own fee. Server and client components alike.
 */
export function Totals({
  subtotalXaf,
  feeXaf,
  estimated = false,
  className,
}: {
  subtotalXaf: number;
  feeXaf: number | null;
  estimated?: boolean;
  className?: string;
}) {
  const t = useTranslations("cart");
  return (
    <dl className={cn("grid grid-cols-[1fr_auto] gap-y-2 text-sm [&_dd]:pl-4", className)}>
      <dt className="text-muted-foreground">{t("subtotal")}</dt>
      <dd className="text-right tabular-nums">{formatXaf(subtotalXaf)}</dd>
      <dt className="text-muted-foreground">{t(estimated ? "deliveryEstimated" : "delivery")}</dt>
      <dd className="text-right tabular-nums">{feeXaf === null ? t("deliveryUnknown") : formatXaf(feeXaf)}</dd>
      <dt className="border-t border-border pt-3 text-base font-medium">{t(feeXaf === null ? "totalWithoutDelivery" : estimated ? "totalEstimated" : "total")}</dt>
      <dd className="border-t border-border pt-3 text-right text-base font-medium tabular-nums">{formatXaf(subtotalXaf + (feeXaf ?? 0))}</dd>
    </dl>
  );
}
