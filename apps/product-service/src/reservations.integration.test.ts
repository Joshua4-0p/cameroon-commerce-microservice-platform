// Stock reservations (G3, R4): conditional reserve, the race for the last copy, all-or-nothing, idempotency per order,
// release, commit (SALE + low-stock outbox), late commit and the expiry sweeper, against the dev DB (CI: a Neon branch).
// Every row carries a random tag and is deleted afterwards.
import { randomUUID } from "node:crypto";
import { status } from "@grpc/grpc-js";
import { RpcException } from "@nestjs/microservices";
import { ERROR_DETAILS_KEY } from "@repo/proto";
import { PrismaService } from "@repo/service-kit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CategoryController } from "./category.controller";
import { ProductController } from "./product.controller";
import { ReservationController, ReservationSweeper, returnOrderStock } from "./reservations";

const tag = `t${Math.random().toString(36).slice(2, 8)}`;
const actorId = "00000000-0000-7000-8000-000000000005";

function isbn() {
  const d = `978${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;
  const sum = [...d].reduce((s, c, i) => s + Number(c) * (i % 2 ? 3 : 1), 0);
  return d + ((10 - (sum % 10)) % 10);
}

/** The error a call rejects with: gRPC code, message and the parsed error-details metadata. */
const errorOf = (p: Promise<unknown>) =>
  p.then(
    () => undefined,
    (e: unknown) => {
      if (!(e instanceof RpcException)) throw e;
      const err = e.getError() as { code: status; message: string; metadata?: { get(k: string): unknown[] } };
      const raw = err.metadata?.get(ERROR_DETAILS_KEY)[0];
      return { code: err.code, message: err.message, details: raw ? (JSON.parse(String(raw)) as Record<string, unknown>) : undefined };
    },
  );

const prisma = new PrismaService();
const reservations = new ReservationController(prisma);
const sweeper = new ReservationSweeper(prisma);
const books = new ProductController(prisma);
const cats = new CategoryController(prisma);
const productIds: string[] = [];
const orderIds: string[] = [];
let categoryId = "";

const order = () => {
  const id = randomUUID();
  orderIds.push(id);
  return id;
};
const reserve = (orderId: string, lines: { variantId: string; quantity: number }[], ttlSeconds = 900) => reservations.reserveStock({ orderId, lines, ttlSeconds });
const stock = (id: string) => prisma.db.productVariant.findUniqueOrThrow({ where: { id }, select: { stockOnHand: true, stockReserved: true } });
const rowsOf = (orderId: string) => prisma.db.stockReservation.findMany({ where: { orderId }, orderBy: { variantId: "asc" } });
const outbox = (variantId: string) => prisma.db.catalogOutboxEvent.findMany({ where: { aggregateId: variantId }, orderBy: { createdAt: "asc" } });

afterAll(async () => {
  if (!process.env.DATABASE_URL) return;
  const variants = (await prisma.db.productVariant.findMany({ where: { productId: { in: productIds } }, select: { id: true } })).map((v) => v.id);
  await prisma.db.stockReservation.deleteMany({ where: { OR: [{ orderId: { in: orderIds } }, { variantId: { in: variants } }] } });
  await prisma.db.catalogOutboxEvent.deleteMany({ where: { aggregateId: { in: variants } } });
  await prisma.db.stockMovement.deleteMany({ where: { variantId: { in: variants } } });
  await prisma.db.catalogAuditLog.deleteMany({ where: { entityId: { in: [...variants, ...productIds, categoryId] } } });
  await prisma.db.product.deleteMany({ where: { id: { in: productIds } } });
  if (categoryId) await prisma.db.category.delete({ where: { id: categoryId } });
  await prisma.onModuleDestroy();
});

describe.skipIf(!process.env.DATABASE_URL)("stock reservations against the database", () => {
  /** A book with one edition per entry of `onHand` (threshold 5 unless given); returns the edition ids. */
  const editions = async (onHand: number[], lowStockThreshold = 5) => {
    const r = await books.createProduct({
      categoryId,
      title: `Réservation ${tag}`,
      authors: ["Panier Test"],
      description: "",
      priceXaf: 4000,
      imageUrls: [],
      isActive: true,
      variants: onHand.map((n, i) => ({
        format: "PAPERBACK",
        language: i % 2 ? "en" : "fr",
        isbn13: isbn(),
        lowStockThreshold,
        isActive: true,
        stockOnHand: n,
        clearPrice: false,
      })),
      actorId,
    });
    productIds.push(r.product!.id);
    await prisma.db.catalogOutboxEvent.deleteMany({ where: { aggregateId: { in: r.product!.variants.map((v) => v.id) } } }); // only this test's rows count
    return r.product!.variants.map((v) => v.id);
  };

  beforeAll(async () => {
    categoryId = (await cats.createCategory({ nameFr: `Réservations ${tag}`, nameEn: `Reservations ${tag}`, actorId })).id;
  });

  it("reserves with a conditional update; a request beyond what is available is refused with the line and changes nothing", async () => {
    const [v] = await editions([3], 0);
    const o1 = order();
    const r = await reserve(o1, [{ variantId: v, quantity: 2 }]);
    expect(r.orderId).toBe(o1);
    expect(new Date(r.expiresAt).getTime()).toBeGreaterThan(Date.now() + 890_000);
    expect(await stock(v)).toEqual({ stockOnHand: 3, stockReserved: 2 });

    const o2 = order();
    const e = await errorOf(reserve(o2, [{ variantId: v, quantity: 2 }]));
    expect(e).toMatchObject({ code: status.FAILED_PRECONDITION, details: { error: "INSUFFICIENT_STOCK", lines: [{ variantId: v, requested: 2, available: 1 }] } });
    expect(await stock(v)).toEqual({ stockOnHand: 3, stockReserved: 2 });
    expect(await rowsOf(o2)).toHaveLength(0);
  });

  it("two customers race for the last copy: exactly one reserves it (and so on for 6 at once)", async () => {
    for (const racers of [2, 6]) {
      const [v] = await editions([1]);
      const results = await Promise.all(Array.from({ length: racers }, () => errorOf(reserve(order(), [{ variantId: v, quantity: 1 }]))));
      expect(results.filter((r) => r === undefined)).toHaveLength(1);
      expect(results.filter((r) => r?.code === status.FAILED_PRECONDITION)).toHaveLength(racers - 1);
      expect(await stock(v)).toEqual({ stockOnHand: 1, stockReserved: 1 });
      expect(await prisma.db.stockReservation.count({ where: { variantId: v } })).toBe(1);
    }
  });

  it("is all or nothing across lines: one short line rolls back the others", async () => {
    const [a, b] = await editions([5, 2]);
    const o = order();
    const e = await errorOf(
      reserve(o, [
        { variantId: a, quantity: 1 },
        { variantId: b, quantity: 3 },
      ]),
    );
    expect(e?.details).toEqual({ error: "INSUFFICIENT_STOCK", lines: [{ variantId: b, requested: 3, available: 2 }] });
    expect(await stock(a)).toEqual({ stockOnHand: 5, stockReserved: 0 });
    expect(await stock(b)).toEqual({ stockOnHand: 2, stockReserved: 0 });
    expect(await rowsOf(o)).toHaveLength(0);
    // An unknown edition is short too.
    const ghost = "00000000-0000-7000-8000-00000000dead";
    expect((await errorOf(reserve(order(), [{ variantId: ghost, quantity: 1 }])))?.details).toMatchObject({ lines: [{ variantId: ghost, available: 0 }] });
  });

  it("is idempotent per order id, also for concurrent retries; duplicate lines are summed", async () => {
    const [v] = await editions([10]);
    const o = order();
    const first = await reserve(o, [
      { variantId: v, quantity: 1 },
      { variantId: v, quantity: 2 },
    ]);
    expect(await reserve(o, [{ variantId: v, quantity: 3 }])).toEqual(first);
    expect(await stock(v)).toEqual({ stockOnHand: 10, stockReserved: 3 });

    const o2 = order();
    const both = await Promise.all([reserve(o2, [{ variantId: v, quantity: 2 }]), reserve(o2, [{ variantId: v, quantity: 2 }])]);
    expect(both[0]).toEqual(both[1]);
    expect(await stock(v)).toEqual({ stockOnHand: 10, stockReserved: 5 });
    expect(await rowsOf(o2)).toHaveLength(1);
  });

  it("rejects bad requests", async () => {
    const [v] = await editions([1]);
    expect((await errorOf(reservations.reserveStock({ orderId: "", lines: [{ variantId: v, quantity: 1 }], ttlSeconds: 900 })))?.code).toBe(status.INVALID_ARGUMENT);
    expect((await errorOf(reserve(order(), [{ variantId: v, quantity: 0 }])))?.code).toBe(status.INVALID_ARGUMENT);
    expect((await errorOf(reserve(order(), [], 900)))?.code).toBe(status.INVALID_ARGUMENT);
    expect((await errorOf(reserve(order(), [{ variantId: v, quantity: 1 }], 0)))?.code).toBe(status.INVALID_ARGUMENT);
  });

  it("release gives the copies back once; releasing again is a no-op", async () => {
    const [v] = await editions([4]);
    const o = order();
    await reserve(o, [{ variantId: v, quantity: 3 }]);
    await reservations.releaseReservation({ orderId: o });
    expect(await stock(v)).toEqual({ stockOnHand: 4, stockReserved: 0 });
    expect((await rowsOf(o))[0].status).toBe("RELEASED");
    await reservations.releaseReservation({ orderId: o });
    await reservations.releaseReservation({ orderId: order() }); // never reserved
    expect(await stock(v)).toEqual({ stockOnHand: 4, stockReserved: 0 });
    // a late retry of the released order's reservation is refused and takes nothing
    expect((await errorOf(reserve(o, [{ variantId: v, quantity: 3 }])))?.code).toBe(status.FAILED_PRECONDITION);
    expect(await stock(v)).toEqual({ stockOnHand: 4, stockReserved: 0 });
  });

  it("commit: on hand and reserved go down, SALE movements, low-stock outbox when available dropped; twice = once", async () => {
    const [a, b] = await editions([6, 3], 5);
    const o = order();
    await reserve(o, [
      { variantId: a, quantity: 2 },
      { variantId: b, quantity: 3 },
    ]);
    // Reserving is what lowers what customers can buy: a 6 -> 4 available (low), b 3 -> 0 (out).
    expect((await outbox(a)).map((e) => e.type)).toEqual(["stock.low"]);
    expect((await outbox(b)).map((e) => e.type)).toEqual(["stock.out"]);
    expect((await outbox(b))[0].payload).toMatchObject({ variantId: b, stockOnHand: 3, stockReserved: 3, available: 0, title: `Réservation ${tag}` });

    await reservations.commitReservation({ orderId: o });
    expect(await stock(a)).toEqual({ stockOnHand: 4, stockReserved: 0 });
    expect(await stock(b)).toEqual({ stockOnHand: 0, stockReserved: 0 });
    expect((await rowsOf(o)).map((r) => r.status)).toEqual(["COMMITTED", "COMMITTED"]);
    const sales = await prisma.db.stockMovement.findMany({ where: { refId: o }, orderBy: { delta: "asc" } });
    expect(sales.map((m) => [m.variantId, m.delta, m.reason])).toEqual([
      [b, -3, "SALE"],
      [a, -2, "SALE"],
    ]);
    // Available did not change on commit: no further outbox row.
    expect(await prisma.db.catalogOutboxEvent.count({ where: { aggregateId: { in: [a, b] } } })).toBe(2);

    await reservations.commitReservation({ orderId: o });
    expect(await stock(a)).toEqual({ stockOnHand: 4, stockReserved: 0 });
    expect(await prisma.db.stockMovement.count({ where: { refId: o } })).toBe(2);
    expect((await errorOf(reservations.commitReservation({ orderId: order() })))?.code).toBe(status.NOT_FOUND);
    // A committed reservation cannot be released any more.
    await reservations.releaseReservation({ orderId: o });
    expect(await stock(a)).toEqual({ stockOnHand: 4, stockReserved: 0 });
  });

  it("the sweeper expires reservations past their TTL and gives the copies back exactly once, even when two run at once", async () => {
    const [v] = await editions([5], 0);
    const [o1, o2, keep] = [order(), order(), order()];
    await reserve(o1, [{ variantId: v, quantity: 1 }], 1);
    await reserve(o2, [{ variantId: v, quantity: 2 }], 1);
    await reserve(keep, [{ variantId: v, quantity: 1 }], 900);
    expect(await stock(v)).toEqual({ stockOnHand: 5, stockReserved: 4 });
    await new Promise((r) => setTimeout(r, 1200));
    const [n1, n2] = await Promise.all([sweeper.sweep(), sweeper.sweep()]);
    expect(n1 + n2).toBeGreaterThanOrEqual(2);
    expect(await stock(v)).toEqual({ stockOnHand: 5, stockReserved: 1 });
    expect([(await rowsOf(o1))[0].status, (await rowsOf(o2))[0].status, (await rowsOf(keep))[0].status]).toEqual(["EXPIRED", "EXPIRED", "ACTIVE"]);
    await sweeper.sweep();
    expect(await stock(v)).toEqual({ stockOnHand: 5, stockReserved: 1 });
    // A retry of an expired order's reserve does not reserve again.
    expect((await errorOf(reserve(o1, [{ variantId: v, quantity: 1 }])))?.code).toBe(status.FAILED_PRECONDITION);
  });

  it("late payment: an expired reservation is committed from what is available now, else refused with nothing changed", async () => {
    const [v] = await editions([3], 1);
    const [late, other, tooLate] = [order(), order(), order()];
    await reserve(late, [{ variantId: v, quantity: 2 }], 1);
    await new Promise((r) => setTimeout(r, 1200));
    await sweeper.sweep();
    await prisma.db.catalogOutboxEvent.deleteMany({ where: { aggregateId: v } });
    await reservations.commitReservation({ orderId: late });
    expect(await stock(v)).toEqual({ stockOnHand: 1, stockReserved: 0 });
    expect((await rowsOf(late))[0].status).toBe("COMMITTED");
    expect(await prisma.db.stockMovement.findFirst({ where: { refId: late } })).toMatchObject({ delta: -2, reason: "SALE" });
    expect((await outbox(v)).map((e) => e.type)).toEqual(["stock.low"]); // 3 -> 1 available, threshold 1

    await reserve(tooLate, [{ variantId: v, quantity: 1 }], 1);
    await new Promise((r) => setTimeout(r, 1200));
    await sweeper.sweep();
    await reserve(other, [{ variantId: v, quantity: 1 }]); // someone else took the last copy meanwhile
    const e = await errorOf(reservations.commitReservation({ orderId: tooLate }));
    expect(e).toMatchObject({ code: status.FAILED_PRECONDITION, details: { error: "INSUFFICIENT_STOCK", lines: [{ variantId: v, requested: 1, available: 0 }] } });
    expect(await stock(v)).toEqual({ stockOnHand: 1, stockReserved: 1 });
    expect((await rowsOf(tooLate))[0].status).toBe("EXPIRED");
    expect(await prisma.db.stockMovement.count({ where: { refId: tooLate } })).toBe(0);
  });

  it("a cancelled order's stock comes back once: reserved copies released, sold copies back on hand (RETURN); no commit afterwards", async () => {
    const [a, b] = await editions([10, 10]);
    const unpaid = order();
    await reserve(unpaid, [{ variantId: a, quantity: 2 }]);
    const paid = order();
    await reserve(paid, [
      { variantId: a, quantity: 1 },
      { variantId: b, quantity: 3 },
    ]);
    await reservations.commitReservation({ orderId: paid });
    expect([await stock(a), await stock(b)]).toEqual([
      { stockOnHand: 9, stockReserved: 2 },
      { stockOnHand: 7, stockReserved: 0 },
    ]);
    await Promise.all([returnOrderStock(prisma, unpaid), returnOrderStock(prisma, unpaid), returnOrderStock(prisma, paid), returnOrderStock(prisma, paid)]);
    await returnOrderStock(prisma, paid); // a redelivered event
    expect([await stock(a), await stock(b)]).toEqual([
      { stockOnHand: 10, stockReserved: 0 },
      { stockOnHand: 10, stockReserved: 0 },
    ]);
    expect((await rowsOf(unpaid)).map((r) => r.status)).toEqual(["RELEASED"]);
    expect((await rowsOf(paid)).map((r) => r.status)).toEqual(["RETURNED", "RETURNED"]);
    const returns = await prisma.db.stockMovement.findMany({ where: { refId: paid, reason: "RETURN" }, orderBy: { variantId: "asc" } });
    expect(returns.map((m) => [m.variantId, m.delta])).toEqual([[a, 1], [b, 3]].sort((x, y) => String(x[0]).localeCompare(String(y[0]))));
    expect((await errorOf(reservations.commitReservation({ orderId: paid })))?.code).toBe(status.FAILED_PRECONDITION);
    await returnOrderStock(prisma, randomUUID()); // no reservation: nothing to do
  });
});

