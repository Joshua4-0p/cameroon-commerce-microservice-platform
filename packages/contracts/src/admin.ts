import { z } from "zod";
import { ADMIN_ORDER_VIEWS, ORDER_STATUSES, type OrderStatus, type PaymentChannel, type PaymentStatus, type Role, STAFF_ORDER_TARGETS, STORE_UTC_OFFSET } from "./constants";
import { staffEmailSchema } from "./auth";
import type { OrderView } from "./orders";

// ---- Admin operations, customers, dashboard and audit log (Phase 9: F09, F20, F24, F33) ----

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD").refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)), "Not a date");
const optionalText = (max: number) => z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? undefined : v), z.string().trim().max(max).optional());
const pageNo = z.coerce.number().pipe(z.int().min(1).max(10_000)).default(1);

/** Start of a store day (Africa/Douala, UTC+1) as an instant. */
export const storeDayStart = (d: string) => new Date(`${d}T00:00:00.000${STORE_UTC_OFFSET}`);
/** [from 00:00, the day after `to` 00:00) in store time, as ISO instants; either side may be absent. */
export const storeDayRange = (from?: string, to?: string) => ({
  from: from ? storeDayStart(from).toISOString() : undefined,
  to: to ? new Date(storeDayStart(to).getTime() + 86_400_000).toISOString() : undefined,
});
/** Today in store time, YYYY-MM-DD. */
export const storeToday = (now = new Date()) => new Date(now.getTime() + 3_600_000).toISOString().slice(0, 10);

const statusList = z
  .string()
  .transform((s) => s.split(",").map((x) => x.trim()).filter(Boolean))
  .pipe(z.array(z.enum(ORDER_STATUSES)).max(ORDER_STATUSES.length));

/**
 * GET /admin/orders. `view` (a §11.6 tab) or `status` (comma list; wins over view). from/to: store days on the order
 * date, inclusive. q: order number ("CMD-00123", "123"), phone (recipient's, or the account's when it is a full
 * number), or the recipient's name. Newest first; `cursor` = the previous page's nextCursor.
 */
export const adminOrdersQuerySchema = z
  .object({
    view: z.enum(Object.keys(ADMIN_ORDER_VIEWS) as [keyof typeof ADMIN_ORDER_VIEWS]).optional(),
    status: statusList.optional(),
    from: day.optional(),
    to: day.optional(),
    region: optionalText(100),
    q: optionalText(100),
    customerId: optionalText(64),
    cursor: optionalText(200),
    limit: z.coerce.number().pipe(z.int().min(1).max(100)).default(50),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { path: ["to"], message: "to is before from" });

/** PATCH /admin/orders/:id/status. reason: required to cancel (shown to the customer in the order timeline). */
export const setOrderStatusSchema = z
  .object({
    status: z.enum(STAFF_ORDER_TARGETS),
    reason: optionalText(500),
    /** The status the page showed: if the order changed meanwhile the call fails (409 STATUS_CHANGED) instead of skipping a step. */
    expectedStatus: z.enum(ORDER_STATUSES).optional(),
  })
  .refine((v) => v.status !== "CANCELLED" || !!v.reason, { path: ["reason"], message: "Say why the order is cancelled" });
export type SetOrderStatusInput = z.input<typeof setOrderStatusSchema>;

/** GET /admin/customers: tabs All customers · Buyers · Never ordered (F33). sort applies to buyers without q. */
export const CUSTOMER_VIEWS = ["all", "buyers", "never"] as const;
export const customersQuerySchema = z.object({
  view: z.enum(CUSTOMER_VIEWS).default("all"),
  q: optionalText(100),
  sort: z.enum(["spent", "recent"]).default("spent"),
  page: pageNo,
  pageSize: z.coerce.number().pipe(z.int().min(1).max(100)).default(50),
});

/** GET /admin/dashboard: store days, inclusive; default the last 30 days. At most 366 days. */
export const dashboardQuerySchema = z
  .object({ from: day.optional(), to: day.optional() })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { path: ["to"], message: "to is before from" })
  .refine((v) => !v.from || Date.parse(`${v.to ?? storeToday()}T00:00:00Z`) - Date.parse(`${v.from}T00:00:00Z`) <= 365 * 86_400_000, {
    path: ["from"],
    message: "At most 366 days",
  });

/** GET /admin/audit (F24): newest first across services. from/to: store days, inclusive. */
export const auditQuerySchema = z
  .object({
    actorId: optionalText(64),
    entity: optionalText(64),
    entityId: optionalText(64),
    from: day.optional(),
    to: day.optional(),
    cursor: optionalText(200),
    limit: z.coerce.number().pipe(z.int().min(1).max(100)).default(50),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { path: ["to"], message: "to is before from" });

/** PATCH /admin/profile (own) and PATCH /admin/staff/:id (ADMIN): "" or null removes the email. */
export const updateProfileSchema = z.object({ email: staffEmailSchema });
export type UpdateProfileInput = z.input<typeof updateProfileSchema>;

// ---- Response shapes (for the admin pages) ----

export interface AdminOrderView extends OrderView {
  /** When it became PAID (kept after later statuses). */
  paidAt?: string;
  history: (OrderView["history"][number] & { actorId?: string })[];
}
export interface AdminOrderPage {
  items: AdminOrderView[];
  nextCursor?: string;
  /** Per status, for the same filters without the status/view (tab badges). Missing status = 0. */
  counts: Partial<Record<OrderStatus, number>>;
}
export interface PaymentAdminView {
  id: string;
  orderId: string;
  channel: PaymentChannel;
  status: PaymentStatus;
  amountXaf: number;
  chargedXaf: number;
  payerPhone: string;
  providerReference?: string;
  failureReason?: string;
  needsRefund: boolean;
  orderPaid: boolean;
  createdAt: string;
}
export interface PersonView {
  id: string;
  fullName: string;
  phone: string;
  email?: string;
  role: Role;
  locale: string;
  isActive: boolean;
  createdAt: string;
}
export interface AdminOrderDetail {
  order: AdminOrderView;
  /** Every payment attempt, newest first. */
  payments: PaymentAdminView[];
  /** The account that placed it (null if it no longer exists). */
  customer: PersonView | null;
  /** Names of the staff/customers in the history (actorId -> name). */
  actors: Record<string, string>;
}
export interface CustomerStatsView {
  ordersCount: number;
  totalSpentXaf: number;
  lastOrderAt?: string;
}
export type CustomerRow = PersonView & CustomerStatsView;
export interface CustomerPageResponse {
  items: CustomerRow[];
  total: number;
  page: number;
  pageSize: number;
  counts: { all: number; buyers: number; never: number };
}
export interface CustomerDetail {
  customer: PersonView;
  stats: CustomerStatsView & { averageBasketXaf: number };
  /** The 20 newest orders (all statuses); more: GET /admin/orders?customerId=. */
  orders: AdminOrderView[];
  addresses: unknown[];
  /** Their chat conversations (newest activity first), for "Open conversation" links. */
  conversations: { id: string; status: string; lastMessageAt: string }[];
}
export interface TodoCounts {
  /** PAID + PROCESSING. */
  ordersToShip: number;
  /** Payments waiting for the customer's approval now. */
  paymentsPending: number;
  /** Payments flagged for a refund (stays until refunds exist, F29). */
  refundsNeeded: number;
  lowStock: number;
  outOfStock: number;
  /** null for roles outside chat (INVENTORY_MANAGER). */
  unassignedChats: number | null;
}
export interface DashboardView {
  from: string;
  to: string;
  kpis: {
    revenueXaf: number;
    orders: number;
    averageBasketXaf: number;
    /** successful / (successful + failed + expired) payment attempts; null when there were none. */
    paymentSuccessRate: number | null;
    previous: { revenueXaf: number; orders: number; averageBasketXaf: number; paymentSuccessRate: number | null };
  };
  /** Every day of the range (0 when no sales), oldest first. */
  days: { date: string; revenueXaf: number; orders: number }[];
  topProducts: { productId: string; title: string; imageUrl?: string; quantity: number; revenueXaf: number }[];
  regions: { region: string; orders: number; revenueXaf: number }[];
  payments: { successful: number; failed: number; expired: number };
  lowStockItems: unknown[];
  recentOrders: AdminOrderView[];
  todo: TodoCounts;
}
export interface AuditEntryView {
  id: string;
  /** auth | catalog | orders | messaging */
  source: string;
  actorId: string;
  actorName?: string;
  action: string;
  entity: string;
  entityId: string;
  before: unknown;
  after: unknown;
  createdAt: string;
}
export interface AuditPage {
  items: AuditEntryView[];
  nextCursor?: string;
}
