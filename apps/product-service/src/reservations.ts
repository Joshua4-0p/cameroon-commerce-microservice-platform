import { Controller, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { GrpcMethod } from "@nestjs/microservices";
import { status } from "@grpc/grpc-js";
import type { ProductVariant as DbVariant } from "@repo/database";
import { product } from "@repo/proto";
import { type Consumer, consumeEvents, PrismaService, Rabbit } from "@repo/service-kit";
import { lowStockEvent, rpcError, saveEvents, type Tx } from "./common";

// Stock reservations (G3, R4). Every writer locks the editions it changes with ORDER BY id FOR UPDATE first (AdjustStock
// locks one row, the import its batch in id order), so concurrent multi-edition transactions cannot deadlock.

const MAX_TTL_SECONDS = 86_400;
const MAX_LINES = 100;
const SWEEP_EVERY_MS = 30_000;
const SWEEP_BATCH = 100;

interface Line {
  variantId: string;
  quantity: number;
}
interface ResRow extends Line {
  id: string;
  status: "ACTIVE" | "COMMITTED" | "RELEASED" | "EXPIRED" | "RETURNED";
}
type StockFields = Pick<DbVariant, "stockOnHand" | "stockReserved" | "lowStockThreshold">;

const lockVariants = (tx: Tx, ids: string[]) => tx.$queryRaw`SELECT id FROM catalog."ProductVariant" WHERE id = ANY(${ids}::text[]) ORDER BY id FOR UPDATE`;

/** FAILED_PRECONDITION whose error-details list what is available now (the gateway's 409 body carries them). */
async function insufficient(tx: Tx, short: Line[]) {
  const rows = await tx.productVariant.findMany({ where: { id: { in: short.map((l) => l.variantId) } }, select: { id: true, stockOnHand: true, stockReserved: true } });
  const available = new Map(rows.map((v) => [v.id, Math.max(0, v.stockOnHand - v.stockReserved)]));
  return rpcError(status.FAILED_PRECONDITION, `Not enough stock for ${short.length} edition(s)`, {
    error: "INSUFFICIENT_STOCK",
    lines: short.map((l) => ({ variantId: l.variantId, requested: l.quantity, available: available.get(l.variantId) ?? 0 })),
  });
}

/** The one low-stock rule (common.ts) for every edition whose available count changed; titles are read only when needed. */
async function saveStockEvents(tx: Tx, changes: { before: StockFields; after: DbVariant }[]) {
  const worse = changes.filter((c) => lowStockEvent(c.before, { ...c.after, title: "" }));
  if (!worse.length) return;
  const books = await tx.product.findMany({ where: { id: { in: worse.map((c) => c.after.productId) } }, select: { id: true, title: true } });
  const title = new Map(books.map((b) => [b.id, b.title]));
  await saveEvents(
    tx,
    worse.map((c) => lowStockEvent(c.before, { ...c.after, title: title.get(c.after.productId) ?? "" })),
  );
}

/** Ends ACTIVE reservations (RELEASED or EXPIRED) and gives their copies back. Releasing never makes a level worse. */
async function endReservations(tx: Tx, rows: ResRow[], to: "RELEASED" | "EXPIRED") {
  if (!rows.length) return;
  const qty = new Map<string, number>();
  for (const r of rows) qty.set(r.variantId, (qty.get(r.variantId) ?? 0) + r.quantity);
  await tx.stockReservation.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { status: to } });
  await lockVariants(tx, [...qty.keys()]);
  await tx.$executeRaw`
    UPDATE catalog."ProductVariant" v SET "stockReserved" = v."stockReserved" - x.q, "updatedAt" = now()
    FROM unnest(${[...qty.keys()]}::text[], ${[...qty.values()]}::int[]) AS x(id, q)
    WHERE v.id = x.id`;
}

/** Validated lines, one per edition (duplicates summed). */
function linesOf(req: product.ReserveStockRequest): Line[] {
  if (!req.orderId) throw rpcError(status.INVALID_ARGUMENT, "orderId is required");
  if (!Number.isInteger(req.ttlSeconds) || req.ttlSeconds < 1 || req.ttlSeconds > MAX_TTL_SECONDS)
    throw rpcError(status.INVALID_ARGUMENT, `ttlSeconds must be 1..${MAX_TTL_SECONDS}`);
  if (!req.lines.length || req.lines.length > MAX_LINES) throw rpcError(status.INVALID_ARGUMENT, `1..${MAX_LINES} lines`);
  const qty = new Map<string, number>();
  for (const l of req.lines) {
    if (!l.variantId || !Number.isInteger(l.quantity) || l.quantity < 1) throw rpcError(status.INVALID_ARGUMENT, "Each line needs a variantId and a quantity >= 1");
    qty.set(l.variantId, (qty.get(l.variantId) ?? 0) + l.quantity);
  }
  return [...qty].map(([variantId, quantity]) => ({ variantId, quantity }));
}

// Called by order-service only (checkout, the order sweeper, payment in Phase 6). Each RPC is idempotent per order id.
@Controller()
export class ReservationController implements Pick<product.ProductServiceController, "reserveStock" | "releaseReservation" | "commitReservation"> {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * All lines or nothing, in one transaction (R4): one conditional update per line; a line without enough available
   * copies (or an unknown edition) rolls everything back. A retry with the same order id returns the existing reservation:
   * its rows' unique (orderId, variantId) fails the retry's transaction, which is then answered from them (looking first
   * would cost every checkout a round trip, ~200 ms to Neon, for the rare retry).
   */
  @GrpcMethod(product.PRODUCT_SERVICE_NAME)
  async reserveStock(req: product.ReserveStockRequest): Promise<product.Reservation> {
    const lines = linesOf(req);
    try {
      return await this.prisma.db.$transaction(async (tx) => {
        await lockVariants(
          tx,
          lines.map((l) => l.variantId),
        );
        const changes: { before: StockFields; after: DbVariant }[] = [];
        const short: Line[] = [];
        for (const l of lines) {
          const [v] = await tx.$queryRaw<DbVariant[]>`
            UPDATE catalog."ProductVariant" SET "stockReserved" = "stockReserved" + ${l.quantity}::int, "updatedAt" = now()
            WHERE id = ${l.variantId} AND "stockOnHand" - "stockReserved" >= ${l.quantity}::int
            RETURNING *`;
          if (v) changes.push({ before: { ...v, stockReserved: v.stockReserved - l.quantity }, after: v });
          else short.push(l);
        }
        if (short.length) throw await insufficient(tx, short);
        const expiresAt = new Date(Date.now() + req.ttlSeconds * 1000);
        await tx.stockReservation.createMany({ data: lines.map((l) => ({ ...l, orderId: req.orderId, expiresAt })) });
        await saveStockEvents(tx, changes);
        return { orderId: req.orderId, expiresAt: expiresAt.toISOString() };
      });
    } catch (e) {
      // A concurrent call with the same order id (a retry) got there first: its reservation is the answer.
      const won = await this.reservation(req.orderId);
      if (won) return won;
      throw e;
    }
  }

  private async reservation(orderId: string): Promise<product.Reservation | undefined> {
    const rows = await this.prisma.db.stockReservation.findMany({ where: { orderId } });
    if (!rows.length) return undefined;
    if (rows.some((r) => r.status !== "ACTIVE")) throw rpcError(status.FAILED_PRECONDITION, "This order's stock reservation has already ended");
    return { orderId, expiresAt: rows[0].expiresAt.toISOString() };
  }

  /** Gives the order's reserved copies back (order cancelled or expired). Nothing to release is fine. */
  @GrpcMethod(product.PRODUCT_SERVICE_NAME)
  async releaseReservation(req: product.ReservationRef): Promise<product.Empty> {
    if (!req.orderId) throw rpcError(status.INVALID_ARGUMENT, "orderId is required");
    await this.prisma.db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<ResRow[]>`
        SELECT id, "variantId", quantity FROM catalog."StockReservation" WHERE "orderId" = ${req.orderId} AND status = 'ACTIVE' ORDER BY id FOR UPDATE`;
      await endReservations(tx, rows, "RELEASED");
    });
    return {};
  }

  /**
   * The order is paid (Phase 6): its copies leave the shop. ACTIVE lines lower on hand and reserved (available is
   * unchanged); lines whose reservation already ended (late payment, G5) take the copies from what is available now,
   * else FAILED_PRECONDITION INSUFFICIENT_STOCK and nothing changes. SALE movements and low-stock rows in the same
   * transaction. Committing twice changes nothing.
   */
  @GrpcMethod(product.PRODUCT_SERVICE_NAME)
  async commitReservation(req: product.ReservationRef): Promise<product.Empty> {
    if (!req.orderId) throw rpcError(status.INVALID_ARGUMENT, "orderId is required");
    return this.prisma.db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<ResRow[]>`
        SELECT id, "variantId", quantity, status::text AS status FROM catalog."StockReservation" WHERE "orderId" = ${req.orderId} ORDER BY id FOR UPDATE`;
      if (!rows.length) throw rpcError(status.NOT_FOUND, "No stock reservation for this order");
      if (rows.some((r) => r.status === "RETURNED")) throw rpcError(status.FAILED_PRECONDITION, "This order was cancelled and its copies returned");
      const open = rows.filter((r) => r.status !== "COMMITTED");
      if (!open.length) return {};
      await lockVariants(
        tx,
        open.map((r) => r.variantId),
      );
      const changes: { before: StockFields; after: DbVariant }[] = [];
      const short: Line[] = [];
      for (const r of open) {
        const held = r.status === "ACTIVE";
        const [v] = held
          ? await tx.$queryRaw<DbVariant[]>`
              UPDATE catalog."ProductVariant" SET "stockOnHand" = "stockOnHand" - ${r.quantity}::int, "stockReserved" = "stockReserved" - ${r.quantity}::int, "updatedAt" = now()
              WHERE id = ${r.variantId} RETURNING *`
          : await tx.$queryRaw<DbVariant[]>`
              UPDATE catalog."ProductVariant" SET "stockOnHand" = "stockOnHand" - ${r.quantity}::int, "updatedAt" = now()
              WHERE id = ${r.variantId} AND "stockOnHand" - "stockReserved" >= ${r.quantity}::int RETURNING *`;
        if (!v) short.push(r);
        else changes.push({ before: { ...v, stockOnHand: v.stockOnHand + r.quantity, stockReserved: v.stockReserved + (held ? r.quantity : 0) }, after: v });
      }
      if (short.length) throw await insufficient(tx, short);
      await tx.stockReservation.updateMany({ where: { id: { in: open.map((r) => r.id) } }, data: { status: "COMMITTED" } });
      await tx.stockMovement.createMany({ data: open.map((r) => ({ variantId: r.variantId, delta: -r.quantity, reason: "SALE" as const, refId: req.orderId })) });
      await saveStockEvents(tx, changes);
      return {};
    });
  }
}

/** Expires ACTIVE reservations past their TTL and gives the copies back, every 30 s in each product-service replica. */
@Injectable()
export class ReservationSweeper implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(ReservationSweeper.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(private readonly prisma: PrismaService) {}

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
      const n = await this.sweep();
      if (n) this.log.log(`${n} expired reservation(s) released`);
    } catch (e) {
      this.log.error(e); // database down or reset (Neon scale-to-zero): the next tick tries again
    } finally {
      this.running = false;
    }
  }

  /** Returns how many reservations it expired. SKIP LOCKED: replicas (or a release in flight) never take the same rows. */
  async sweep(): Promise<number> {
    let total = 0;
    for (;;) {
      const n = await this.prisma.db.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<ResRow[]>`
          SELECT id, "variantId", quantity FROM catalog."StockReservation"
          WHERE status = 'ACTIVE' AND "expiresAt" <= (now() AT TIME ZONE 'UTC')
          ORDER BY "expiresAt" LIMIT ${SWEEP_BATCH}
          FOR UPDATE SKIP LOCKED`;
        await endReservations(tx, rows, "EXPIRED");
        return rows.length;
      });
      total += n;
      if (n < SWEEP_BATCH) return total;
    }
  }
}

/**
 * A cancelled order's copies come back (F09), idempotent per order: ACTIVE reservations are released; COMMITTED ones
 * (the order was paid) go back on hand with RETURN movements and become RETURNED. Runs again = nothing left to return.
 */
export async function returnOrderStock(prisma: PrismaService, orderId: string) {
  await prisma.db.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<ResRow[]>`
      SELECT id, "variantId", quantity, status::text AS status FROM catalog."StockReservation"
      WHERE "orderId" = ${orderId} AND status IN ('ACTIVE', 'COMMITTED') ORDER BY id FOR UPDATE`;
    if (!rows.length) return;
    await lockVariants(tx, [...new Set(rows.map((r) => r.variantId))].sort()); // all at once, in id order: no deadlock
    await endReservations(
      tx,
      rows.filter((r) => r.status === "ACTIVE"),
      "RELEASED",
    );
    const sold = rows.filter((r) => r.status === "COMMITTED");
    if (!sold.length) return;
    await tx.$executeRaw`
      UPDATE catalog."ProductVariant" v SET "stockOnHand" = v."stockOnHand" + x.q, "updatedAt" = now()
      FROM unnest(${sold.map((r) => r.variantId)}::text[], ${sold.map((r) => r.quantity)}::int[]) AS x(id, q)
      WHERE v.id = x.id`;
    await tx.stockReservation.updateMany({ where: { id: { in: sold.map((r) => r.id) } }, data: { status: "RETURNED" } });
    await tx.stockMovement.createMany({ data: sold.map((r) => ({ variantId: r.variantId, delta: r.quantity, reason: "RETURN" as const, refId: orderId, note: "Order cancelled" })) });
  });
}

/** Consumer of order.status_changed (R2): -> CANCELLED gives the order's stock back (returnOrderStock). */
@Injectable()
export class OrderEvents implements OnApplicationBootstrap, OnModuleDestroy {
  private consumer?: Consumer;

  constructor(
    private readonly prisma: PrismaService,
    private readonly rabbit: Rabbit,
  ) {}

  onApplicationBootstrap() {
    this.consumer = consumeEvents(this.rabbit, "product-service.orders", (e) =>
      e.type === "order.status_changed" && e.data.to === "CANCELLED" ? returnOrderStock(this.prisma, e.data.orderId) : Promise.resolve(),
    );
  }

  async onModuleDestroy() {
    await this.consumer?.close();
  }
}
