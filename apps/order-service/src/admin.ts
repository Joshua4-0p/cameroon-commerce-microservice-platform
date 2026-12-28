import { Controller } from "@nestjs/common";
import { GrpcMethod } from "@nestjs/microservices";
import { status } from "@grpc/grpc-js";
import { ORDER_STATUSES, type OrderStatus, STAFF_ORDER_TARGETS, STORE_TIME_ZONE, z } from "@repo/contracts";
import { Prisma } from "@repo/database";
import { order } from "@repo/proto";
import { auditCursor, listAuditLog, PrismaService } from "@repo/service-kit";
import { parse, requireField, rpcError, type Tx, writeAudit } from "./common";
import { include, toOrder, transition } from "./orders";

const MAX_IDS = 500;
const DAY_MS = 86_400_000;

const instant = (v: string, name: string) => {
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw rpcError(status.INVALID_ARGUMENT, `${name}: not a date`);
  return d;
};

/**
 * Order number ("CMD-00123", "cmd123", "123" -> exactly CMD-00123), phone digits (6+: contained in the recipient's
 * phone), letters (the recipient's name), or the accounts the gateway resolved from a full phone number.
 */
export function searchWhere(search: string, userIds: string[]): Prisma.OrderWhereInput {
  const q = search.trim();
  const compact = q.replace(/[\s.+-]/g, "");
  const digits = compact.replace(/\D/g, "");
  const or: Prisma.OrderWhereInput[] = [];
  if (/^(cmd)?\d{1,9}$/i.test(compact)) or.push({ number: `CMD-${String(Number(digits)).padStart(5, "0")}` });
  if (/^\d{6,}$/.test(compact)) or.push({ recipientPhone: { contains: digits.slice(-9) } });
  if (/\p{L}/u.test(q) && !/^cmd\d+$/i.test(compact)) or.push({ recipientName: { contains: q, mode: "insensitive" } });
  if (userIds.length) or.push({ userId: { in: userIds.slice(0, MAX_IDS) } });
  return or.length ? { OR: or } : { id: "" }; // nothing searchable: no match
}

/** Paid orders in [from, to): paidAt in range, not cancelled or refunded since (that money goes back). */
const paidIn = (from: Date, to: Date) =>
  Prisma.sql`o."paidAt" >= ${from.toISOString()}::timestamptz AT TIME ZONE 'UTC' AND o."paidAt" < ${to.toISOString()}::timestamptz AT TIME ZONE 'UTC'
    AND o.status::text NOT IN ('CANCELLED', 'REFUNDED')`;

const toStats = (s: { userId: string; ordersCount: number; totalSpentXaf: number; lastOrderAt: Date }): order.CustomerStats => ({
  userId: s.userId,
  ordersCount: s.ordersCount,
  totalSpentXaf: s.totalSpentXaf,
  lastOrderAt: s.lastOrderAt.toISOString(),
});

/** Phase 9 admin reads and staff status changes. Callers are trusted (the gateway checks roles and sets actor_id). */
@Controller()
export class AdminOrderController
  implements
    Pick<order.OrderServiceController, "adminListOrders" | "setOrderStatus" | "listBuyers" | "listBuyerIds" | "getCustomerStatsByIds" | "getSalesReport" | "listAuditLog">
{
  constructor(private readonly prisma: PrismaService) {}

  /** Newest first, keyset-paged on (createdAt, id); counts per status for the same filters minus statuses. */
  @GrpcMethod(order.ORDER_SERVICE_NAME)
  async adminListOrders(req: order.AdminListOrdersRequest): Promise<order.AdminOrderPage> {
    const limit = Math.min(Math.max(req.limit || 50, 1), 100);
    const statuses = parse(z.array(z.enum(ORDER_STATUSES)), req.statuses);
    const base: Prisma.OrderWhereInput[] = [];
    if (req.userId) base.push({ userId: req.userId });
    if (req.from) base.push({ createdAt: { gte: instant(req.from, "from") } });
    if (req.to) base.push({ createdAt: { lt: instant(req.to, "to") } });
    if (req.region) base.push({ regionName: req.region });
    if (req.search) base.push(searchWhere(req.search, req.userIds));
    const page: Prisma.OrderWhereInput[] = [...base];
    if (statuses.length) page.push({ status: { in: statuses } });
    if (req.cursor) {
      const i = req.cursor.lastIndexOf("|");
      if (i < 1) throw rpcError(status.INVALID_ARGUMENT, "cursor: invalid");
      const at = instant(req.cursor.slice(0, i), "cursor");
      const id = req.cursor.slice(i + 1);
      page.push({ OR: [{ createdAt: { lt: at } }, { createdAt: at, id: { lt: id } }] });
    }
    const db = this.prisma.db;
    const [rows, grouped] = await Promise.all([
      db.order.findMany({ where: { AND: page }, include, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: limit + 1 }),
      db.order.groupBy({ by: ["status"], where: { AND: base }, _count: { _all: true } }),
    ]);
    const items = rows.slice(0, limit).map(toOrder);
    return {
      items,
      nextCursor: rows.length > limit ? auditCursor(items[limit - 1]) : undefined,
      counts: Object.fromEntries(grouped.map((g) => [g.status, g._count._all])),
    };
  }

  /**
   * A staff status change (F09): PROCESSING / SHIPPED / DELIVERED along ORDER_TRANSITIONS, or CANCELLED (reason
   * required). Under the order's row lock: already at the target -> the order, unchanged (a retried click); a different
   * status than expected_status -> FAILED_PRECONDITION STATUS_CHANGED. Then transition() (history + order.status_changed)
   * and the audit row, one transaction. The cancel's stock return and refund flag follow from the event.
   */
  @GrpcMethod(order.ORDER_SERVICE_NAME)
  async setOrderStatus(req: order.SetOrderStatusRequest): Promise<order.Order> {
    requireField(req.orderId, "orderId");
    requireField(req.actorId, "actorId");
    const to = parse(z.enum(STAFF_ORDER_TARGETS), req.status);
    const reason = req.reason?.trim() || undefined;
    if (reason && reason.length > 500) throw rpcError(status.INVALID_ARGUMENT, "reason: at most 500 characters");
    if (to === "CANCELLED" && !reason) throw rpcError(status.INVALID_ARGUMENT, "reason: say why the order is cancelled");
    return this.prisma.db.$transaction(async (tx) => {
      const o = await this.lock(tx, req.orderId);
      if (o.status !== to) {
        if (req.expectedStatus && o.status !== req.expectedStatus)
          throw rpcError(status.FAILED_PRECONDITION, `The order is now ${o.status}; reload it`, { error: "STATUS_CHANGED", status: o.status });
        await transition(tx, o, to, req.actorId, reason);
        await writeAudit(tx, { actorId: req.actorId, action: "order.set_status", entity: "Order", entityId: o.id, before: { number: o.number, status: o.status }, after: { number: o.number, status: to, reason } }); // number: shown by the audit viewer
      }
      return toOrder(await tx.order.findUniqueOrThrow({ where: { id: o.id }, include }));
    });
  }

  private async lock(tx: Tx, id: string) {
    const [o] = await tx.$queryRaw<{ id: string; status: OrderStatus; number: string }[]>`SELECT id, status::text AS status, number FROM orders."Order" WHERE id = ${id} FOR UPDATE`;
    if (!o) throw rpcError(status.NOT_FOUND, "Order not found");
    return o;
  }

  /** Customers with a paid order, by total spent (default) or latest order. exclude_user_ids: staff accounts. */
  @GrpcMethod(order.ORDER_SERVICE_NAME)
  async listBuyers(req: order.ListBuyersRequest): Promise<order.BuyerPage> {
    const page = Math.min(Math.max(req.page || 1, 1), 10_000);
    const pageSize = Math.min(Math.max(req.pageSize || 50, 1), 100);
    const sort = parse(z.enum(["spent", "recent"]), req.sort || "spent");
    const where = req.excludeUserIds.length ? { userId: { notIn: req.excludeUserIds.slice(0, MAX_IDS) } } : {};
    const orderBy: Prisma.CustomerStatsOrderByWithRelationInput[] =
      sort === "spent" ? [{ totalSpentXaf: "desc" }, { userId: "asc" }] : [{ lastOrderAt: "desc" }, { userId: "asc" }];
    const [rows, total] = await Promise.all([
      this.prisma.db.customerStats.findMany({ where, orderBy, skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.db.customerStats.count({ where }),
    ]);
    return { items: rows.map(toStats), total, page, pageSize };
  }

  /** Every user with a paid order (the gateway's "Never ordered" view excludes them in auth-service). */
  // ponytail: all ids in one reply (36 B each, fine to ~50k buyers); past that, let auth-service consume
  // order.status_changed -> PAID and keep a hasOrdered flag, so "Never ordered" is one auth query.
  @GrpcMethod(order.ORDER_SERVICE_NAME)
  async listBuyerIds(): Promise<order.Ids> {
    return { ids: (await this.prisma.db.customerStats.findMany({ select: { userId: true } })).map((s) => s.userId) };
  }

  @GrpcMethod(order.ORDER_SERVICE_NAME)
  async getCustomerStatsByIds(req: order.Ids): Promise<order.BuyerList> {
    if (req.ids.length > MAX_IDS) throw rpcError(status.INVALID_ARGUMENT, `At most ${MAX_IDS} ids`);
    const rows = req.ids.length ? await this.prisma.db.customerStats.findMany({ where: { userId: { in: req.ids } } }) : [];
    return { items: rows.map(toStats) };
  }

  /** Dashboard (F20) over paid orders in [from, to) (index on paidAt), plus the totals of the same span just before. */
  @GrpcMethod(order.ORDER_SERVICE_NAME)
  async getSalesReport(req: order.SalesReportRequest): Promise<order.SalesReport> {
    const from = instant(req.from, "from");
    const to = instant(req.to, "to");
    if (to <= from || to.getTime() - from.getTime() > 400 * DAY_MS) throw rpcError(status.INVALID_ARGUMENT, "to: after from, at most 400 days");
    const before = new Date(from.getTime() - (to.getTime() - from.getTime()));
    const db = this.prisma.db;
    type Totals = { orders: number; revenue: bigint | null };
    const totals = (a: Date, b: Date) =>
      db.$queryRaw<Totals[]>`SELECT count(*)::int AS orders, sum(o."totalXaf")::bigint AS revenue FROM orders."Order" o WHERE ${paidIn(a, b)}`;
    const [[now], [prev], days, top, regions] = await Promise.all([
      totals(from, to),
      totals(before, from),
      db.$queryRaw<{ date: string; orders: number; revenue: bigint }[]>`
        SELECT to_char((o."paidAt" AT TIME ZONE 'UTC') AT TIME ZONE ${STORE_TIME_ZONE}, 'YYYY-MM-DD') AS date,
               count(*)::int AS orders, sum(o."totalXaf")::bigint AS revenue
        FROM orders."Order" o WHERE ${paidIn(from, to)} GROUP BY 1 ORDER BY 1`,
      db.$queryRaw<{ productId: string; title: string; imageUrl: string | null; quantity: number; revenue: bigint }[]>`
        SELECT i."productId", max(i.title) AS title, max(i."imageUrl") AS "imageUrl", sum(i.quantity)::int AS quantity,
               sum(i."unitPriceXaf"::bigint * i.quantity)::bigint AS revenue
        FROM orders."OrderItem" i JOIN orders."Order" o ON o.id = i."orderId"
        WHERE ${paidIn(from, to)} GROUP BY i."productId" ORDER BY quantity DESC, revenue DESC, i."productId" LIMIT 5`,
      db.$queryRaw<{ region: string; orders: number; revenue: bigint }[]>`
        SELECT o."regionName" AS region, count(*)::int AS orders, sum(o."totalXaf")::bigint AS revenue
        FROM orders."Order" o WHERE ${paidIn(from, to)} GROUP BY 1 ORDER BY revenue DESC, region`,
    ]);
    return {
      revenueXaf: Number(now.revenue ?? 0),
      orders: now.orders,
      previousRevenueXaf: Number(prev.revenue ?? 0),
      previousOrders: prev.orders,
      days: days.map((d) => ({ date: d.date, orders: d.orders, revenueXaf: Number(d.revenue) })),
      topProducts: top.map((t) => ({ productId: t.productId, title: t.title, imageUrl: t.imageUrl ?? undefined, quantity: t.quantity, revenueXaf: Number(t.revenue) })),
      regions: regions.map((r) => ({ region: r.region, orders: r.orders, revenueXaf: Number(r.revenue) })),
    };
  }

  @GrpcMethod(order.ORDER_SERVICE_NAME)
  listAuditLog(req: order.AuditLogRequest): Promise<order.AuditLogPage> {
    return listAuditLog(this.prisma.db.ordersAuditLog, req);
  }
}
