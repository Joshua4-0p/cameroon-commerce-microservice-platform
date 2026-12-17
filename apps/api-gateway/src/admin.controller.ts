import { Body, Controller, ForbiddenException, Get, Header, Inject, Injectable, type OnModuleInit, Param, Patch, Query } from "@nestjs/common";
import type { ClientGrpc } from "@nestjs/microservices";
import {
  ADMIN_ORDER_VIEWS,
  adminOrdersQuerySchema,
  type AdminOrderDetail,
  type AdminOrderPage,
  type AdminOrderView,
  type AuditEntryView,
  type AuditPage,
  auditQuerySchema,
  CHAT_STAFF_ROLES,
  type CustomerDetail,
  type CustomerPageResponse,
  type CustomerRow,
  customersQuerySchema,
  dashboardQuerySchema,
  type DashboardView,
  ORDER_STATUS_ROLES,
  type PaymentAdminView,
  type PersonView,
  phoneSchema,
  type Role,
  setOrderStatusSchema,
  STAFF_ROLES,
  storeDayRange,
  storeToday,
  type TodoCounts,
  type z,
} from "@repo/contracts";
import { auth, chat, order, payment, product } from "@repo/proto";
import { firstValueFrom, type Observable } from "rxjs";
import { type AuthedUser, CurrentUser, Roles } from "./auth.guard";
import { ZodPipe } from "./zod.pipe";

const get = <T>(o: Observable<T>) => firstValueFrom(o);
const DAY_MS = 86_400_000;

/** The gRPC clients the Phase 9 admin routes combine (no cross-service joins: batches by id). */
@Injectable()
export class AdminClients implements OnModuleInit {
  auth!: auth.AuthServiceClient;
  orders!: order.OrderServiceClient;
  products!: product.ProductServiceClient;
  payments!: payment.PaymentServiceClient;
  chat!: chat.ChatServiceClient;

  constructor(
    @Inject("auth") private readonly a: ClientGrpc,
    @Inject("order") private readonly o: ClientGrpc,
    @Inject("product") private readonly p: ClientGrpc,
    @Inject("payment") private readonly pay: ClientGrpc,
    @Inject("chat") private readonly c: ClientGrpc,
  ) {}

  onModuleInit() {
    this.auth = this.a.getService(auth.AUTH_SERVICE_NAME);
    this.orders = this.o.getService(order.ORDER_SERVICE_NAME);
    this.products = this.p.getService(product.PRODUCT_SERVICE_NAME);
    this.payments = this.pay.getService(payment.PAYMENT_SERVICE_NAME);
    this.chat = this.c.getService(chat.CHAT_SERVICE_NAME);
  }

  /** People by id (names for lists, history and the audit log). */
  async people(ids: (string | undefined)[]): Promise<Map<string, PersonView>> {
    const unique = [...new Set(ids.filter((id): id is string => !!id))];
    if (!unique.length) return new Map();
    const { items } = await get(this.auth.listUsersByIds({ ids: unique }));
    return new Map(items.map((u) => [u.id, toPerson(u)]));
  }
}

const toPerson = (u: auth.UserSummary): PersonView => ({
  id: u.id,
  fullName: u.fullName,
  phone: u.phone,
  email: u.email,
  role: u.role as Role,
  locale: u.locale,
  isActive: u.isActive,
  createdAt: u.createdAt,
});
/** Who sees customers' personal data (F33, Phase 10 privacy review). */
const CUSTOMER_ROLES: Role[] = ["ADMIN", "SUPPORT_AGENT"];
const asOrder = (o: order.Order) => o as unknown as AdminOrderView;
const toPayment = (p: payment.Payment): PaymentAdminView => ({
  id: p.id,
  orderId: p.orderId,
  channel: p.channel as PaymentAdminView["channel"],
  status: p.status as PaymentAdminView["status"],
  amountXaf: p.amountXaf,
  chargedXaf: p.chargedXaf,
  payerPhone: p.payerPhone,
  providerReference: p.providerReference,
  failureReason: p.failureReason,
  needsRefund: p.needsRefund,
  orderPaid: p.orderPaid,
  createdAt: p.createdAt,
});

/**
 * Orders for staff (F09, §11.6 index + details). Every staff role reads; fulfilment steps: ADMIN and
 * INVENTORY_MANAGER; cancel: ADMIN only (ORDER_STATUS_ROLES). Changes go through order-service's transition().
 */
@Controller("admin/orders")
@Roles(...STAFF_ROLES)
export class AdminOrdersController {
  constructor(private readonly svc: AdminClients) {}

  @Get()
  @Header("Cache-Control", "no-store")
  async list(@Query(new ZodPipe(adminOrdersQuerySchema)) q: z.output<typeof adminOrdersQuerySchema>): Promise<AdminOrderPage> {
    const statuses = q.status ?? (q.view ? [...ADMIN_ORDER_VIEWS[q.view]] : []);
    const range = storeDayRange(q.from, q.to);
    // A full phone number may be the account's rather than the recipient's: add that account's orders.
    const phone = q.q ? phoneSchema.safeParse(q.q) : undefined;
    const userIds = phone?.success
      ? (await get(this.svc.auth.listCustomers({ search: phone.data, page: 1, pageSize: 20, onlyIds: [], restrictToIds: false, excludeIds: [] }))).items.map((u) => u.id)
      : [];
    const page = await get(
      this.svc.orders.adminListOrders({ statuses, from: range.from, to: range.to, region: q.region, search: q.q, userIds, userId: q.customerId, cursor: q.cursor, limit: q.limit }),
    );
    return { items: page.items.map(asOrder), nextCursor: page.nextCursor, counts: page.counts };
  }

  /**
   * The order, every payment attempt, the customer and the names of everyone in its history. The account's email is
   * personal data for the customer roles only (F33): an INVENTORY_MANAGER gets the customer without it.
   */
  @Get(":id")
  @Header("Cache-Control", "no-store")
  async detail(@CurrentUser() user: AuthedUser, @Param("id") id: string): Promise<AdminOrderDetail> {
    const o = await get(this.svc.orders.getOrder({ id }));
    const [payments, people] = await Promise.all([get(this.svc.payments.listPaymentsByOrderIds({ ids: [o.id] })), this.svc.people([o.userId, ...o.history.map((h) => h.actorId)])]);
    const customer = people.get(o.userId);
    return {
      order: asOrder(o),
      payments: payments.items.map(toPayment),
      customer: customer ? (CUSTOMER_ROLES.includes(user.role) ? customer : { ...customer, email: undefined }) : null,
      actors: Object.fromEntries([...people.values()].map((p) => [p.id, p.fullName])),
    };
  }

  /** 409 when the step is not allowed from the current status (or it changed since `expectedStatus`); 403 by role. */
  @Patch(":id/status")
  async setStatus(@CurrentUser() user: AuthedUser, @Param("id") id: string, @Body(new ZodPipe(setOrderStatusSchema)) b: z.output<typeof setOrderStatusSchema>): Promise<AdminOrderView> {
    if (!ORDER_STATUS_ROLES[b.status].includes(user.role)) throw new ForbiddenException("Your role cannot do this", "PERMISSION_DENIED");
    return asOrder(await get(this.svc.orders.setOrderStatus({ orderId: id, status: b.status, actorId: user.id, reason: b.reason, expectedStatus: b.expectedStatus })));
  }
}

const NO_STATS = { ordersCount: 0, totalSpentXaf: 0, lastOrderAt: undefined };
const withStats = (p: PersonView, s?: order.CustomerStats): CustomerRow => ({ ...p, ...(s ? { ordersCount: s.ordersCount, totalSpentXaf: s.totalSpentXaf, lastOrderAt: s.lastOrderAt } : NO_STATS) });

/**
 * Customers (F33): role CUSTOMER accounts only; ADMIN and SUPPORT_AGENT (personal data, Phase 10 privacy review).
 * All: pages through auth, stats by batch. Buyers: pages through order-service's CustomerStats (staff excluded), names
 * by batch; with a search, auth restricted to the buyer ids (newest sign-ups first). Never ordered: auth minus every
 * buyer id (ListBuyerIds, one array parameter). Tab counts: all and never from auth, buyers = all - never.
 */
@Controller("admin/customers")
@Roles(...CUSTOMER_ROLES)
export class AdminCustomersController {
  constructor(private readonly svc: AdminClients) {}

  @Get()
  @Header("Cache-Control", "no-store")
  async list(@Query(new ZodPipe(customersQuerySchema)) q: z.output<typeof customersQuerySchema>): Promise<CustomerPageResponse> {
    const { auth: a, orders } = this.svc;
    const buyerIds = (await get(orders.listBuyerIds({}))).ids;
    const customers = (r: Partial<auth.ListCustomersRequest>) =>
      get(a.listCustomers({ search: q.q, page: 1, pageSize: 1, onlyIds: [], restrictToIds: false, excludeIds: [], ...r }));
    const [all, never] = await Promise.all([customers({}), customers({ excludeIds: buyerIds })]);
    const counts = { all: all.total, never: never.total, buyers: all.total - never.total };

    if (q.view === "buyers" && !q.q) {
      const staff = (await get(a.listStaff({}))).items.map((u) => u.id);
      const page = await get(orders.listBuyers({ sort: q.sort, page: q.page, pageSize: q.pageSize, excludeUserIds: staff }));
      const people = await this.svc.people(page.items.map((s) => s.userId));
      const items = page.items.flatMap((s) => (people.has(s.userId) ? [withStats(people.get(s.userId)!, s)] : [])); // a deleted account drops out
      return { items, total: page.total, page: page.page, pageSize: page.pageSize, counts };
    }
    const page = await customers({
      page: q.page,
      pageSize: q.pageSize,
      restrictToIds: q.view === "buyers",
      onlyIds: q.view === "buyers" ? buyerIds : [],
      excludeIds: q.view === "never" ? buyerIds : [],
    });
    const stats = page.items.length ? (await get(orders.getCustomerStatsByIds({ ids: page.items.map((u) => u.id) }))).items : [];
    const byId = new Map(stats.map((s) => [s.userId, s]));
    return { items: page.items.map((u) => withStats(toPerson(u), byId.get(u.id))), total: page.total, page: page.page, pageSize: page.pageSize, counts };
  }

  /** 404 for staff accounts and unknown ids. stats = paid orders (the same numbers the order history adds up to). */
  @Get(":id")
  @Header("Cache-Control", "no-store")
  async detail(@CurrentUser() user: AuthedUser, @Param("id") id: string): Promise<CustomerDetail> {
    const customer = toPerson(await get(this.svc.auth.getCustomer({ id })));
    const [stats, orders, addresses, conversations] = await Promise.all([
      get(this.svc.orders.getCustomerStatsByIds({ ids: [id] })),
      get(this.svc.orders.adminListOrders({ userId: id, statuses: [], userIds: [], limit: 20 })),
      get(this.svc.orders.listAddresses({ userId: id })),
      get(this.svc.chat.listConversations({ userId: user.id, role: user.role, view: "all", customerId: id, page: 1, pageSize: 20 })),
    ]);
    const s = stats.items[0];
    return {
      customer,
      stats: { ...(s ? { ordersCount: s.ordersCount, totalSpentXaf: s.totalSpentXaf, lastOrderAt: s.lastOrderAt } : NO_STATS), averageBasketXaf: s?.ordersCount ? Math.round(s.totalSpentXaf / s.ordersCount) : 0 },
      orders: orders.items.map(asOrder),
      addresses: addresses.items,
      conversations: conversations.items.map((c) => ({ id: c.id, status: c.status, lastMessageAt: c.lastMessageAt })),
    };
  }
}

/** Every store day from..to inclusive, sales or 0 (the chart's x axis). */
export function fillDays(from: string, to: string, days: order.SalesDay[]) {
  const byDate = new Map(days.map((d) => [d.date, d]));
  const out: DashboardView["days"] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += DAY_MS) {
    const date = new Date(t).toISOString().slice(0, 10);
    const d = byDate.get(date);
    out.push({ date, revenueXaf: d?.revenueXaf ?? 0, orders: d?.orders ?? 0 });
  }
  return out;
}
const rate = (p: payment.PaymentStats) => {
  const n = p.successful + p.failed + p.expired;
  return n ? p.successful / n : null;
};
const basket = (revenue: number, orders: number) => (orders ? Math.round(revenue / orders) : 0);

/** Home (§11.6, F20): "To do" counts for every staff role; KPIs and charts (revenue) for ADMIN only (G6). */
@Controller("admin")
@Roles(...STAFF_ROLES)
export class AdminDashboardController {
  constructor(private readonly svc: AdminClients) {}

  /** The sidebar badges and the Home "To do" cards; unassignedChats is null for roles outside chat. */
  @Get("todo")
  @Header("Cache-Control", "no-store")
  async todo(@CurrentUser() user: AuthedUser): Promise<TodoCounts> {
    const now = Date.now();
    const chatStaff = (CHAT_STAFF_ROLES as readonly string[]).includes(user.role);
    const [toShip, pay, low, out, chats] = await Promise.all([
      get(this.svc.orders.adminListOrders({ statuses: ["PAID", "PROCESSING"], userIds: [], limit: 1 })),
      get(this.svc.payments.getPaymentStats({ from: new Date(now - DAY_MS).toISOString(), to: new Date(now).toISOString() })),
      get(this.svc.products.listInventory({ status: "low", page: 1, pageSize: 1 })),
      get(this.svc.products.listInventory({ status: "out", page: 1, pageSize: 1 })),
      chatStaff ? get(this.svc.chat.listConversations({ userId: user.id, role: user.role, view: "unassigned", page: 1, pageSize: 1 })) : undefined,
    ]);
    return {
      ordersToShip: (toShip.counts.PAID ?? 0) + (toShip.counts.PROCESSING ?? 0),
      paymentsPending: pay.pendingNow,
      refundsNeeded: pay.needsRefund,
      lowStock: low.total,
      outOfStock: out.total,
      unassignedChats: chats ? chats.total : null,
    };
  }

  /** from/to: store days, inclusive (default: the last 30 days); compared with the same span just before. */
  // ponytail: no cache; ~10 indexed queries per load. Add a 30 s per-range cache if Home is polled.
  @Get("dashboard")
  @Roles("ADMIN")
  @Header("Cache-Control", "no-store")
  async dashboard(@CurrentUser() user: AuthedUser, @Query(new ZodPipe(dashboardQuerySchema)) q: z.output<typeof dashboardQuerySchema>): Promise<DashboardView> {
    const to = q.to ?? storeToday();
    const from = q.from ?? new Date(Date.parse(`${to}T00:00:00Z`) - 29 * DAY_MS).toISOString().slice(0, 10);
    const range = storeDayRange(from, to) as { from: string; to: string };
    const span = Date.parse(range.to) - Date.parse(range.from);
    const previous = { from: new Date(Date.parse(range.from) - span).toISOString(), to: range.from };
    const [report, payNow, payBefore, low, recent, todo] = await Promise.all([
      get(this.svc.orders.getSalesReport(range)),
      get(this.svc.payments.getPaymentStats(range)),
      get(this.svc.payments.getPaymentStats(previous)),
      get(this.svc.products.listInventory({ status: "low", page: 1, pageSize: 5 })),
      get(this.svc.orders.adminListOrders({ statuses: [], userIds: [], limit: 5 })),
      this.todo(user),
    ]);
    return {
      from,
      to,
      kpis: {
        revenueXaf: report.revenueXaf,
        orders: report.orders,
        averageBasketXaf: basket(report.revenueXaf, report.orders),
        paymentSuccessRate: rate(payNow),
        previous: {
          revenueXaf: report.previousRevenueXaf,
          orders: report.previousOrders,
          averageBasketXaf: basket(report.previousRevenueXaf, report.previousOrders),
          paymentSuccessRate: rate(payBefore),
        },
      },
      days: fillDays(from, to, report.days),
      topProducts: report.topProducts,
      regions: report.regions,
      payments: { successful: payNow.successful, failed: payNow.failed, expired: payNow.expired },
      lowStockItems: low.items,
      recentOrders: recent.items.map(asOrder),
      todo,
    };
  }
}

type Source = "auth" | "catalog" | "orders" | "messaging";
type Entry = auth.AuditEntry & { source: Source };

/**
 * Merges the services' audit pages (each newest first, each at most `limit` entries strictly after the same cursor)
 * into the global newest `limit`. Exact: an entry in the global top `limit` is in its own service's top `limit`.
 * nextCursor when any service may hold more.
 */
export function mergeAuditPages(pages: { source: Source; items: auth.AuditEntry[] }[], limit: number): { items: Entry[]; nextCursor?: string } {
  const all = pages.flatMap((p) => p.items.map((e) => ({ ...e, source: p.source })));
  all.sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? 1 : a.id > b.id ? -1 : 0) : a.createdAt < b.createdAt ? 1 : -1));
  const items = all.slice(0, limit);
  const more = all.length > limit || pages.some((p) => p.items.length >= limit);
  const last = items.at(-1);
  return { items, nextCursor: more && last ? `${last.createdAt}|${last.id}` : undefined };
}

const json = (s?: string): unknown => (s === undefined ? null : JSON.parse(s));

/** Audit log viewer (F24), ADMIN only: auth, catalog, orders and messaging logs merged by time. */
@Controller("admin/audit")
@Roles("ADMIN")
export class AdminAuditController {
  constructor(private readonly svc: AdminClients) {}

  @Get()
  @Header("Cache-Control", "no-store")
  async list(@Query(new ZodPipe(auditQuerySchema)) q: z.output<typeof auditQuerySchema>): Promise<AuditPage> {
    const range = storeDayRange(q.from, q.to);
    const req = { actorId: q.actorId, entity: q.entity, entityId: q.entityId, from: range.from, to: range.to, cursor: q.cursor, limit: q.limit };
    const pages = await Promise.all([
      get(this.svc.auth.listAuditLog(req)).then((p) => ({ source: "auth" as const, items: p.items })),
      get(this.svc.products.listAuditLog(req)).then((p) => ({ source: "catalog" as const, items: p.items })),
      get(this.svc.orders.listAuditLog(req)).then((p) => ({ source: "orders" as const, items: p.items })),
      get(this.svc.chat.listAuditLog(req)).then((p) => ({ source: "messaging" as const, items: p.items })),
    ]);
    const merged = mergeAuditPages(pages, q.limit);
    const people = await this.svc.people(merged.items.map((e) => e.actorId));
    const items: AuditEntryView[] = merged.items.map((e) => ({
      id: e.id,
      source: e.source,
      actorId: e.actorId,
      actorName: people.get(e.actorId)?.fullName,
      action: e.action,
      entity: e.entity,
      entityId: e.entityId,
      before: json(e.beforeJson),
      after: json(e.afterJson),
      createdAt: e.createdAt,
    }));
    return { items, nextCursor: merged.nextCursor };
  }
}
