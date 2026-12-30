// zod-free (client pages): admin orders, customers and audit helpers (Phase 9). REST shapes: T9a hand-off.
import type { AdminOrderView } from "@repo/contracts";
import {
  ADMIN_ORDER_VIEWS,
  type AdminOrderTab,
  canTransition,
  NEXT_ORDER_STATUS,
  ORDER_STATUS_ROLES,
  type OrderStatus,
  type Role,
  type StaffOrderTarget,
} from "@repo/contracts/constants";
import type { BadgeTone } from "@/components/ui/badge";

export const ORDER_TABS = Object.keys(ADMIN_ORDER_VIEWS) as AdminOrderTab[];
/** TanStack Query keys: the sidebar's to-do counts and the orders lists (refetched after a status change). */
export const TODO_KEY = ["admin-todo"];
export const ORDERS_KEY = ["admin-orders"];
export const ADMIN_PAGE_SIZE = 50;

type Params = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (typeof v === "string" ? v.trim().slice(0, 100) : "");
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const day = (v: string | string[] | undefined) => (DAY.test(one(v)) ? one(v) : "");

/** Today in store time (Africa/Douala, UTC+1 all year), YYYY-MM-DD: the admin date filters are store days. */
export const storeToday = (now = Date.now()) => new Date(now + 3_600_000).toISOString().slice(0, 10);
/** The store day `n` days before `d` (YYYY-MM-DD). */
export const daysBefore = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

// ---- Orders index: tabs + filters, kept in the URL so Back from an order returns to the same list ----

export interface OrderFilters {
  view: AdminOrderTab;
  q: string;
  /** Store days on the order date, inclusive ("" = open). */
  from: string;
  to: string;
  region: string;
  customerId: string;
}
export const NO_ORDER_FILTERS: OrderFilters = { view: "all", q: "", from: "", to: "", region: "", customerId: "" };

/** URL search params -> filters; anything unknown or malformed is dropped (the gateway would answer 400). */
export function parseOrderFilters(sp: Params): OrderFilters {
  const view = one(sp.view) as AdminOrderTab;
  let from = day(sp.from);
  let to = day(sp.to);
  if (from && to && from > to) [from, to] = [to, from];
  return { view: ORDER_TABS.includes(view) ? view : "all", q: one(sp.q), from, to, region: one(sp.region), customerId: one(sp.customerId) };
}

/** Filters (+ cursor/limit for the API) as a query string without the defaults: the page URL and the GET /admin/orders query. */
export function orderSearch(f: OrderFilters, extra: { cursor?: string; limit?: number } = {}): string {
  const qs = new URLSearchParams();
  if (f.view !== "all") qs.set("view", f.view);
  for (const k of ["q", "from", "to", "region", "customerId"] as const) if (f[k]) qs.set(k, f[k]);
  if (extra.cursor) qs.set("cursor", extra.cursor);
  if (extra.limit) qs.set("limit", String(extra.limit));
  return qs.toString();
}

/** Orders in a tab, from the per-status counts (which ignore the tab but honour every other filter). */
export function viewTotal(counts: Partial<Record<OrderStatus, number>>, view: AdminOrderTab): number {
  const statuses: readonly OrderStatus[] = ADMIN_ORDER_VIEWS[view];
  return Object.entries(counts).reduce((n, [s, c]) => n + (statuses.length === 0 || statuses.includes(s as OrderStatus) ? (c ?? 0) : 0), 0);
}

// ---- Customers index (F33): tabs All · Buyers · Never ordered, in the URL ----

export const CUSTOMER_TABS = ["all", "buyers", "never"] as const;
export interface CustomerFilters {
  view: (typeof CUSTOMER_TABS)[number];
  q: string;
  /** Buyers without a search: by total spent (default) or last order. */
  sort: "spent" | "recent";
  page: number;
}
export function parseCustomerFilters(sp: Params): CustomerFilters {
  const view = CUSTOMER_TABS.find((v) => v === one(sp.view)) ?? "all";
  const page = Number(one(sp.page));
  return { view, q: one(sp.q), sort: one(sp.sort) === "recent" ? "recent" : "spent", page: Number.isInteger(page) && page >= 1 && page <= 10_000 ? page : 1 };
}
export function customerSearch(f: CustomerFilters, pageSize?: number): string {
  const qs = new URLSearchParams();
  if (f.view !== "all") qs.set("view", f.view);
  if (f.q) qs.set("q", f.q);
  if (f.view === "buyers" && !f.q && f.sort !== "spent") qs.set("sort", f.sort);
  if (f.page > 1) qs.set("page", String(f.page));
  if (pageSize) qs.set("pageSize", String(pageSize));
  return qs.toString();
}

// ---- Badges (§11.6: payment and fulfilment badges never change meaning) ----

export type PaymentBadge = "paid" | "pending" | "expired" | "refunded";
export type FulfilmentBadge = "unfulfilled" | "processing" | "shipped" | "delivered" | "cancelled";
export const PAYMENT_TONE: Record<PaymentBadge, BadgeTone> = { paid: "success", pending: "warning", expired: "neutral", refunded: "neutral" };
export const FULFILMENT_TONE: Record<FulfilmentBadge, BadgeTone> = {
  unfulfilled: "warning",
  processing: "warning",
  shipped: "info",
  delivered: "success",
  cancelled: "neutral",
};

/** The order's payment badge and fulfilment badge; either is absent when it says nothing (e.g. an unpaid cancel has no payment badge). */
export function orderBadges(o: Pick<AdminOrderView, "status" | "paidAt">): { payment?: PaymentBadge; fulfilment?: FulfilmentBadge } {
  switch (o.status) {
    case "PENDING_PAYMENT":
      return { payment: "pending" };
    case "EXPIRED":
      return { payment: "expired" };
    case "PAID":
      return { payment: "paid", fulfilment: "unfulfilled" };
    case "PROCESSING":
      return { payment: "paid", fulfilment: "processing" };
    case "SHIPPED":
      return { payment: "paid", fulfilment: "shipped" };
    case "DELIVERED":
      return { payment: "paid", fulfilment: "delivered" };
    case "CANCELLED":
      return { payment: o.paidAt ? "paid" : undefined, fulfilment: "cancelled" };
    case "REFUNDED":
      return { payment: "refunded" };
  }
}

// ---- Status actions (role matrix: fulfilment ADMIN + INVENTORY_MANAGER, cancel ADMIN; the gateway enforces it too) ----

export const mayCancel = (status: OrderStatus, role: Role) => canTransition(status, "CANCELLED") && ORDER_STATUS_ROLES.CANCELLED.includes(role);

/** What this role can do on an order in this status: the next step (the primary button) and/or cancel ("More actions"). */
export function orderActions(status: OrderStatus, role: Role): { next?: StaffOrderTarget; cancel: boolean } {
  const next = NEXT_ORDER_STATUS[status];
  return { next: next && ORDER_STATUS_ROLES[next].includes(role) ? next : undefined, cancel: mayCancel(status, role) };
}

/** Roles that move orders along (the Orders list shows checkboxes only to them). */
export const canFulfil = (role: Role) => ORDER_STATUS_ROLES.PROCESSING.includes(role);

/** The bulk action for the selected orders: their common next step, or undefined when they differ or have none. */
export function bulkNext(statuses: OrderStatus[], role: Role): StaffOrderTarget | undefined {
  const next = statuses.length ? orderActions(statuses[0], role).next : undefined;
  return next && statuses.every((s) => orderActions(s, role).next === next) ? next : undefined;
}

// ---- Global search (top bar): where a query goes ----

const ISBN = /^97[89]\d{10}$/;
const ORDER_NUMBER = /^(cmd[-\s]?)?\d{1,6}$/i;

/**
 * The top bar's search: an order number or a phone -> Orders; an ISBN or a title -> Inventory (for roles with
 * books); a name -> Customers (support) or Orders (the recipient's name). Returns the page URL.
 */
export function searchTarget(raw: string, role: Role): string {
  const q = raw.trim().slice(0, 100);
  const compact = q.replace(/[\s-]/g, "");
  const books = role === "ADMIN" || role === "INVENTORY_MANAGER";
  const orders = `/admin/orders?${new URLSearchParams({ q })}`;
  if (ORDER_NUMBER.test(q) || /^\+?\d{6,}$/.test(compact.replace(/[.()]/g, ""))) {
    return ISBN.test(compact) && books ? `/admin/inventory?${new URLSearchParams({ q: compact })}` : orders;
  }
  if (books) return `/admin/inventory?${new URLSearchParams({ q })}`;
  if (role === "SUPPORT_AGENT") return `/admin/customers?${new URLSearchParams({ q })}`;
  return orders;
}

// ---- Audit log ----

/** The entities the audit viewer can filter on (GET /admin/audit `entity`). */
export const AUDIT_ENTITIES = ["Order", "Product", "ProductVariant", "Category", "BulkImportJob", "Location", "ShippingRate", "User", "Conversation"] as const;

export interface AuditFilters {
  actorId: string;
  entity: string;
  entityId: string;
  from: string;
  to: string;
}
export function parseAuditFilters(sp: Params): AuditFilters {
  const entity = one(sp.entity);
  let from = day(sp.from);
  let to = day(sp.to);
  if (from && to && from > to) [from, to] = [to, from];
  return { actorId: one(sp.actorId), entity: (AUDIT_ENTITIES as readonly string[]).includes(entity) ? entity : "", entityId: one(sp.entityId), from, to };
}
export function auditSearch(f: AuditFilters, cursor?: string): string {
  const qs = new URLSearchParams();
  for (const k of ["actorId", "entity", "entityId", "from", "to"] as const) if (f[k]) qs.set(k, f[k]);
  if (cursor) qs.set("cursor", cursor);
  return qs.toString();
}
/** Where an audit row's entity can be opened in the admin (undefined: no page for it). */
export function auditLink(entity: string, id: string): string | undefined {
  const e = encodeURIComponent(id);
  if (entity === "Order") return `/admin/orders/${e}`;
  if (entity === "Product") return `/admin/products/${e}`;
  if (entity === "Conversation") return `/admin/support?c=${e}`;
  if (entity === "Category") return "/admin/categories";
  if (entity === "Location" || entity === "ShippingRate") return "/admin/shipping";
  if (entity === "User") return "/admin/staff"; // staff accounts (customers are never audited: they change only their own data)
  if (entity === "BulkImportJob") return "/admin/imports";
}
/** A readable name for an audit row's entity, from its saved before/after (book title, staff name, place, category, order number). */
export function auditName(e: { before: unknown; after: unknown }): string | undefined {
  for (const v of [e.after, e.before]) {
    const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
    const name = [o.title, o.fullName, o.name, o.nameFr, o.number].find((x) => typeof x === "string" && x.trim());
    if (name) return name as string;
  }
}
/** "order.set_status" -> "order_set_status" (a message key: next-intl reads dots as nesting). */
export const actionKey = (action: string) => action.replace(/[^a-zA-Z0-9]/g, "_");

// ---- Home dashboard (F20) ----

/** Home's date ranges (days, ending today); ?days= in the URL. */
export const DASHBOARD_RANGES = [7, 30, 90] as const;
export const parseRange = (v: string | string[] | undefined) => DASHBOARD_RANGES.find((d) => String(d) === one(v)) ?? 30;

/** Y axis: ticks from 0 in clean steps (1, 2, 2.5 or 5 × 10^n), at most 5 intervals, the last one at or above `max`. */
export function niceTicks(max: number): number[] {
  if (max <= 0) return [0];
  const mag = Math.max(1, 10 ** Math.floor(Math.log10(max / 5))); // integer amounts: no step below 1
  const step = [1, 2, 2.5, 5, 10, 20].map((m) => m * mag).find((s) => Math.ceil(max / s) <= 5)!;
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, i) => Math.round(i * step));
}

/** A KPI's change vs the previous period: a ratio (0.12 = +12 %), or undefined when there is nothing to compare. */
export function change(now: number | null, before: number | null): number | undefined {
  if (now === null || before === null || before === 0) return undefined;
  return (now - before) / before;
}

/**
 * Home's setup guide (§11.6): add your first book · set delivery fees · make a test payment · invite a colleague.
 * Each step is done when the data shows it; the guide disappears once all four are.
 */
export const SETUP_STEPS = ["book", "delivery", "payment", "colleague"] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];
export const SETUP_LINKS: Record<SetupStep, string> = { book: "/admin/products/new", delivery: "/admin/shipping", payment: "/", colleague: "/admin/staff" };
/** Statuses that prove a successful payment (a paid order cancelled later is not counted: rare, and the next one will be). */
const PAID_STATUSES: OrderStatus[] = ["PAID", "PROCESSING", "SHIPPED", "DELIVERED", "REFUNDED"];
export function setupDone(d: {
  books: number;
  /** Delivery-fee changes in the audit log (one rate, or a bulk set on a place). */
  feeChanges: number;
  orderCounts: Partial<Record<OrderStatus, number>>;
  staff: { isActive: boolean }[];
}): Record<SetupStep, boolean> {
  return {
    book: d.books > 0,
    delivery: d.feeChanges > 0,
    payment: PAID_STATUSES.some((s) => (d.orderCounts[s] ?? 0) > 0),
    colleague: d.staff.filter((u) => u.isActive).length > 1,
  };
}
