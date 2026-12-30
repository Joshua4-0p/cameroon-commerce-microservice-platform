import { Controller, Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { type ClientGrpc, GrpcMethod, RpcException } from "@nestjs/microservices";
import { status } from "@grpc/grpc-js";
import { canTransition, type EventData, GUEST_CART_DAYS, idempotencyKeySchema, ORDER_STATUSES, type OrderStatus, outboxEvent } from "@repo/contracts";
import { Prisma } from "@repo/database";
import { ERROR_DETAILS_KEY, order, product } from "@repo/proto";
import { type Consumer, consumeEvents, PrismaService, Rabbit } from "@repo/service-kit";
import { addressData } from "./addresses";
import { itemsInOrder, priceLines } from "./cart";
import { parse, remote, requireField, rpcError, type Tx } from "./common";
import { quoteOf, resolveLocation } from "./shipping";

/** Payment window = stock reservation TTL: 15 minutes (G3). CHECKOUT_TTL_SECONDS shortens it for demos and tests only. */
export const checkoutTtlSeconds = () => {
  const n = Number(process.env.CHECKOUT_TTL_SECONDS);
  return Number.isInteger(n) && n > 0 ? n : 900;
};
const SWEEP_EVERY_MS = 30_000;
/** Two statements per order in one transaction: kept small so a batch ends well within the 15 s transaction timeout on a slow link. */
const SWEEP_BATCH = 20;
/** Order.totalXaf is a Postgres integer. */
const MAX_ORDER_XAF = 2_147_483_647;
/** Unpaid, unexpired orders one user may hold: each one keeps its copies reserved for the payment window (A-I1). */
export const MAX_OPEN_ORDERS = 3;

export const include = {
  items: { orderBy: { id: "asc" as const } },
  history: { orderBy: [{ createdAt: "asc" as const }, { id: "asc" as const }] },
};
type Row = Prisma.OrderGetPayload<{ include: typeof include }>;

export const orderNumber = (n: bigint | number) => `CMD-${String(n).padStart(5, "0")}`;

export const toOrder = (o: Row): order.Order => ({
  id: o.id,
  number: o.number,
  userId: o.userId,
  status: o.status,
  items: o.items.map((i) => ({
    variantId: i.variantId,
    productId: i.productId,
    slug: i.slug,
    title: i.title,
    format: i.format,
    language: i.language,
    isbn13: i.isbn13,
    imageUrl: i.imageUrl ?? undefined,
    unitPriceXaf: i.unitPriceXaf,
    quantity: i.quantity,
    lineTotalXaf: i.unitPriceXaf * i.quantity,
  })),
  subtotalXaf: o.subtotalXaf,
  shippingFeeXaf: o.shippingFeeXaf,
  totalXaf: o.totalXaf,
  address: {
    recipientName: o.recipientName,
    recipientPhone: o.recipientPhone,
    region: o.regionName,
    division: o.divisionName,
    subdivision: o.subdivisionName ?? undefined,
    city: o.cityName,
    quarter: o.quarter,
    landmark: o.landmark,
  },
  etaMinDays: o.etaMinDays,
  etaMaxDays: o.etaMaxDays,
  expiresAt: o.expiresAt.toISOString(),
  createdAt: o.createdAt.toISOString(),
  paidAt: o.paidAt?.toISOString(),
  history: o.history.map((h) => ({
    fromStatus: h.fromStatus ?? undefined,
    toStatus: h.toStatus,
    actorId: h.actorId ?? undefined,
    reason: h.reason ?? undefined,
    at: h.createdAt.toISOString(),
  })),
});

/**
 * THE status change (G2): only transitions ORDER_TRANSITIONS allows, conditional on the status the caller saw (a
 * concurrent change makes it fail instead of being overwritten), always with a history row. actorId null = the system.
 * Phase 6 (PAID) and Phase 9 (admin) use this too. Writes the order.status_changed event (outbox). -> PAID also sets
 * paidAt and adds the order to the customer's CustomerStats, in the same transaction.
 */
export async function transition(tx: Tx, o: { id: string; status: OrderStatus }, to: OrderStatus, actorId: string | null, reason?: string, paymentId?: string) {
  if (!canTransition(o.status, to)) throw rpcError(status.FAILED_PRECONDITION, `An order ${o.status} cannot become ${to}`);
  const [changed] = await tx.order.updateManyAndReturn({
    where: { id: o.id, status: o.status },
    data: { status: to, ...(paymentId ? { paymentId } : {}), ...(to === "PAID" ? { paidAt: new Date() } : {}) },
    select: { userId: true, number: true, totalXaf: true, createdAt: true, paymentId: true },
  });
  if (!changed) throw rpcError(status.FAILED_PRECONDITION, "The order changed at the same time; reload it");
  // F33: an order becomes PAID once (nothing leads back to PENDING_PAYMENT or EXPIRED), so this counts it exactly once.
  if (to === "PAID")
    await tx.$executeRaw`
      INSERT INTO orders."CustomerStats" ("userId", "ordersCount", "totalSpentXaf", "lastOrderAt", "updatedAt")
      VALUES (${changed.userId}, 1, ${changed.totalXaf}, ${changed.createdAt}, now())
      ON CONFLICT ("userId") DO UPDATE SET
        "ordersCount" = "CustomerStats"."ordersCount" + 1,
        "totalSpentXaf" = "CustomerStats"."totalSpentXaf" + EXCLUDED."totalSpentXaf",
        "lastOrderAt" = GREATEST("CustomerStats"."lastOrderAt", EXCLUDED."lastOrderAt"),
        "updatedAt" = now()`;
  await tx.orderStatusHistory.create({ data: { orderId: o.id, fromStatus: o.status, toStatus: to, actorId, reason } });
  // The fact, in the same transaction (R2): payment-service (PAID -> orderPaid; a paid order CANCELLED -> refund flag on
  // the payment named here, whether or not its PAID event was handled yet), the customer's /me socket, Phase 9+.
  await tx.ordersOutboxEvent.create({
    data: outboxEvent("order.status_changed", o.id, {
      orderId: o.id,
      number: changed.number,
      userId: changed.userId,
      from: o.status,
      to,
      paymentId: changed.paymentId ?? undefined,
      reason,
    }),
  });
}

/** A promise awaited later, maybe never (an earlier step failed): its rejection must not go unhandled meanwhile. */
function settledLater<T>(p: Promise<T>): Promise<T> {
  p.catch(() => undefined);
  return p;
}

const tooManyOpen = () =>
  rpcError(status.FAILED_PRECONDITION, `You already have ${MAX_OPEN_ORDERS} orders waiting for payment: pay or let one expire first`, { error: "TOO_MANY_PENDING_ORDERS" });

const isUniqueViolation = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

@Controller()
export class OrderController implements Pick<order.OrderServiceController, "checkout" | "getOrder" | "listOrders" | "markOrderPaid">, OnModuleInit {
  private readonly log = new Logger(OrderController.name);
  private products!: product.ProductServiceClient;

  constructor(
    private readonly prisma: PrismaService,
    @Inject("product") private readonly client: ClientGrpc,
  ) {}

  onModuleInit() {
    this.products = this.client.getService<product.ProductServiceClient>(product.PRODUCT_SERVICE_NAME);
  }

  /**
   * Checkout (signed in). 1. the cart, priced by product-service now; 2. the delivery quote; 3. the order in
   * PENDING_PAYMENT with item and address snapshots; 4. ReserveStock (all lines or nothing, 15-min TTL); 5. the ordered
   * lines leave the cart. 3-5 are ONE order-service transaction around the reservation call: a short reservation rolls the
   * order back, so an order exists only with its stock reserved. The same (user, Idempotency-Key) returns the same
   * order; a concurrent duplicate waits on the key's unique index and then returns the first one's order. The
   * transaction starts with a per-user advisory lock: the open-orders cap and the cart are checked again under it.
   * Latency (W6: every statement is a round trip, ~200 ms to Neon): independent reads run together, the order number is
   * drawn while the transaction begins, and ReserveStock runs while the rest of the order is written (only once the
   * order row, and so its key, is ours).
   */
  @GrpcMethod(order.ORDER_SERVICE_NAME)
  async checkout(req: order.CheckoutRequest): Promise<order.Order> {
    requireField(req.userId, "userId");
    const idempotencyKey = parse(idempotencyKeySchema, req.idempotencyKey);
    if (!req.addressId === !req.address) throw rpcError(status.INVALID_ARGUMENT, "addressId: give either addressId or address");
    const db = this.prisma.db;
    const replay = () => db.order.findUnique({ where: { userId_idempotencyKey: { userId: req.userId, idempotencyKey } }, include });
    // Started together, awaited in this order (so the errors come in the same order as one after the other).
    const replayed = settledLater(replay());
    const cartRead = settledLater(db.cart.findUnique({ where: { userId: req.userId }, include: itemsInOrder }));
    const delivery = settledLater(this.deliveryTo(req));
    const open = settledLater(db.order.count({ where: { userId: req.userId, status: "PENDING_PAYMENT", expiresAt: { gt: new Date() } } }));
    const done = await replayed;
    if (done) return toOrder(done);
    // Fast path; the count that decides is taken again under the user's lock, in the transaction.
    if ((await open) >= MAX_OPEN_ORDERS) throw tooManyOpen();

    const cart = await cartRead;
    if (!cart?.items.length) throw rpcError(status.FAILED_PRECONDITION, "Your cart is empty", { error: "CART_EMPTY" });
    const { lines, gone } = await priceLines(this.products, cart.items);
    const short = [
      ...lines.filter((l) => l.issue).map((l) => ({ variantId: l.variantId, requested: l.quantity, available: l.available })),
      ...cart.items.filter((i) => gone.includes(i.variantId)).map((i) => ({ variantId: i.variantId, requested: i.quantity, available: 0 })),
    ];
    if (short.length) throw rpcError(status.FAILED_PRECONDITION, `Not enough stock for ${short.length} edition(s)`, { error: "INSUFFICIENT_STOCK", lines: short });

    const { snapshot, quote } = await delivery;
    const subtotalXaf = lines.reduce((s, l) => s + l.lineTotalXaf, 0);
    const ttlSeconds = checkoutTtlSeconds();
    // A free book with free delivery: Campay cannot collect 0 (and Payment's CHECK refuses it), so Pay would only fail.
    if (subtotalXaf + quote.feeXaf < 1) throw rpcError(status.FAILED_PRECONDITION, "An order of 0 FCFA cannot be paid", { error: "ORDER_TOTAL_ZERO" });
    if (subtotalXaf + quote.feeXaf > MAX_ORDER_XAF) throw rpcError(status.FAILED_PRECONDITION, "This order is too large: split it into several orders", { error: "ORDER_TOO_LARGE" });
    // Set once the order row exists, i.e. once ReserveStock may have run for this id, even when its reply never came back.
    let placed: string | undefined;
    let reserving: Promise<unknown> | undefined;
    // A sequence value is never given back, inside a transaction or not: drawing it beside BEGIN saves a round trip.
    const numbered = settledLater(db.$queryRaw<{ n: bigint }[]>`SELECT nextval('orders.order_number_seq') AS n`);
    try {
      const created = await db.$transaction(async (tx) => {
        // One checkout per user at a time: under this lock the cap is counted and the cart re-read, so parallel
        // checkouts (different keys) can neither pass the cap together nor order the same cart twice.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"checkout:" + req.userId}, 0))`;
        const [now] = await tx.$queryRaw<{ replayed: string | null; open: number; items: { variantId: string; quantity: number }[] }[]>`
          SELECT
            (SELECT id FROM orders."Order" WHERE "userId" = ${req.userId} AND "idempotencyKey" = ${idempotencyKey}) AS replayed,
            (SELECT count(*)::int FROM orders."Order" WHERE "userId" = ${req.userId} AND status = 'PENDING_PAYMENT' AND "expiresAt" > now()) AS open,
            (SELECT coalesce(json_agg(json_build_object('variantId', "variantId", 'quantity', quantity)), '[]'::json) FROM orders."CartItem" WHERE "cartId" = ${cart.id}) AS items`;
        if (now.replayed) return { replayed: now.replayed }; // the same key won while this one waited
        if (now.open >= MAX_OPEN_ORDERS) throw tooManyOpen();
        const priced = new Map(cart.items.map((i) => [i.variantId, i.quantity]));
        if (!now.items.length) throw rpcError(status.FAILED_PRECONDITION, "Your cart is empty", { error: "CART_EMPTY" });
        if (now.items.length !== priced.size || now.items.some((i) => priced.get(i.variantId) !== i.quantity))
          throw rpcError(status.ABORTED, "Your cart changed during checkout: try again");
        const [{ n }] = await numbered;
        const o = await tx.order.create({
          data: {
            number: orderNumber(n),
            userId: req.userId,
            idempotencyKey,
            subtotalXaf,
            shippingFeeXaf: quote.feeXaf,
            totalXaf: subtotalXaf + quote.feeXaf,
            etaMinDays: quote.etaMinDays,
            etaMaxDays: quote.etaMaxDays,
            expiresAt: new Date(Date.now() + ttlSeconds * 1000),
            ...snapshot,
          },
        });
        // The key is ours now (a concurrent duplicate waits on it above): reserve while the rest of the order is written.
        placed = o.id;
        reserving = settledLater(remote(this.products.reserveStock({ orderId: o.id, lines: lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity })), ttlSeconds })));
        const items = await tx.orderItem.createManyAndReturn({
          data: lines.map((l) => ({
            orderId: o.id,
            variantId: l.variantId,
            productId: l.productId,
            slug: l.slug,
            title: l.title,
            format: l.format,
            language: l.language,
            isbn13: l.isbn13,
            imageUrl: l.imageUrl,
            unitPriceXaf: l.unitPriceXaf,
            quantity: l.quantity,
          })),
        });
        const placedRow = await tx.orderStatusHistory.create({ data: { orderId: o.id, toStatus: "PENDING_PAYMENT", actorId: req.userId, reason: "Order placed" } });
        await tx.ordersOutboxEvent.create({
          data: outboxEvent("order.created", o.id, { orderId: o.id, number: o.number, userId: o.userId, totalXaf: o.totalXaf, itemCount: lines.reduce((n, l) => n + l.quantity, 0) }),
        });
        await tx.cartItem.deleteMany({ where: { cartId: cart.id, variantId: { in: lines.map((l) => l.variantId) } } });
        await reserving; // a short reservation rolls all of it back
        return { ...o, items: items.sort((a, b) => (a.id < b.id ? -1 : 1)), history: [placedRow] };
      });
      if ("replayed" in created) return toOrder((await replay())!);
      return toOrder(created);
    } catch (e) {
      await reserving?.catch(() => undefined); // its outcome decides what is released below
      if (isUniqueViolation(e)) {
        const won = await replay(); // a concurrent request with the same key placed the order
        if (won) return toOrder(won);
      }
      // The reservation may exist even when the call failed (a timeout, a reply lost, the transaction expiring meanwhile).
      if (placed) await this.releaseIfNoOrder(placed);
      throw e;
    }
  }

  /**
   * The order was not saved but its stock may be reserved: give the copies back now, not after the TTL (a retry would
   * otherwise find them held by this lost attempt). Never for a committed order. Residual: a ReserveStock still in
   * flight after this release keeps its copies until its TTL.
   */
  private async releaseIfNoOrder(orderId: string) {
    try {
      if (!(await this.prisma.db.order.findUnique({ where: { id: orderId }, select: { id: true } })))
        await remote(this.products.releaseReservation({ orderId }));
    } catch (e) {
      this.log.warn(`reservation ${orderId} left to expire: ${String(e)}`);
    }
  }

  /** The address snapshot (official names) and the delivery quote, from a saved address or one typed at checkout. */
  private async deliveryTo(req: order.CheckoutRequest) {
    const db = this.prisma.db;
    let a: { regionId: string; divisionId: string; subdivisionId: string | null; cityId: string; quarterId: string | null; quarterText: string | null };
    let who: { landmark: string; recipientName: string; recipientPhone: string };
    let chain;
    if (req.addressId) {
      const saved = await db.address.findFirst({ where: { id: req.addressId, userId: req.userId } });
      if (!saved) throw rpcError(status.NOT_FOUND, "Address not found");
      [a, who] = [saved, saved];
      // A saved address keeps working when a place was deactivated since: the quote skips inactive nodes.
      chain = (
        await resolveLocation(db, {
          regionId: saved.regionId,
          divisionId: saved.divisionId,
          subdivisionId: saved.subdivisionId ?? undefined,
          cityId: saved.cityId,
          quarterId: saved.quarterId ?? undefined,
          quarterText: saved.quarterText ?? undefined,
        })
      ).chain;
    } else {
      // Typed at checkout: the address book's rules (fields, chain, places still served).
      const typed = await addressData(db, { ...req.address!, userId: req.userId });
      [a, who, chain] = [typed.data, typed.data, typed.chain];
    }
    const quote = quoteOf(chain);
    const ids = [a.regionId, a.divisionId, a.subdivisionId, a.cityId, a.quarterId].filter((id): id is string => !!id);
    // The chain holds the path's names; only an id off it (a sub-division beside the city) is read.
    const name = new Map(chain.map(({ node }) => [node.id, node.name]));
    const off = ids.filter((id) => !name.has(id));
    if (off.length) for (const l of await db.location.findMany({ where: { id: { in: off } }, select: { id: true, name: true } })) name.set(l.id, l.name);
    return {
      quote,
      snapshot: {
        regionName: name.get(a.regionId)!,
        divisionName: name.get(a.divisionId)!,
        subdivisionName: a.subdivisionId ? (name.get(a.subdivisionId) ?? null) : null,
        cityName: name.get(a.cityId)!,
        quarter: (a.quarterId && name.get(a.quarterId)) || a.quarterText || "",
        landmark: who.landmark,
        recipientName: who.recipientName,
        recipientPhone: who.recipientPhone,
        shippingRuleId: quote.matched!.id,
      },
    };
  }

  /**
   * A confirmed payment pays the order: called by the payment.succeeded consumer (PaymentEvents, below; the RPC stays for
   * operators replaying a payment by hand). Under the order's
   * row lock: already paid by this payment -> the order (idempotent: the caller retries with the same payment id until
   * it gets an answer); paid by another payment -> ALREADY_PAID; anything but PENDING_PAYMENT or EXPIRED ->
   * ORDER_NOT_PAYABLE. Then CommitReservation inside the transaction (idempotent; after EXPIRED it takes the copies from
   * what is available now, G5, or fails INSUFFICIENT_STOCK and the order is not paid) and the PAID transition.
   * Every FAILED_PRECONDITION means this payment will never pay the order (PaymentEvents emits order.payment_rejected).
   * If this transaction fails after the commit RPC, the stock stays committed and the caller's retry only transitions.
   * The order sweeper uses SKIP LOCKED, so it never expires an order being paid.
   */
  @GrpcMethod(order.ORDER_SERVICE_NAME)
  async markOrderPaid(req: order.MarkOrderPaidRequest): Promise<order.Order> {
    requireField(req.orderId, "orderId");
    requireField(req.paymentId, "paymentId");
    return this.prisma.db.$transaction(async (tx) => {
      const [o] = await tx.$queryRaw<{ id: string; status: OrderStatus; paymentId: string | null }[]>`
        SELECT id, status::text AS status, "paymentId" FROM orders."Order" WHERE id = ${req.orderId} FOR UPDATE`;
      if (!o) throw rpcError(status.NOT_FOUND, "Order not found");
      if (o.paymentId !== req.paymentId) {
        if (o.paymentId) throw rpcError(status.FAILED_PRECONDITION, "This order was already paid by another payment", { error: "ALREADY_PAID" });
        if (o.status !== "PENDING_PAYMENT" && o.status !== "EXPIRED")
          throw rpcError(status.FAILED_PRECONDITION, `An order ${o.status} cannot be paid`, { error: "ORDER_NOT_PAYABLE", status: o.status });
        await remote(this.products.commitReservation({ orderId: o.id }));
        await transition(tx, o, "PAID", null, "Payment confirmed", req.paymentId);
        this.log.log(`order ${o.id} paid by payment ${req.paymentId}`);
      }
      return toOrder(await tx.order.findUniqueOrThrow({ where: { id: o.id }, include }));
    });
  }

  /** With userId (the gateway always sets it for customers), another user's order is NOT_FOUND. */
  @GrpcMethod(order.ORDER_SERVICE_NAME)
  async getOrder(req: order.OrderRef): Promise<order.Order> {
    const o = await this.prisma.db.order.findFirst({ where: { id: req.id, ...(req.userId ? { userId: req.userId } : {}) }, include });
    if (!o) throw rpcError(status.NOT_FOUND, "Order not found");
    return toOrder(o);
  }

  /** Newest first. */
  @GrpcMethod(order.ORDER_SERVICE_NAME)
  async listOrders(req: order.ListOrdersRequest): Promise<order.OrderPage> {
    const page = Math.min(Math.max(req.page || 1, 1), 10_000);
    const pageSize = Math.min(Math.max(req.pageSize || 10, 1), 50);
    if (req.status && !ORDER_STATUSES.includes(req.status as OrderStatus)) throw rpcError(status.INVALID_ARGUMENT, "status: unknown order status");
    const where = { ...(req.userId ? { userId: req.userId } : {}), ...(req.status ? { status: req.status as OrderStatus } : {}) };
    const [rows, total] = await Promise.all([
      this.prisma.db.order.findMany({ where, include, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.db.order.count({ where }),
    ]);
    return { items: rows.map(toOrder), total, page, pageSize };
  }
}

/** Unpaid orders past their window become EXPIRED (and their reservation is released); idle guest carts are deleted. */
@Injectable()
export class OrderSweeper implements OnApplicationBootstrap, OnModuleDestroy, OnModuleInit {
  private readonly log = new Logger(OrderSweeper.name);
  private products!: product.ProductServiceClient;
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    @Inject("product") private readonly client: ClientGrpc,
  ) {}

  onModuleInit() {
    this.products = this.client.getService<product.ProductServiceClient>(product.PRODUCT_SERVICE_NAME);
  }

  onApplicationBootstrap() {
    this.timer = setInterval(() => void this.tick(), SWEEP_EVERY_MS).unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const expired = await this.sweep();
      if (expired.length) this.log.log(`${expired.length} unpaid order(s) expired`);
    } catch (e) {
      this.log.error(e); // database down or reset (Neon scale-to-zero): the next tick tries again
    } finally {
      this.running = false;
    }
  }

  /** Returns the ids it expired. SKIP LOCKED: several replicas (or a payment in flight) never take the same order. */
  async sweep(): Promise<string[]> {
    const expired: string[] = [];
    for (;;) {
      const ids = await this.prisma.db.$transaction(async (tx) => {
        const due = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM orders."Order" WHERE status = 'PENDING_PAYMENT' AND "expiresAt" <= (now() AT TIME ZONE 'UTC')
          ORDER BY "expiresAt" LIMIT ${SWEEP_BATCH} FOR UPDATE SKIP LOCKED`;
        for (const { id } of due) await transition(tx, { id, status: "PENDING_PAYMENT" }, "EXPIRED", null, "Payment window expired");
        return due.map((d) => d.id);
      });
      expired.push(...ids);
      if (ids.length < SWEEP_BATCH) break;
    }
    // Idempotent; product-service's own sweeper expires the reservation at the same TTL if this call fails.
    for (const orderId of expired) await remote(this.products.releaseReservation({ orderId })).catch((e: unknown) => this.log.warn(`release ${orderId}: ${String(e)}`));
    await this.prisma.db.cart.deleteMany({ where: { userId: null, updatedAt: { lt: new Date(Date.now() - GUEST_CART_DAYS * 86_400_000) } } });
    return expired;
  }
}

/**
 * Consumer of payment.succeeded (R2; replaces payment-service's direct MarkOrderPaid call): pays the order through
 * markOrderPaid, idempotent per payment id (a redelivery returns the order). A payment that can never pay its order
 * (ALREADY_PAID by another payment, ORDER_NOT_PAYABLE, INSUFFICIENT_STOCK after a late success, unknown order) is
 * reported as order.payment_rejected: payment-service flags it for a refund and the admins are notified (G5). Any other
 * error (product-service or the database down) is thrown: the message is retried.
 */
@Injectable()
export class PaymentEvents implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(PaymentEvents.name);
  private consumer?: Consumer;

  constructor(
    private readonly prisma: PrismaService,
    private readonly rabbit: Rabbit,
    private readonly orders: OrderController,
  ) {}

  onApplicationBootstrap() {
    this.consumer = consumeEvents(this.rabbit, "order-service.payments", (e) => (e.type === "payment.succeeded" ? this.paid(e.data) : Promise.resolve()), { concurrency: 4 });
  }

  async onModuleDestroy() {
    await this.consumer?.close();
  }

  async paid(p: EventData<"payment.succeeded">) {
    try {
      await this.orders.markOrderPaid({ orderId: p.orderId, paymentId: p.paymentId });
    } catch (e) {
      const err = e instanceof RpcException ? (e.getError() as { code?: status; message?: string; metadata?: { get(k: string): unknown[] } }) : undefined;
      if (err?.code !== status.FAILED_PRECONDITION && err?.code !== status.NOT_FOUND) throw e;
      const raw = err.metadata?.get(ERROR_DETAILS_KEY)[0];
      const error = (raw ? (JSON.parse(String(raw)) as { error?: string }).error : undefined) ?? status[err.code];
      this.log.warn(`payment ${p.paymentId} cannot pay order ${p.orderId}: ${error}: ${err.message}`);
      await this.prisma.db.ordersOutboxEvent.create({
        data: outboxEvent("order.payment_rejected", p.orderId, { orderId: p.orderId, paymentId: p.paymentId, userId: p.userId, number: p.orderNumber, error, reason: String(err.message) }),
      });
    }
  }
}
