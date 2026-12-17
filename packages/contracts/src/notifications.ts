import { z } from "zod";
import { NOTIFICATION_GROUPS, type NotificationGroup, type NotificationType, type OrderStatus, type PaymentChannel } from "./constants";

/** GET /admin/notifications?unread=1&group=payments&cursor=<id>&limit=20 (newest first). */
export const listNotificationsQuerySchema = z.object({
  unread: z.enum(["0", "1", "true", "false"]).optional().transform((v) => v === "1" || v === "true"),
  group: z.enum(Object.keys(NOTIFICATION_GROUPS) as [NotificationGroup, ...NotificationGroup[]]).optional(),
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

/** POST /admin/notifications/read: some ids, or all of the user's unread ones. */
export const markReadSchema = z.union([z.object({ ids: z.array(z.string().uuid()).min(1).max(100) }).strict(), z.object({ all: z.literal(true) }).strict()]);

/** PUT /admin/notification-preferences (all three, the effective values GET returned). */
export const emailPreferencesSchema = z.object({ orders: z.boolean(), payments: z.boolean(), stock: z.boolean() }).strict();
export type EmailPreferences = z.infer<typeof emailPreferencesSchema>;

export interface NotificationView {
  id: string;
  type: NotificationType;
  /** In the recipient's locale at creation time. */
  title: string;
  body: string;
  /** The event's fields (orderId, number, paymentId, totalXaf, variantId, isbn13, title, available...) and `link` (an admin path). */
  data: Record<string, unknown> & { link?: string };
  readAt?: string;
  createdAt: string;
}
export interface NotificationPage {
  items: NotificationView[];
  /** Pass as `cursor` for the next page; absent on the last page. */
  nextCursor?: string;
  unread: number;
}

/** /me "order.status_changed". */
export interface MeOrderEvent {
  orderId: string;
  number: string;
  from: OrderStatus | null;
  to: OrderStatus;
  paymentId?: string;
}
/** /me "payment.succeeded" / "payment.failed": refetch GET /me/payments/:paymentId for the full view. */
export interface MePaymentEvent {
  paymentId: string;
  orderId: string;
  orderNumber: string;
  channel: PaymentChannel;
  status?: "FAILED" | "EXPIRED";
  needsRefund?: boolean;
}

/** GET /admin/notifications/counts: per centre tab. */
export interface NotificationCounts {
  all: { unread: number; total: number };
  groups: Record<NotificationGroup, { unread: number; total: number }>;
}
