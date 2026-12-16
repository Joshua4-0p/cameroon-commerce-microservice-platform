import type { OrderView } from "@repo/contracts";
import type { OrderStatus } from "@repo/contracts/constants";
import type { BadgeTone } from "@/components/ui/badge";

/** Badge colours keep their §11.6 meaning: pending/to do amber, shipped blue, paid/delivered green, closed grey. */
export const STATUS_TONE: Record<OrderStatus, BadgeTone> = {
  PENDING_PAYMENT: "warning",
  PAID: "success",
  PROCESSING: "warning",
  SHIPPED: "info",
  DELIVERED: "success",
  CANCELLED: "neutral",
  EXPIRED: "neutral",
  REFUNDED: "neutral",
};

// Customers are in Cameroon: times read in Douala time whatever the server's clock zone.
const TZ = "Africa/Douala";
export const formatDateTime = (iso: string, locale: string) =>
  new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: TZ }).format(new Date(iso));
export const formatDate = (iso: string, locale: string) => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: TZ }).format(new Date(iso));
export const formatTime = (iso: string, locale: string) => new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone: TZ }).format(new Date(iso));

/** Copies in the order. */
export const copies = (o: Pick<OrderView, "items">) => o.items.reduce((n, i) => n + i.quantity, 0);

/** The payment window is still open (PENDING_PAYMENT before expiresAt; the sweeper may lag a few seconds). */
export const awaitingPayment = (o: Pick<OrderView, "status" | "expiresAt">, now = Date.now()) =>
  o.status === "PENDING_PAYMENT" && Date.parse(o.expiresAt) > now;
