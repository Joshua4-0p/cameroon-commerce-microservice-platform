// Payments against the dev DB (CI: a Neon branch) and a fake Campay over real HTTP (a local server with Campay's
// endpoints). order-service is an in-memory stand-in: deliver() plays RabbitMQ + order-service's payment.succeeded
// consumer (MarkOrderPaid's contract, tested for real in order-service) and hands its answer to OrderEvents.
// Every row is tagged by user id and deleted afterwards; poll() is given the test's own payment ids, so it never claims
// a developer's payments in the shared database.
import { createHmac, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { status } from "@grpc/grpc-js";
import { type ClientGrpc, RpcException } from "@nestjs/microservices";
import type { DomainEvent } from "@repo/contracts";
import { ERROR_DETAILS_KEY, type order } from "@repo/proto";
import { PrismaService } from "@repo/service-kit";
import { of, throwError } from "rxjs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CampayClient } from "./campay";
import { OrderEvents, PaymentController } from "./payments";

const WEBHOOK_KEY = "test-webhook-key";
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const signJwt = (payload: object, key: string) => {
  const body = `${b64({ alg: "HS256", typ: "JWT" })}.${b64(payload)}`;
  return `${body}.${createHmac("sha256", key).update(body).digest("base64url")}`;
};
const [alice, bob] = [randomUUID(), randomUUID()];

// ---- fake Campay: collect creates a transaction; tests set its status/amount as "the phone" would ----
interface Tx {
  reference: string;
  status: string;
  amount: string;
  currency: string;
  external_reference: string;
  reason?: string;
}
const txs = new Map<string, Tx>();
const collects: Record<string, unknown>[] = [];
let campayMode: "ok" | "refuse" | "down" = "ok";
/** Race barrier: status replies are held until this many are waiting, then all are sent together. */
let holdStatus = 0;
const held: (() => void)[] = [];
let server: Server;
let campayUrl = "";

// ---- fake order-service ----
interface FakeOrder {
  id: string;
  userId: string;
  status: string;
  totalXaf: number;
  expiresAt: string;
  number: string;
  paidBy?: string;
  paidCount: number;
}
const fakeOrders = new Map<string, FakeOrder>();
let orderMode: "ok" | "down" | "noStock" = "ok";
let markCalls = 0;
const grpcError = (code: status, details: string, extra?: object) =>
  throwError(() => ({ code, details, metadata: { get: (k: string) => (k === ERROR_DETAILS_KEY && extra ? [JSON.stringify(extra)] : []) } }));
const orderSvc = {
  getOrder: ({ id, userId }: order.OrderRef) => {
    const o = fakeOrders.get(id);
    return o && (!userId || o.userId === userId) ? of(o) : grpcError(status.NOT_FOUND, "Order not found");
  },
};
/** order-service's MarkOrderPaid outcome for a payment: paid, refused for good (error code), or down (retried). */
const markOrderPaid = ({ orderId, paymentId }: order.MarkOrderPaidRequest): "paid" | "down" | string => {
  markCalls++;
  const o = fakeOrders.get(orderId)!;
  if (orderMode === "down") return "down";
  if (o.paidBy === paymentId) return "paid";
  if (o.paidBy) return "ALREADY_PAID";
  if (o.status !== "PENDING_PAYMENT" && o.status !== "EXPIRED") return "ORDER_NOT_PAYABLE";
  if (orderMode === "noStock") return "INSUFFICIENT_STOCK";
  Object.assign(o, { status: "PAID", paidBy: paymentId, paidCount: o.paidCount + 1 });
  return "paid";
};

const prisma = new PrismaService();
let payments: PaymentController;
const orderEvents = new OrderEvents(prisma, {} as never);
const ev = (e: Pick<DomainEvent, "type" | "data">) => ({ id: randomUUID(), v: 1, occurredAt: new Date().toISOString(), ...e }) as DomainEvent;
/** The test payments' outbox rows, oldest first. */
const outbox = (paymentId?: string) =>
  prisma.db.paymentsOutboxEvent.findMany({
    where: paymentId ? { aggregateId: paymentId } : { OR: [alice, bob].map((u) => ({ payload: { path: ["userId"], equals: u } })) },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
const delivered = new Set<string>();
let delivering = Promise.resolve();
/**
 * RabbitMQ + order-service: each new payment.succeeded row is handled once (or again later while order-service is
 * "down", as the broker retries), and the answer (order.status_changed PAID / order.payment_rejected) goes to OrderEvents.
 */
const deliver = () =>
  (delivering = delivering.then(async () => {
    for (const row of await outbox()) {
      if (row.type !== "payment.succeeded" || delivered.has(row.id)) continue;
      const d = row.payload as { orderId: string; paymentId: string; userId: string; orderNumber: string };
      const outcome = markOrderPaid({ orderId: d.orderId, paymentId: d.paymentId });
      if (outcome === "down") continue;
      delivered.add(row.id);
      await orderEvents.handle(
        outcome === "paid"
          ? ev({ type: "order.status_changed", data: { orderId: d.orderId, number: d.orderNumber, userId: d.userId, from: "PENDING_PAYMENT", to: "PAID", paymentId: d.paymentId } })
          : ev({ type: "order.payment_rejected", data: { orderId: d.orderId, paymentId: d.paymentId, userId: d.userId, number: d.orderNumber, error: outcome, reason: "refused" } }),
      );
    }
  }));

const newOrder = (userId = alice, more: Partial<FakeOrder> = {}) => {
  const o: FakeOrder = { id: randomUUID(), userId, status: "PENDING_PAYMENT", totalXaf: 13500, expiresAt: new Date(Date.now() + 900_000).toISOString(), number: "CMD-00042", paidCount: 0, ...more };
  fakeOrders.set(o.id, o);
  return o;
};
const pay = (orderId: string, more: Partial<{ userId: string; channel: string; payerPhone: string; idempotencyKey: string }> = {}) =>
  payments.initiatePayment({ orderId, userId: alice, channel: "MTN_MOMO", payerPhone: "6 77 12 34 56", idempotencyKey: randomUUID(), ...more });
/** What the customer's phone does: Campay's transaction for this payment becomes SUCCESSFUL or FAILED. */
const phone = (paymentId: string, st: "SUCCESSFUL" | "FAILED", amount = "25") => {
  const t = [...txs.values()].find((x) => x.external_reference === paymentId)!;
  Object.assign(t, { status: st, amount, reason: st === "FAILED" ? "Customer declined" : undefined });
  return t;
};
/** Campay's GET callback: every field, as Campay sends them, signed with `key`. */
const webhook = async (t: Tx, key = WEBHOOK_KEY, lie: Partial<Tx> = {}) => {
  const q = new URLSearchParams({ ...t, ...lie, operator: "MTN", code: "CP123", signature: signJwt({ iat: Math.floor(Date.now() / 1000) }, key) } as Record<string, string>);
  try {
    return await payments.handleCampayWebhook({ queryString: q.toString(), signature: "" });
  } finally {
    await deliver();
  }
};
/** The poller, then the events it caused. */
const poll = async (ids: string[]): Promise<number> => {
  const n = await payments.poll(ids);
  await deliver();
  return n;
};
const row = (id: string) => prisma.db.payment.findUniqueOrThrow({ where: { id } });
const due = (id: string) => prisma.db.payment.update({ where: { id }, data: { nextCheckAt: new Date(Date.now() - 1000) } });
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

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const send = (code: number, o: object) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(o));
      if (campayMode === "down") return send(502, { detail: "Bad gateway" });
      if (req.url === "/api/collect/") {
        const b = JSON.parse(raw) as Record<string, string>;
        collects.push(b);
        if (campayMode === "refuse") return send(400, { message: "ER101", detail: "Invalid phone number" });
        const reference = randomUUID();
        txs.set(reference, { reference, status: "PENDING", amount: b.amount, currency: "XAF", external_reference: b.external_reference });
        return send(200, { reference, ussd_code: "*126#", operator: "MTN" });
      }
      const m = /^\/api\/transaction\/([^/]+)\/$/.exec(req.url ?? "");
      if (m && txs.has(m[1])) {
        const reply = () => send(200, txs.get(m[1])!);
        if (!holdStatus) return reply();
        held.push(reply);
        if (held.length >= holdStatus) {
          holdStatus = 0;
          held.splice(0).forEach((r) => r());
        }
        return;
      }
      send(404, { message: "Invalid transaction reference" });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  campayUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const campay = new CampayClient({ CAMPAY_BASE_URL: campayUrl, CAMPAY_PERMANENT_TOKEN: "perm", CAMPAY_WEBHOOK_KEY: WEBHOOK_KEY, CAMPAY_TEST_AMOUNT_XAF: "25" });
  payments = new PaymentController(prisma, { getService: () => orderSvc } as unknown as ClientGrpc, campay);
  payments.onModuleInit();
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  if (process.env.DATABASE_URL) {
    await prisma.db.paymentsOutboxEvent.deleteMany({ where: { id: { in: (await outbox()).map((r) => r.id) } } });
    await prisma.db.payment.deleteMany({ where: { userId: { in: [alice, bob] } } });
  }
  await prisma.onModuleDestroy();
});

beforeEach(() => {
  campayMode = "ok";
  orderMode = "ok";
  collects.length = 0;
});

describe.skipIf(!process.env.DATABASE_URL)("payments against the database and a fake Campay", () => {
  it("initiate: PENDING, the test amount charged (order total kept), USSD code, our id as external_reference", async () => {
    const o = newOrder();
    const p = await pay(o.id);
    expect(p).toMatchObject({ orderPaid: false, orderId: o.id, userId: alice, channel: "MTN_MOMO", status: "PENDING", amountXaf: 13500, chargedXaf: 25, testMode: true, payerPhone: "+237677123456", ussdCode: "*126#", needsRefund: false });
    expect(collects).toEqual([{ amount: "25", currency: "XAF", from: "237677123456", description: "Commande CMD-00042", external_reference: p.id }]);
    expect(p.providerReference).toBeTruthy();
    const wait = Date.parse(p.expiresAt) - Date.parse(p.createdAt);
    expect(wait).toBeGreaterThanOrEqual(299_000);
    expect(wait).toBeLessThan(301_000);
    expect(payments.getPaymentOptions()).toEqual({ testMode: true, testAmountXaf: 25 });
  });

  it("the same Idempotency-Key returns the same payment (concurrent duplicates: one row, one collect); not for another order", async () => {
    const o = newOrder();
    const key = randomUUID();
    const all = await Promise.all([pay(o.id, { idempotencyKey: key }), pay(o.id, { idempotencyKey: key }), pay(o.id, { idempotencyKey: key })]);
    expect(new Set(all.map((p) => p.id)).size).toBe(1);
    expect(collects).toHaveLength(1);
    expect(await prisma.db.payment.count({ where: { orderId: o.id } })).toBe(1);
    expect((await pay(o.id, { idempotencyKey: key })).id).toBe(all[0].id);
    expect((await errorOf(pay(newOrder().id, { idempotencyKey: key })))?.code).toBe(status.INVALID_ARGUMENT);
  });

  it("refuses another user's order (NOT_FOUND), an order no longer payable, and bad input", async () => {
    expect((await errorOf(pay(newOrder(bob).id)))?.code).toBe(status.NOT_FOUND);
    expect(await errorOf(pay(newOrder(alice, { status: "CANCELLED" }).id))).toMatchObject({ code: status.FAILED_PRECONDITION, details: { error: "ORDER_NOT_PAYABLE" } });
    expect((await errorOf(pay(newOrder(alice, { expiresAt: new Date(Date.now() - 1000).toISOString() }).id)))?.details).toMatchObject({ error: "ORDER_NOT_PAYABLE" });
    const o = newOrder();
    expect((await errorOf(pay(o.id, { channel: "PAYPAL" })))?.code).toBe(status.INVALID_ARGUMENT);
    expect((await errorOf(pay(o.id, { payerPhone: "12" })))?.code).toBe(status.INVALID_ARGUMENT);
    expect((await errorOf(pay(o.id, { idempotencyKey: "short" })))?.code).toBe(status.INVALID_ARGUMENT);
    expect(collects).toHaveLength(0);
  });

  it("one PENDING payment per order: a new attempt is PAYMENT_PENDING (also when two race); after a failure it may start", async () => {
    const o = newOrder();
    const [a, b] = await Promise.all([errorOf(pay(o.id)), errorOf(pay(o.id))]);
    const refused = [a, b].filter(Boolean);
    expect(refused).toHaveLength(1);
    const first = await prisma.db.payment.findFirstOrThrow({ where: { orderId: o.id } });
    expect(refused[0]).toMatchObject({ code: status.FAILED_PRECONDITION, details: { error: "PAYMENT_PENDING", paymentId: first.id } });
    expect(await errorOf(pay(o.id))).toMatchObject({ details: { error: "PAYMENT_PENDING" } });
    // The customer declined on the phone; no webhook came yet. The next attempt asks Campay first, then starts.
    phone(first.id, "FAILED");
    const second = await pay(o.id, { channel: "ORANGE_MONEY", payerPhone: "699112233" });
    expect(second).toMatchObject({ status: "PENDING", channel: "ORANGE_MONEY" });
    expect(await row(first.id)).toMatchObject({ status: "FAILED", failureReason: "Customer declined" });
  });

  it("collect refused (4xx) or unanswered: FAILED at once and the order stays payable; a later signed webhook still records a success", async () => {
    const o = newOrder();
    campayMode = "refuse";
    expect(await pay(o.id)).toMatchObject({ status: "FAILED", failureReason: expect.stringMatching(/Invalid phone number/) as string });
    campayMode = "ok";
    expect((await pay(o.id)).status).toBe("PENDING"); // the order is still payable
    const o2 = newOrder();
    campayMode = "down";
    const unanswered = await pay(o2.id);
    expect(unanswered).toMatchObject({ status: "FAILED", failureReason: "Payment provider unavailable" });
    expect(unanswered.providerReference).toBeUndefined();
    campayMode = "ok";
    // Campay did create it (the 502 came from a proxy, say) and the customer approved: its webhook carries the reference.
    const reference = randomUUID();
    txs.set(reference, { reference, status: "SUCCESSFUL", amount: "25", currency: "XAF", external_reference: unanswered.id });
    await webhook(txs.get(reference)!);
    expect(await row(unanswered.id)).toMatchObject({ status: "SUCCESSFUL", providerReference: reference, failureReason: null });
    expect(fakeOrders.get(o2.id)).toMatchObject({ status: "PAID", paidBy: unanswered.id });
  });

  it("webhook: the signature must verify; the body's status is never trusted; success pays the order once; replays change nothing", async () => {
    const o = newOrder();
    const p = await pay(o.id);
    const t = [...txs.values()].find((x) => x.external_reference === p.id)!;
    expect((await errorOf(webhook(t, "wrong-key")))?.code).toBe(status.UNAUTHENTICATED);
    expect((await errorOf(payments.handleCampayWebhook({ queryString: new URLSearchParams({ ...t, status: "SUCCESSFUL" } as unknown as Record<string, string>).toString(), signature: "" })))?.code).toBe(status.UNAUTHENTICATED);
    // Signed, says SUCCESSFUL, but Campay (re-queried) says PENDING: nothing happens.
    await webhook(t, WEBHOOK_KEY, { status: "SUCCESSFUL" });
    expect((await row(p.id)).status).toBe("PENDING");
    expect(fakeOrders.get(o.id)!.status).toBe("PENDING_PAYMENT");
    phone(p.id, "SUCCESSFUL");
    await webhook(t);
    const paid = await row(p.id);
    expect(paid).toMatchObject({ status: "SUCCESSFUL", needsRefund: false });
    expect(paid.orderSyncedAt).toBeTruthy();
    expect(fakeOrders.get(o.id)).toMatchObject({ status: "PAID", paidBy: p.id, paidCount: 1 });
    expect(await payments.getPayment({ id: p.id })).toMatchObject({ status: "SUCCESSFUL", orderPaid: true, needsRefund: false });
    expect((await outbox(p.id)).map((r) => [r.type, r.payload])).toEqual([
      ["payment.succeeded", { paymentId: p.id, orderId: o.id, orderNumber: "CMD-00042", userId: alice, channel: "MTN_MOMO", amountXaf: 13500, chargedXaf: 25 }],
    ]);
    // Replays (even claiming FAILED) and late duplicates: same state, one event recorded, order paid once.
    await Promise.all([webhook(t), webhook(t), webhook(t, WEBHOOK_KEY, { status: "FAILED" })]);
    const after = await row(p.id);
    expect(after.status).toBe("SUCCESSFUL");
    expect(after.rawProviderEvents).toHaveLength(1);
    expect(after.updatedAt).toEqual(paid.updatedAt);
    expect(fakeOrders.get(o.id)!.paidCount).toBe(1);
    expect(await outbox(p.id)).toHaveLength(1); // replays publish nothing
    // An unknown payment.
    expect((await errorOf(webhook({ ...t, external_reference: randomUUID(), reference: randomUUID() })))?.code).toBe(status.NOT_FOUND);
  });

  it("a webhook racing the poller on the same payment applies the change once", async () => {
    const o = newOrder();
    const p = await pay(o.id);
    const t = phone(p.id, "SUCCESSFUL");
    await due(p.id);
    // Both get Campay's SUCCESSFUL at the same instant, so both reach apply() together.
    holdStatus = 2;
    markCalls = 0;
    await Promise.all([webhook(t), poll([p.id])]);
    expect(held).toHaveLength(0);
    const r = await row(p.id);
    expect(r.status).toBe("SUCCESSFUL");
    expect(r.rawProviderEvents).toHaveLength(1);
    expect(markCalls).toBe(1); // only the caller that changed the payment pays the order
    expect(await outbox(p.id)).toHaveLength(1); // one payment.succeeded event
    expect(fakeOrders.get(o.id)!.paidCount).toBe(1);
  });

  it("Campay collected another amount: FAILED + refund flag, the order is not paid", async () => {
    const o = newOrder();
    const p = await pay(o.id);
    await webhook(phone(p.id, "SUCCESSFUL", "20"));
    expect(await row(p.id)).toMatchObject({ status: "FAILED", needsRefund: true, refundReason: "Campay collected 20 XAF, expected 25 XAF" });
    expect(fakeOrders.get(o.id)!.status).toBe("PENDING_PAYMENT");
    expect((await outbox(p.id)).map((r) => [r.type, r.payload])).toEqual([
      ["payment.failed", expect.objectContaining({ paymentId: p.id, status: "FAILED", needsRefund: true, reason: "Campay collected 20 XAF, expected 25 XAF" }) as object],
    ]);
  });

  it("polling with webhooks off: backs off while pending, applies success or failure, EXPIRES after the window", async () => {
    const [o1, o2, o3] = [newOrder(), newOrder(), newOrder()];
    const [p1, p2, p3] = [await pay(o1.id), await pay(o2.id), await pay(o3.id)];
    for (const p of [p1, p2, p3]) await due(p.id);
    phone(p1.id, "SUCCESSFUL");
    phone(p2.id, "FAILED");
    const before = Date.now();
    await poll([p1.id, p2.id, p3.id]);
    expect((await row(p1.id)).status).toBe("SUCCESSFUL");
    expect(fakeOrders.get(o1.id)!.status).toBe("PAID");
    expect((await row(p2.id)).status).toBe("FAILED");
    const waiting = await row(p3.id);
    expect(waiting).toMatchObject({ status: "PENDING", checks: 1 });
    expect(waiting.nextCheckAt.getTime() - before).toBeGreaterThanOrEqual(9_000); // next check in 10 s
    // Not due yet: the poller leaves it alone.
    await poll([p3.id]);
    expect((await row(p3.id)).checks).toBe(1);
    // The backoff never passes the end of the wait: it expires on time.
    const end = new Date(Date.now() + 3000);
    await prisma.db.payment.update({ where: { id: p3.id }, data: { expiresAt: end, nextCheckAt: new Date(Date.now() - 1000) } });
    await poll([p3.id]);
    expect((await row(p3.id)).nextCheckAt.getTime()).toBeLessThanOrEqual(end.getTime());
    // The window ends without an answer: a last check, then EXPIRED; a new attempt may start.
    await prisma.db.payment.update({ where: { id: p3.id }, data: { expiresAt: new Date(Date.now() - 1000), nextCheckAt: new Date(Date.now() - 1000) } });
    await poll([p3.id]);
    expect(await row(p3.id)).toMatchObject({ status: "EXPIRED", failureReason: "Not approved in time" });
    expect((await pay(o3.id)).status).toBe("PENDING");
  });

  it("late success after EXPIRED (G5): applied and the order paid; with no copies left: refund flag, not retried", async () => {
    const o = newOrder();
    const p = await pay(o.id);
    await prisma.db.payment.update({ where: { id: p.id }, data: { status: "EXPIRED" } });
    await webhook(phone(p.id, "SUCCESSFUL"));
    expect((await row(p.id)).status).toBe("SUCCESSFUL");
    expect(fakeOrders.get(o.id)!.paidBy).toBe(p.id);

    const o2 = newOrder(alice, { status: "EXPIRED" });
    const p2 = await prisma.db.payment.create({
      data: { orderId: o2.id, userId: alice, channel: "MTN_MOMO", amountXaf: 13500, chargedXaf: 25, payerPhone: "+237677123456", idempotencyKey: randomUUID(), expiresAt: new Date(), status: "EXPIRED" },
    });
    const reference = randomUUID();
    txs.set(reference, { reference, status: "SUCCESSFUL", amount: "25", currency: "XAF", external_reference: p2.id });
    orderMode = "noStock";
    await webhook(txs.get(reference)!);
    const flagged = await row(p2.id);
    expect(flagged).toMatchObject({ status: "SUCCESSFUL", needsRefund: true, orderSyncedAt: null });
    expect(flagged.refundReason).toMatch(/INSUFFICIENT_STOCK/);
    await due(p2.id);
    orderMode = "ok";
    await poll([p2.id]);
    expect(fakeOrders.get(o2.id)!.status).toBe("EXPIRED"); // never retried once flagged
  });

  it("order-service down at success: SUCCESSFUL and 'confirming'; payment.succeeded is re-sent until the order is PAID", async () => {
    const o = newOrder();
    const p = await pay(o.id);
    orderMode = "down";
    await webhook(phone(p.id, "SUCCESSFUL"));
    expect(await row(p.id)).toMatchObject({ status: "SUCCESSFUL", orderSyncedAt: null, needsRefund: false });
    expect(await payments.getPayment({ id: p.id })).toMatchObject({ status: "SUCCESSFUL", orderPaid: false, needsRefund: false }); // "confirming"
    // The order is still PENDING_PAYMENT meanwhile, but it is paid: no new attempt.
    expect(await errorOf(pay(o.id))).toMatchObject({ code: status.FAILED_PRECONDITION, details: { error: "ALREADY_PAID" } });
    // Not re-sent before RESEND_SECONDS.
    expect((await row(p.id)).nextCheckAt.getTime()).toBeGreaterThan(Date.now() + 250_000);
    await poll([p.id]);
    expect(await outbox(p.id)).toHaveLength(1);
    await due(p.id);
    await poll([p.id]); // still down: sent again
    expect((await outbox(p.id)).map((r) => r.type)).toEqual(["payment.succeeded", "payment.succeeded"]);
    expect((await row(p.id)).orderSyncedAt).toBeNull();
    // T7a m1: the next re-send waits twice as long (10 min), not 5 min forever.
    expect((await row(p.id)).checks).toBe(1);
    expect((await row(p.id)).nextCheckAt.getTime()).toBeGreaterThan(Date.now() + 550_000);
    orderMode = "ok";
    await deliver(); // the broker's retry
    expect((await row(p.id)).orderSyncedAt).toBeTruthy();
    expect(fakeOrders.get(o.id)).toMatchObject({ status: "PAID", paidBy: p.id, paidCount: 1 });
    await due(p.id);
    expect(await poll([p.id])).toBe(0); // synced: never re-sent
  });

  it("paid twice (an old attempt approved late after a new one paid): the second is flagged for refund", async () => {
    const o = newOrder();
    const old = await pay(o.id);
    await prisma.db.payment.update({ where: { id: old.id }, data: { status: "EXPIRED" } });
    const fresh = await pay(o.id);
    await webhook(phone(fresh.id, "SUCCESSFUL"));
    expect(fakeOrders.get(o.id)!.paidBy).toBe(fresh.id);
    expect(await errorOf(pay(o.id))).toMatchObject({ details: { error: "ORDER_NOT_PAYABLE" } });
    await webhook(phone(old.id, "SUCCESSFUL"));
    expect(await row(old.id)).toMatchObject({ status: "SUCCESSFUL", needsRefund: true, refundReason: expect.stringMatching(/ALREADY_PAID/) as string });
  });

  it("a rejected payment that later paid its order (redelivery after a restock) loses its refund flag, in either event order", async () => {
    const paid = (o: FakeOrder, paymentId: string) =>
      orderEvents.handle(ev({ type: "order.status_changed", data: { orderId: o.id, number: o.number, userId: alice, from: "EXPIRED", to: "PAID", paymentId } }));
    const rejected = (o: FakeOrder, paymentId: string) =>
      orderEvents.handle(ev({ type: "order.payment_rejected", data: { orderId: o.id, paymentId, userId: alice, number: o.number, error: "INSUFFICIENT_STOCK", reason: "x" } }));
    const succeeded = async (o: FakeOrder) => {
      const p = await pay(o.id);
      await prisma.db.payment.update({ where: { id: p.id }, data: { status: "SUCCESSFUL" } });
      return p.id;
    };
    const a = newOrder();
    const pa = await succeeded(a);
    await rejected(a, pa);
    await paid(a, pa);
    expect(await row(pa)).toMatchObject({ needsRefund: false, refundReason: null });
    const b = newOrder();
    const pb = await succeeded(b);
    await paid(b, pb);
    await rejected(b, pb); // the older rejection delivered last
    expect(await row(pb)).toMatchObject({ needsRefund: false, refundReason: null });
    // A staff cancel's flag is not a rejection: a late PAID event keeps it.
    const c = newOrder();
    const pc = await succeeded(c);
    await orderEvents.handle(ev({ type: "order.status_changed", data: { orderId: c.id, number: c.number, userId: alice, from: "PAID", to: "CANCELLED", paymentId: pc, reason: "Rupture" } }));
    await paid(c, pc);
    expect(await row(pc)).toMatchObject({ needsRefund: true, refundReason: "Order cancelled after payment: Rupture" });
    // Rejected, then the order (paid meanwhile by this payment's redelivery) CANCELLED, then the late PAID event: owed.
    const d = newOrder();
    const pd = await succeeded(d);
    await rejected(d, pd);
    await orderEvents.handle(ev({ type: "order.status_changed", data: { orderId: d.id, number: d.number, userId: alice, from: "PAID", to: "CANCELLED", paymentId: pd, reason: "Rupture" } }));
    await paid(d, pd);
    expect(await row(pd)).toMatchObject({ needsRefund: true, refundReason: "Order cancelled after payment: Rupture" });
  });

  it("EXPIRED, then approved just after the wait with the webhook lost: the poller still finds it in the late window (G5)", async () => {
    const o = newOrder();
    const p = await pay(o.id);
    await prisma.db.payment.update({ where: { id: p.id }, data: { expiresAt: new Date(Date.now() - 1000), nextCheckAt: new Date(Date.now() - 1000) } });
    await poll([p.id]);
    expect((await row(p.id)).status).toBe("EXPIRED");
    await due(p.id);
    await poll([p.id]); // still PENDING at Campay: asked again a minute later
    expect((await row(p.id)).nextCheckAt.getTime()).toBeGreaterThan(Date.now() + 50_000);
    phone(p.id, "SUCCESSFUL");
    await due(p.id);
    await poll([p.id]);
    expect(await row(p.id)).toMatchObject({ status: "SUCCESSFUL", needsRefund: false });
    expect(fakeOrders.get(o.id)).toMatchObject({ status: "PAID", paidBy: p.id });
    // Past the late window: no longer asked.
    const q = await pay(newOrder().id);
    await prisma.db.payment.update({ where: { id: q.id }, data: { status: "EXPIRED", expiresAt: new Date(Date.now() - 901_000), nextCheckAt: new Date(Date.now() - 1000) } });
    phone(q.id, "SUCCESSFUL");
    expect(await poll([q.id])).toBe(0);
    expect((await row(q.id)).status).toBe("EXPIRED");
  });

  it("collect answered but saving its reference fails: PENDING (never FAILED), the retry returns it, a webhook adopts the reference", async () => {
    const o = newOrder();
    const key = randomUUID();
    const spy = vi.spyOn(prisma.db.payment, "update").mockRejectedValueOnce(new Error("Connection terminated"));
    await expect(pay(o.id, { idempotencyKey: key })).rejects.toThrow("Connection terminated");
    spy.mockRestore();
    const p = await pay(o.id, { idempotencyKey: key });
    expect(p.status).toBe("PENDING");
    expect(p.providerReference).toBeUndefined();
    expect(collects).toHaveLength(1);
    await webhook(phone(p.id, "SUCCESSFUL"));
    expect(fakeOrders.get(o.id)).toMatchObject({ status: "PAID", paidBy: p.id });
  });

  it("get: by id or the order's latest; another user's is NOT_FOUND", async () => {
    const o = newOrder();
    const p = await pay(o.id);
    expect((await payments.getPayment({ id: p.id, userId: alice })).id).toBe(p.id);
    expect((await payments.getPayment({ orderId: o.id, userId: alice })).id).toBe(p.id);
    expect((await errorOf(payments.getPayment({ id: p.id, userId: bob })))?.code).toBe(status.NOT_FOUND);
    expect((await errorOf(payments.getPayment({ orderId: o.id, userId: bob })))?.code).toBe(status.NOT_FOUND);
    expect((await errorOf(payments.getPayment({ userId: alice })))?.code).toBe(status.INVALID_ARGUMENT);
  });

  it("admin (Phase 9): a paid order cancelled by staff flags its payment for a refund once; payments by order; dashboard counts", async () => {
    const o = newOrder();
    const failed = await pay(o.id);
    await webhook(phone(failed.id, "FAILED"));
    const p = await pay(o.id);
    await webhook(phone(p.id, "SUCCESSFUL"));
    expect((await payments.listPaymentsByOrderIds({ ids: [o.id] })).items.map((x) => [x.id, x.status, x.orderPaid])).toEqual([
      [p.id, "SUCCESSFUL", true],
      [failed.id, "FAILED", false],
    ]);
    const cancelled = () =>
      orderEvents.handle(ev({ type: "order.status_changed", data: { orderId: o.id, number: o.number, userId: alice, from: "PAID", to: "CANCELLED", paymentId: p.id, reason: "Rupture" } }));
    await cancelled();
    await cancelled(); // redelivered
    expect(await row(p.id)).toMatchObject({ needsRefund: true, refundReason: "Order cancelled after payment: Rupture" });
    expect((await row(failed.id)).needsRefund).toBe(false); // never paid it
    // The CANCELLED event handled before the PAID one (4 at once, or PAID retried): still flagged, by the payment it names.
    const early = newOrder();
    const q = await pay(early.id);
    await prisma.db.payment.update({ where: { id: q.id }, data: { status: "SUCCESSFUL" } }); // succeeded; orderSyncedAt still null
    await orderEvents.handle(
      ev({ type: "order.status_changed", data: { orderId: early.id, number: early.number, userId: alice, from: "PROCESSING", to: "CANCELLED", paymentId: q.id, reason: "Vite" } }),
    );
    expect(await row(q.id)).toMatchObject({ orderSyncedAt: null, needsRefund: true, refundReason: "Order cancelled after payment: Vite" });
    // An unpaid order cancelled: nothing to refund.
    const u = newOrder();
    const waiting = await pay(u.id);
    await orderEvents.handle(ev({ type: "order.status_changed", data: { orderId: u.id, number: u.number, userId: alice, from: "PENDING_PAYMENT", to: "CANCELLED", reason: "x" } }));
    expect((await row(waiting.id)).needsRefund).toBe(false);
    // Outcomes of attempts started in a span (pinned to 2001: exact).
    await prisma.db.payment.updateMany({ where: { id: { in: [p.id, failed.id, waiting.id] } }, data: { createdAt: new Date("2001-05-02T12:00:00Z") } });
    const stats = await payments.getPaymentStats({ from: "2001-05-01T00:00:00Z", to: "2001-05-03T00:00:00Z" });
    expect(stats).toMatchObject({ successful: 1, failed: 1, expired: 0 });
    expect(stats.pendingNow).toBeGreaterThanOrEqual(1);
    expect(stats.needsRefund).toBeGreaterThanOrEqual(1);
    expect((await errorOf(payments.getPaymentStats({ from: "x", to: "2001-05-03T00:00:00Z" })))?.code).toBe(status.INVALID_ARGUMENT);
  });
});

