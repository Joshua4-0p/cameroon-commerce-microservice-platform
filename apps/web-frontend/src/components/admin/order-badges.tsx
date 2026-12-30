import type { AdminOrderView } from "@repo/contracts";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { FULFILMENT_TONE, orderBadges, PAYMENT_TONE } from "@/lib/admin-orders";

/** An order's payment badge and fulfilment badge (§11.6 meanings). Server and client components alike. */
export function OrderBadges({ order, className }: { order: Pick<AdminOrderView, "status" | "paidAt">; className?: string }) {
  const t = useTranslations("adminOrders");
  const b = orderBadges(order);
  return (
    <span className={className ?? "flex flex-wrap gap-1.5"}>
      {b.payment && <Badge tone={PAYMENT_TONE[b.payment]}>{t(`payment.${b.payment}`)}</Badge>}
      {b.fulfilment && <Badge tone={FULFILMENT_TONE[b.fulfilment]}>{t(`fulfilment.${b.fulfilment}`)}</Badge>}
    </span>
  );
}
