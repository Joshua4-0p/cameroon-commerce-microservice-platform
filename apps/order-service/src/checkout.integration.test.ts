// Cart, guest merge, checkout (idempotency, snapshots, stock failures), order ownership and the order sweeper, against
// the dev DB (CI: a Neon branch). product-service is an in-memory stand-in with the same contract (its reservation
// logic is tested in product-service; the real race runs end to end in the T5a Exit). Everything is deleted afterwards.
import { randomUUID } from "node:crypto";
import { status } from "@grpc/grpc-js";
import type { ClientGrpc } from "@nestjs/microservices";
import { RpcException } from "@nestjs/microservices";
import { CART_MAX_QUANTITY } from "@repo/contracts";
import { ERROR_DETAILS_KEY, type order, type product } from "@repo/proto";
import { PrismaService } from "@repo/service-kit";
import { of, throwError } from "rxjs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CartController, sha256 } from "./cart";
import { slugify } from "./common";
import { OrderController, OrderSweeper, PaymentEvents } from "./orders";

const tag = `t${Math.random().toString(36).slice(2, 8)}`;
const user = (n: string) => `00000000-0000-7000-8000-${(tag + n).padStart(12, "0")}`.slice(0, 36);
const [alice, bob, carol] = [user("a"), user("b"), user("c")];
const guestTokens: string[] = [];
const guest = () => {
  const t = randomUUID() + randomUUID();
  guestTokens.push(t);
  return t;
};

// ---- product-service stand-in: editions in memory; reserveStock is all-or-nothing like the real one ----
interface Ed {
  price: number;
  onHand: number;
  reserved: number;
  active?: boolean;
  bookActive?: boolean;
}
const eds = new Map<string, Ed>();
const reservations = new Map<string, { variantId: string; quantity: number }[]>();
const released: string[] = [];
const ended = new Map<string, { variantId: string; quantity: number }[]>(); // released or expired reservations' lines
const committed: string[] = [];
let stealBeforeReserve = false; // another customer takes the stock between the cart check and the reservation
let loseReply = false; // the reservation is made but its reply never reaches order-service (timeout, network)
const grpcError = (code: status, details: string, extra?: object) =>
  throwError(() => ({ code, details, metadata: { get: (k: string) => (k === ERROR_DETAILS_KEY && extra ? [JSON.stringify(extra)] : []) } }));
const detail = (id: string, e: Ed): product.VariantDetail => ({
  variant: {
    id,
    productId: `book-${id}`,
    format: "PAPERBACK",
    language: "fr",
    isbn13: `97800000${id.slice(-5).padStart(5, "0")}`,
    priceXaf: e.price,
    stockOnHand: e.onHand,
    stockReserved: e.reserved,
    stockAvailable: e.onHand - e.reserved,
    lowStockThreshold: 5,
    isActive: e.active ?? true,
  },
  productId: `book-${id}`,
  title: `Livre ${id}`,
  slug: `livre-${id}`,
  authors: ["Mongo Beti"],
  imageUrl: `https://img.example/${id}.jpg`,
  productActive: e.bookActive ?? true,
});
const fakeProducts = {
  getVariantsByIds: ({ ids }: { ids: string[] }) => of({ items: ids.filter((id) => eds.has(id)).map((id) => detail(id, eds.get(id)!)) }),
  reserveStock: ({ orderId, lines }: product.ReserveStockRequest) => {
    if (reservations.has(orderId)) return of({ orderId, expiresAt: new Date().toISOString() });
    if (stealBeforeReserve) for (const l of lines) eds.get(l.variantId)!.reserved = eds.get(l.variantId)!.onHand;
    const short = lines.filter((l) => !eds.has(l.variantId) || eds.get(l.variantId)!.onHand - eds.get(l.variantId)!.reserved < l.quantity);
    if (short.length)
      return grpcError(status.FAILED_PRECONDITION, "Not enough stock", {
        error: "INSUFFICIENT_STOCK",
        lines: short.map((l) => ({ variantId: l.variantId, requested: l.quantity, available: 0 })),
      });
    for (const l of lines) eds.get(l.variantId)!.reserved += l.quantity;
    reservations.set(orderId, lines);
    if (loseReply) return grpcError(status.UNAVAILABLE, "Deadline exceeded");
    return of({ orderId, expiresAt: new Date().toISOString() });
  },
  releaseReservation: ({ orderId }: { orderId: string }) => {
    released.push(orderId);
    for (const l of reservations.get(orderId) ?? []) eds.get(l.variantId)!.reserved -= l.quantity;
    if (reservations.has(orderId)) ended.set(orderId, reservations.get(orderId)!);
    reservations.delete(orderId);
    return of({});
  },
  // Like the real one: ACTIVE lines leave on-hand and reserved; ended lines take from what is available now; twice = no-op.
  commitReservation: ({ orderId }: { orderId: string }) => {
    if (committed.includes(orderId)) return of({});
    const held = reservations.get(orderId);
    const lines = held ?? ended.get(orderId);
    if (!lines) return grpcError(status.NOT_FOUND, "No stock reservation for this order");
    const short = held ? [] : lines.filter((l) => eds.get(l.variantId)!.onHand - eds.get(l.variantId)!.reserved < l.quantity);
    if (short.length)
      return grpcError(status.FAILED_PRECONDITION, "Not enough stock", {
        error: "INSUFFICIENT_STOCK",
        lines: short.map((l) => ({ variantId: l.variantId, requested: l.quantity, available: 0 })),
      });
    for (const l of lines) {
      eds.get(l.variantId)!.onHand -= l.quantity;
      if (held) eds.get(l.variantId)!.reserved -= l.quantity;
    }
    reservations.delete(orderId);
    committed.push(orderId);
    return of({});
  },
};
const client = { getService: () => fakeProducts } as unknown as ClientGrpc;

const prisma = new PrismaService();
const carts = new CartController(prisma, client);
const orders = new OrderController(prisma, client);
const sweeper = new OrderSweeper(prisma, client);
for (const c of [carts, orders, sweeper]) c.onModuleInit();
const paymentEvents = new PaymentEvents(prisma, {} as never, orders); // handlers called directly (no RabbitMQ here)
/** The order's outbox rows (type, payload), oldest first. */
const events = async (orderId: string) =>
  (await prisma.db.ordersOutboxEvent.findMany({ where: { aggregateId: orderId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] })).map((e) => [e.type, e.payload]);

/** The service error a call rejects with: code, message and the parsed error-details. */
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

// ---- a tagged place to deliver to: root > R > D > C (1500 FCFA, 1-2 days) > Q ----
const created: string[] = [];
const loc: Record<string, string> = {};
let rootId = "";
let ownRoot = false;
async function node(key: string, level: "REGION" | "DIVISION" | "CITY" | "QUARTER", parentId: string) {
  const name = `${key} ${tag}`;
  const n = await prisma.db.location.create({ data: { name, slug: slugify(name), level, parentId } });
  created.push(n.id);
  return (loc[key] = n.id);
}
const inline = (): order.AddressInput => ({
  userId: "",
  recipientName: "Awa Ngono",
  recipientPhone: "699887766",
  regionId: loc.R,
  divisionId: loc.D,
  cityId: loc.C,
  quarterId: loc.Q,
  landmark: "Face à la pharmacie",
  isDefault: false,
});

beforeAll(async () => {
  if (!process.env.DATABASE_URL) return;
  let root = await prisma.db.location.findFirst({ where: { parentId: null, level: "COUNTRY" } });
  if (!root) {
    root = await prisma.db.location.create({ data: { name: "Cameroun", slug: "cameroun", level: "COUNTRY" } });
    await prisma.db.shippingRate.create({ data: { locationId: root.id, feeXaf: 3000, etaMinDays: 3, etaMaxDays: 7 } });
    ownRoot = true;
  }
  rootId = root.id;
  await node("R", "REGION", rootId);
  await node("D", "DIVISION", loc.R);
  await node("C", "CITY", loc.D);
  await node("Q", "QUARTER", loc.C);
  await prisma.db.shippingRate.create({ data: { locationId: loc.C, feeXaf: 1500, etaMinDays: 1, etaMaxDays: 2 } });
});

afterAll(async () => {
  if (!process.env.DATABASE_URL) return;
  const users = [alice, bob, carol];
  await prisma.db.ordersOutboxEvent.deleteMany({ where: { OR: users.map((u) => ({ payload: { path: ["userId"], equals: u } })) } });
  await prisma.db.order.deleteMany({ where: { userId: { in: users } } });
  await prisma.db.cart.deleteMany({ where: { OR: [{ userId: { in: users } }, { guestTokenHash: { in: guestTokens.map(sha256) } }] } });
  await prisma.db.address.deleteMany({ where: { userId: { in: users } } });
  await prisma.db.shippingRate.deleteMany({ where: { locationId: { in: created } } });
  for (const id of [...created].reverse()) await prisma.db.location.deleteMany({ where: { id } });
  if (ownRoot) {
    await prisma.db.shippingRate.deleteMany({ where: { locationId: rootId } });
    await prisma.db.location.delete({ where: { id: rootId } });
  }
  await prisma.onModuleDestroy();
});

beforeEach(() => {
  eds.clear();
  reservations.clear();
  released.length = 0;
  ended.clear();
  committed.length = 0;
  stealBeforeReserve = false;
  loseReply = false;
  delete process.env.CHECKOUT_TTL_SECONDS;
});

const ed = (id: string, e: Partial<Ed> = {}) => eds.set(id, { price: 5000, onHand: 10, reserved: 0, ...e });
const add = (cart: order.CartRef, variantId: string, quantity = 1) => carts.addCartItem({ cart, variantId, quantity });
const checkout = (userId: string, idempotencyKey: string = randomUUID(), more: Partial<order.CheckoutRequest> = {}) =>
  orders.checkout({ userId, idempotencyKey, address: { ...inline(), userId }, ...more });
const emptyCart = (userId: string) => prisma.db.cart.deleteMany({ where: { userId } });

describe.skipIf(!process.env.DATABASE_URL)("cart, checkout and orders against the database", () => {
  it("cart lines are priced by the catalogue on every read; the client never sets a price", async () => {
    const g = { guestToken: guest() };
    ed("v1", { price: 4500 });
    ed("v2", { price: 2000, onHand: 1 });
    await add(g, "v1", 2);
    let cart = await add(g, "v2", 3);
    expect(cart.items.map((l) => [l.variantId, l.unitPriceXaf, l.quantity, l.lineTotalXaf, l.available, l.issue])).toEqual([
      ["v1", 4500, 2, 9000, 10, undefined],
      ["v2", 2000, 3, 6000, 1, "INSUFFICIENT_STOCK"],
    ]);
    expect(cart).toMatchObject({ subtotalXaf: 15000, itemCount: 5 });
    // The price changes in the catalogue: the cart follows. The book is withdrawn: the line is UNAVAILABLE and leaves the subtotal.
    ed("v1", { price: 5200 });
    eds.get("v2")!.bookActive = false;
    cart = await carts.getCart(g);
    expect(cart.items.map((l) => [l.unitPriceXaf, l.issue, l.available])).toEqual([
      [5200, undefined, 10],
      [2000, "UNAVAILABLE", 0],
    ]);
    expect(cart.subtotalXaf).toBe(10400);
    // The edition disappears altogether: its line is dropped.
    eds.delete("v2");
    expect((await carts.getCart(g)).items.map((l) => l.variantId)).toEqual(["v1"]);
    // Only the hash of the guest token is stored.
    expect(await prisma.db.cart.count({ where: { guestTokenHash: sha256(g.guestToken) } })).toBe(1);
  });

  it("add caps a line at CART_MAX_QUANTITY (also when adds race); set changes it, 0 removes; refusals", async () => {
    const g = { guestToken: guest() };
    ed("v1", { onHand: 100 });
    await Promise.all([add(g, "v1", 15), add(g, "v1", 15)]);
    expect((await carts.getCart(g)).items[0].quantity).toBe(CART_MAX_QUANTITY);
    expect((await carts.setCartItem({ cart: g, variantId: "v1", quantity: 4 })).items[0].quantity).toBe(4);
    expect((await carts.setCartItem({ cart: g, variantId: "v1", quantity: 0 })).items).toEqual([]);
    ed("none", { onHand: 0 });
    ed("off", { active: false });
    expect((await errorOf(add(g, "none")))?.code).toBe(status.FAILED_PRECONDITION);
    expect((await errorOf(add(g, "off")))?.code).toBe(status.FAILED_PRECONDITION);
    expect((await errorOf(add(g, "ghost")))?.code).toBe(status.NOT_FOUND);
    expect((await errorOf(add(g, "v1", CART_MAX_QUANTITY + 1)))?.code).toBe(status.INVALID_ARGUMENT);
    expect((await errorOf(carts.getCart({})))?.code).toBe(status.INVALID_ARGUMENT);
    expect(await carts.getCart({ guestToken: guest() })).toEqual({ items: [], subtotalXaf: 0, itemCount: 0 }); // no cart yet: nothing created
  });

  it("merge on sign-in: quantities added and capped, the guest cart is gone, merging again (or concurrently) changes nothing", async () => {
    for (const id of ["a", "b", "c"]) ed(id, { onHand: 50 });
    const token = guest();
    await add({ guestToken: token }, "a", 3);
    await add({ guestToken: token }, "b", 18);
    await add({ userId: carol }, "b", 5);
    await add({ userId: carol }, "c", 1);
    const merged = await Promise.all([carts.mergeGuestCart({ userId: carol, guestToken: token }), carts.mergeGuestCart({ userId: carol, guestToken: token })]);
    const cart = await carts.getCart({ userId: carol });
    expect(merged[0].items.length + merged[1].items.length).toBeGreaterThan(0);
    expect(cart.items.map((l) => [l.variantId, l.quantity]).sort()).toEqual([
      ["a", 3],
      ["b", CART_MAX_QUANTITY],
      ["c", 1],
    ]);
    expect(await prisma.db.cart.count({ where: { guestTokenHash: sha256(token) } })).toBe(0);
    await carts.mergeGuestCart({ userId: carol, guestToken: token });
    expect((await carts.getCart({ userId: carol })).itemCount).toBe(3 + CART_MAX_QUANTITY + 1);
    await emptyCart(carol);
  });

  it("checkout: order PENDING_PAYMENT with snapshots, server-side totals, number, timeline, 15-min window; the cart is cleared", async () => {
    ed("x", { price: 4500 });
    ed("y", { price: 3000 });
    await add({ userId: alice }, "x", 2);
    await add({ userId: alice }, "y", 1);
    const before = Date.now();
    const o = await checkout(alice);
    expect(o).toMatchObject({
      userId: alice,
      status: "PENDING_PAYMENT",
      subtotalXaf: 12000,
      shippingFeeXaf: 1500,
      totalXaf: 13500,
      etaMinDays: 1,
      etaMaxDays: 2,
      address: { recipientName: "Awa Ngono", recipientPhone: "+237699887766", region: `R ${tag}`, division: `D ${tag}`, city: `C ${tag}`, quarter: `Q ${tag}`, landmark: "Face à la pharmacie" },
      history: [{ toStatus: "PENDING_PAYMENT", actorId: alice, reason: "Order placed" }],
    });
    expect(o.number).toMatch(/^CMD-\d{5,}$/);
    expect(o.items.map((i) => [i.variantId, i.title, i.format, i.language, i.isbn13.length, i.unitPriceXaf, i.quantity, i.lineTotalXaf])).toEqual([
      ["x", "Livre x", "PAPERBACK", "fr", 13, 4500, 2, 9000],
      ["y", "Livre y", "PAPERBACK", "fr", 13, 3000, 1, 3000],
    ]);
    const window = new Date(o.expiresAt).getTime() - before;
    expect(window).toBeGreaterThanOrEqual(899_000);
    expect(window).toBeLessThan(960_000);
    expect(reservations.get(o.id)).toEqual([
      { variantId: "x", quantity: 2 },
      { variantId: "y", quantity: 1 },
    ]);
    expect((await carts.getCart({ userId: alice })).items).toEqual([]);
    // A later catalogue change never rewrites the order.
    ed("x", { price: 9999 });
    expect((await orders.getOrder({ id: o.id, userId: alice })).items[0].unitPriceXaf).toBe(4500);
  });

  it("a saved address works; another user's saved address is NOT_FOUND", async () => {
    ed("x");
    const saved = await prisma.db.address.create({
      data: { userId: alice, recipientName: "Paul Etoa", recipientPhone: "+237677001122", regionId: loc.R, divisionId: loc.D, cityId: loc.C, quarterText: "Derrière le marché", landmark: "Portail bleu" },
    });
    await add({ userId: alice }, "x");
    await add({ userId: bob }, "x");
    expect((await errorOf(orders.checkout({ userId: bob, idempotencyKey: randomUUID(), addressId: saved.id })))?.code).toBe(status.NOT_FOUND);
    await emptyCart(bob);
    const o = await orders.checkout({ userId: alice, idempotencyKey: randomUUID(), addressId: saved.id });
    expect(o.address).toMatchObject({ recipientName: "Paul Etoa", quarter: "Derrière le marché", city: `C ${tag}`, landmark: "Portail bleu" });
    expect(o.shippingFeeXaf).toBe(1500);
  });

  it("the same Idempotency-Key returns the same order; concurrent duplicates create exactly one", async () => {
    ed("x");
    await add({ userId: bob }, "x", 2);
    const key = randomUUID();
    const all = await Promise.all([checkout(bob, key), checkout(bob, key), checkout(bob, key)]);
    expect(new Set(all.map((o) => o.id)).size).toBe(1);
    expect(await prisma.db.order.count({ where: { userId: bob, idempotencyKey: key } })).toBe(1);
    expect(eds.get("x")!.reserved).toBe(2); // reserved once
    // Later replays too, even with an empty cart now.
    expect((await checkout(bob, key)).id).toBe(all[0].id);
    // The key is per customer: another customer's identical key is a different order.
    ed("y");
    await add({ userId: carol }, "y");
    expect((await checkout(carol, key)).id).not.toBe(all[0].id);
  });

  it("refuses an empty cart, short lines (with the lines), and rolls the order back when the reservation fails", async () => {
    expect(await errorOf(checkout(alice))).toMatchObject({ code: status.FAILED_PRECONDITION, message: "Your cart is empty" });
    ed("x", { onHand: 1 });
    await add({ userId: alice }, "x", 1);
    await carts.setCartItem({ cart: { userId: alice }, variantId: "x", quantity: 3 });
    expect(await errorOf(checkout(alice))).toMatchObject({
      code: status.FAILED_PRECONDITION,
      details: { error: "INSUFFICIENT_STOCK", lines: [{ variantId: "x", requested: 3, available: 1 }] },
    });
    // The check passes, but someone takes the copy before the reservation: no order, the cart is kept.
    await carts.setCartItem({ cart: { userId: alice }, variantId: "x", quantity: 1 });
    const orders0 = await prisma.db.order.count({ where: { userId: alice } });
    stealBeforeReserve = true;
    const key = randomUUID();
    expect(await errorOf(checkout(alice, key))).toMatchObject({ code: status.FAILED_PRECONDITION, details: { error: "INSUFFICIENT_STOCK" } });
    expect(await prisma.db.order.count({ where: { userId: alice } })).toBe(orders0);
    expect((await carts.getCart({ userId: alice })).items.map((l) => l.variantId)).toEqual(["x"]);
    // Exactly one of addressId / address.
    expect((await errorOf(checkout(alice, randomUUID(), { address: undefined })))?.code).toBe(status.INVALID_ARGUMENT);
    expect((await errorOf(checkout(alice, "short")))?.code).toBe(status.INVALID_ARGUMENT);
    await emptyCart(alice);
  });

  it("a reservation whose reply was lost is released at once (no order), so a retry with the same key gets the copy", async () => {
    await emptyCart(bob);
    ed("last", { onHand: 1 });
    await add({ userId: bob }, "last", 1);
    const key = randomUUID();
    loseReply = true;
    expect((await errorOf(checkout(bob, key)))?.code).toBe(status.UNAVAILABLE);
    expect(released).toHaveLength(1);
    expect(eds.get("last")!.reserved).toBe(0);
    expect(await prisma.db.order.count({ where: { userId: bob, idempotencyKey: key } })).toBe(0);
    loseReply = false;
    expect((await checkout(bob, key)).status).toBe("PENDING_PAYMENT");
    expect(eds.get("last")!.reserved).toBe(1);
  });

  it("refuses an order whose total does not fit the database's integer", async () => {
    ed("dear1", { price: 100_000_000, onHand: 50 });
    ed("dear2", { price: 100_000_000, onHand: 50 });
    await add({ userId: bob }, "dear1", CART_MAX_QUANTITY);
    await add({ userId: bob }, "dear2", CART_MAX_QUANTITY);
    expect(await errorOf(checkout(bob))).toMatchObject({ code: status.FAILED_PRECONDITION, message: "This order is too large: split it into several orders" });
    await emptyCart(bob);
  });

  it("orders: own only (another user's is NOT_FOUND), newest first, paginated", async () => {
    const mine = await orders.listOrders({ userId: alice, page: 1, pageSize: 1 });
    expect(mine.total).toBeGreaterThanOrEqual(2);
    expect(mine.items).toHaveLength(1);
    const page2 = await orders.listOrders({ userId: alice, page: 2, pageSize: 1 });
    expect(new Date(mine.items[0].createdAt).getTime()).toBeGreaterThanOrEqual(new Date(page2.items[0].createdAt).getTime());
    const id = mine.items[0].id;
    expect((await orders.getOrder({ id, userId: alice })).id).toBe(id);
    expect((await errorOf(orders.getOrder({ id, userId: bob })))?.code).toBe(status.NOT_FOUND);
    expect((await orders.listOrders({ userId: bob, page: 1, pageSize: 50 })).items.every((o) => o.userId === bob)).toBe(true);
  });

  it("the sweeper expires unpaid orders after their window, once, even with two sweepers; the reservation is released", async () => {
    process.env.CHECKOUT_TTL_SECONDS = "1";
    ed("z");
    await add({ userId: carol }, "z", 2);
    const o = await checkout(carol);
    await new Promise((r) => setTimeout(r, 2500)); // > the 1 s window, with room for clock skew against the database
    const [a, b] = await Promise.all([sweeper.sweep(), sweeper.sweep()]);
    expect([...a, ...b].filter((id) => id === o.id)).toHaveLength(1);
    const after = await orders.getOrder({ id: o.id, userId: carol });
    expect(after.status).toBe("EXPIRED");
    expect(after.history.map((h) => [h.fromStatus, h.toStatus, h.actorId, h.reason])).toEqual([
      [undefined, "PENDING_PAYMENT", carol, "Order placed"],
      ["PENDING_PAYMENT", "EXPIRED", undefined, "Payment window expired"],
    ]);
    expect(released).toContain(o.id);
    expect(eds.get("z")!.reserved).toBe(0);
    expect(await sweeper.sweep()).not.toContain(o.id);
    // The facts, written with the changes (R2): created, then expired once.
    expect(await events(o.id)).toEqual([
      ["order.created", { orderId: o.id, number: o.number, userId: carol, totalXaf: o.totalXaf, itemCount: 2 }],
      ["order.status_changed", { orderId: o.id, number: o.number, userId: carol, from: "PENDING_PAYMENT", to: "EXPIRED", reason: "Payment window expired" }],
    ]);
  });

  it("MarkOrderPaid: PENDING_PAYMENT -> PAID with the stock committed; idempotent per payment; another payment is ALREADY_PAID", async () => {
    ed("p", { onHand: 3 });
    await add({ userId: alice }, "p", 2);
    const o = await checkout(alice);
    const pay = randomUUID();
    const [a, b] = await Promise.all([orders.markOrderPaid({ orderId: o.id, paymentId: pay }), orders.markOrderPaid({ orderId: o.id, paymentId: pay })]);
    expect([a.status, b.status]).toEqual(["PAID", "PAID"]);
    expect(committed).toEqual([o.id]);
    expect(eds.get("p")).toMatchObject({ onHand: 1, reserved: 0 });
    const paid = await orders.getOrder({ id: o.id });
    expect(paid.history.map((h) => [h.fromStatus, h.toStatus, h.actorId, h.reason])).toEqual([
      [undefined, "PENDING_PAYMENT", alice, "Order placed"],
      ["PENDING_PAYMENT", "PAID", undefined, "Payment confirmed"],
    ]);
    expect((await prisma.db.order.findUnique({ where: { id: o.id } }))?.paymentId).toBe(pay);
    expect((await events(o.id)).slice(1)).toEqual([
      ["order.status_changed", { orderId: o.id, number: o.number, userId: alice, from: "PENDING_PAYMENT", to: "PAID", paymentId: pay, reason: "Payment confirmed" }],
    ]);
    // A retry with the same payment id (lost reply) is answered with the order, whatever its status by now.
    expect((await orders.markOrderPaid({ orderId: o.id, paymentId: pay })).status).toBe("PAID");
    expect(await errorOf(orders.markOrderPaid({ orderId: o.id, paymentId: randomUUID() }))).toMatchObject({
      code: status.FAILED_PRECONDITION,
      details: { error: "ALREADY_PAID" },
    });
  });

  it("MarkOrderPaid after EXPIRED (G5): re-takes the copies when available, else INSUFFICIENT_STOCK and the order stays EXPIRED", async () => {
    process.env.CHECKOUT_TTL_SECONDS = "1";
    ed("late", { onHand: 2 });
    await add({ userId: bob }, "late", 1);
    const lucky = await checkout(bob);
    await add({ userId: bob }, "late", 1);
    const unlucky = await checkout(bob);
    await new Promise((r) => setTimeout(r, 2500));
    await sweeper.sweep();
    expect((await orders.getOrder({ id: lucky.id })).status).toBe("EXPIRED");
    expect((await orders.markOrderPaid({ orderId: lucky.id, paymentId: randomUUID() })).status).toBe("PAID");
    eds.get("late")!.reserved = eds.get("late")!.onHand; // the last copy went to someone else meanwhile
    expect(await errorOf(orders.markOrderPaid({ orderId: unlucky.id, paymentId: randomUUID() }))).toMatchObject({
      code: status.FAILED_PRECONDITION,
      details: { error: "INSUFFICIENT_STOCK" },
    });
    const still = await orders.getOrder({ id: unlucky.id });
    expect(still.status).toBe("EXPIRED");
    expect(still.history.at(-1)?.toStatus).toBe("EXPIRED");
  });

  it("payment.succeeded consumer: pays the order once (redeliveries add nothing); a payment that cannot pay is order.payment_rejected; outages are retried", async () => {
    ed("ev", { onHand: 5 });
    await add({ userId: alice }, "ev", 1);
    const o = await checkout(alice);
    const paid = (paymentId: string, orderId = o.id) =>
      paymentEvents.paid({ paymentId, orderId, orderNumber: o.number, userId: alice, channel: "MTN_MOMO", amountXaf: o.totalXaf, chargedXaf: 25 });
    const pay = randomUUID();
    await Promise.all([paid(pay), paid(pay)]);
    await paid(pay);
    expect((await orders.getOrder({ id: o.id })).status).toBe("PAID");
    expect((await events(o.id)).map(([t]) => t)).toEqual(["order.created", "order.status_changed"]);
    // An older attempt approved late: never pays it twice, reported for a refund.
    const late = randomUUID();
    await paid(late);
    expect((await events(o.id)).at(-1)).toEqual([
      "order.payment_rejected",
      { orderId: o.id, paymentId: late, userId: alice, number: o.number, error: "ALREADY_PAID", reason: "This order was already paid by another payment" },
    ]);
    const ghost = randomUUID();
    await paid(randomUUID(), ghost);
    expect((await events(ghost))[0]).toEqual(["order.payment_rejected", expect.objectContaining({ orderId: ghost, error: "NOT_FOUND" }) as object]);
    await prisma.db.ordersOutboxEvent.deleteMany({ where: { aggregateId: ghost } });
    // product-service down: thrown, so the message is retried; nothing written.
    await add({ userId: alice }, "ev", 1);
    const o2 = await checkout(alice);
    const commit = fakeProducts.commitReservation;
    fakeProducts.commitReservation = () => grpcError(status.UNAVAILABLE, "No connection established");
    await expect(paymentEvents.paid({ paymentId: randomUUID(), orderId: o2.id, orderNumber: o2.number, userId: alice, channel: "MTN_MOMO", amountXaf: 1, chargedXaf: 25 })).rejects.toBeInstanceOf(RpcException);
    fakeProducts.commitReservation = commit;
    expect((await events(o2.id)).map(([t]) => t)).toEqual(["order.created"]);
  });

  it("MarkOrderPaid refuses a CANCELLED order (no stock touched) and an unknown one", async () => {
    ed("c1");
    await add({ userId: carol }, "c1", 1);
    const o = await checkout(carol);
    await prisma.db.order.update({ where: { id: o.id }, data: { status: "CANCELLED" } });
    expect(await errorOf(orders.markOrderPaid({ orderId: o.id, paymentId: randomUUID() }))).toMatchObject({
      code: status.FAILED_PRECONDITION,
      details: { error: "ORDER_NOT_PAYABLE" },
    });
    expect(committed).toEqual([]);
    expect((await errorOf(orders.markOrderPaid({ orderId: randomUUID(), paymentId: randomUUID() })))?.code).toBe(status.NOT_FOUND);
    expect((await errorOf(orders.markOrderPaid({ orderId: o.id, paymentId: "" })))?.code).toBe(status.INVALID_ARGUMENT);
  });
});
