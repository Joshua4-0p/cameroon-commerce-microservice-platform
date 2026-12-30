import { status } from "@grpc/grpc-js";
import { Controller, Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { type ClientGrpc, GrpcMethod, RpcException } from "@nestjs/microservices";
import { type DomainEvent, idempotencyKeySchema, outboxEvent, PAYMENT_CHANNELS, type PaymentChannel, phoneSchema, type z } from "@repo/contracts";
import { Prisma, type Payment as Row } from "@repo/database";
import { order, payment } from "@repo/proto";
import { type Consumer, consumeEvents, PrismaService, Rabbit, remote, rpcError } from "@repo/service-kit";
import { type CampayCollect, CampayClient, CampayRejected, type CampayTransaction, verifySignature } from "./campay";

/** How long a payment waits for the customer's approval on the phone before it is EXPIRED (a new attempt may then start). */
export const PAYMENT_WINDOW_SECONDS = 300;
const POLL_EVERY_MS = 5_000;
const POLL_BATCH = 20;
/** A claimed row is skipped by other pollers (replicas) this long, also when its check fails. */
const LEASE_SECONDS = 60;
/** Polling fallback (webhooks can be lost): 5, 10, 20, then every 30 s. */
export const backoffSeconds = (checks: number) => Math.min(5 * 2 ** checks, 30);
/**
 * A SUCCESSFUL payment whose order is not PAID yet gets its payment.succeeded event again (safety net: the consumer
 * retries for ~5 min before dead-lettering; order-service may be down longer). Consumers are idempotent. The wait
 * doubles from 5 min up to a day (T7a m1: if payment-service itself missed the PAID event, re-sends could never end):
 * 8 re-sends in the first day, the 9th about 43 h after the success, then one a day. The 9th (the first at the daily
 * pace) logs an ADMIN ALERT.
 */
const RESEND_SECONDS = 300;
const RESEND_MAX_SECONDS = 86_400;
export const resendDelaySeconds = (resends: number) => Math.min(RESEND_SECONDS * 2 ** resends, RESEND_MAX_SECONDS);
/**
 * After the wait, an EXPIRED payment that reached Campay is still re-checked every LATE_CHECK_SECONDS for LATE_SECONDS:
 * the customer may approve just after it (the USSD code works while Campay's transaction is PENDING), and Campay sends
 * its webhook once, never again. Without these checks such money would be taken with no trace here (G5).
 */
const LATE_CHECK_SECONDS = 60;
const LATE_SECONDS = 900;

/** What Campay's own answer means for a payment. Never built from webhook fields. */
export type Verdict = { status: "PENDING" } | { status: "SUCCESSFUL" } | { status: "FAILED" | "EXPIRED"; reason: string; refund?: string };

/**
 * Campay's re-queried transaction -> verdict. A success counts only for exactly the amount we asked for (chargedXaf, the
 * demo test amount in demo mode, R5) in XAF; any other amount was taken but cannot pay the order: FAILED + refund.
 * `sandbox` (demo.campay.net only): its test numbers (237677777777, 237699999999) report "0.00" on success because
 * no money moves, so 0 is accepted there too. The live API keeps the exact-amount rule.
 */
export function judge(p: { chargedXaf: number }, t: Pick<CampayTransaction, "status" | "amount" | "currency" | "reason">, sandbox = false): Verdict {
  if (t.status === "SUCCESSFUL") {
    const amount = Number(t.amount);
    if (t.currency === "XAF" && (amount === p.chargedXaf || (sandbox && /^0+(\.0+)?$/.test(String(t.amount))))) return { status: "SUCCESSFUL" };
    return { status: "FAILED", reason: "Amount mismatch", refund: `Campay collected ${t.amount} ${t.currency}, expected ${p.chargedXaf} XAF` };
  }
  if (t.status === "FAILED") return { status: "FAILED", reason: t.reason || "Declined" };
  return { status: "PENDING" };
}

/**
 * The payment state machine (G4). SUCCESSFUL is final. Money taken is a fact: a success re-queried from Campay applies
 * even after we gave up locally (FAILED by a lost collect reply, EXPIRED), and so does a refund flag. A plain failure or
 * expiry only ends a PENDING payment. PENDING never overwrites anything.
 */
export function canApply(p: { status: Row["status"]; needsRefund: boolean }, v: Verdict): boolean {
  if (p.status === "SUCCESSFUL" || v.status === "PENDING") return false;
  if (v.status === "SUCCESSFUL") return true;
  if (v.status === "FAILED" && v.refund) return !p.needsRefund;
  return p.status === "PENDING";
}

const isUniqueViolation = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

function parse<S extends z.ZodType>(schema: S, data: unknown, field: string): z.output<S> {
  const r = schema.safeParse(data);
  if (!r.success) throw rpcError(status.INVALID_ARGUMENT, `${field}: ${r.error.issues.map((i) => i.message).join("; ")}`);
  return r.data;
}

/** The event a status change publishes (outbox, same transaction): payment-service's facts for order-service, the admins and the customer. */
function paymentEvent(p: Row) {
  const base = { paymentId: p.id, orderId: p.orderId, orderNumber: p.orderNumber, userId: p.userId, channel: p.channel, amountXaf: p.amountXaf, chargedXaf: p.chargedXaf };
  if (p.status === "SUCCESSFUL") return outboxEvent("payment.succeeded", p.id, base);
  if (p.status === "FAILED" || p.status === "EXPIRED") return outboxEvent("payment.failed", p.id, { ...base, status: p.status, reason: p.refundReason ?? p.failureReason ?? "", needsRefund: p.needsRefund });
  return undefined;
}

/**
 * Mobile Money payments through Campay (S4, G4, G5, R5). Every status change goes through apply(): Campay's answer to a
 * status query, under the payment's row lock, through canApply(). The webhook and the poller only trigger that query,
 * so a replayed webhook, or a webhook racing the poller, applies a change once. Each change writes payment.succeeded or
 * payment.failed to the outbox in the same transaction; order-service pays the order from payment.succeeded (R2).
 */
@Controller()
export class PaymentController implements Pick<payment.PaymentServiceController, "initiatePayment" | "getPayment" | "handleCampayWebhook" | "getPaymentOptions" | "listPaymentsByOrderIds" | "getPaymentStats">, OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(PaymentController.name);
  private orders!: order.OrderServiceClient;
  private timer?: NodeJS.Timeout;
  private polling = false;

  constructor(
    private readonly prisma: PrismaService,
    @Inject("order") private readonly client: ClientGrpc,
    @Inject(CampayClient) private readonly campay: CampayClient,
  ) {}

  onModuleInit() {
    this.orders = this.client.getService<order.OrderServiceClient>(order.ORDER_SERVICE_NAME);
  }

  onApplicationBootstrap() {
    this.timer = setInterval(() => void this.tick(), POLL_EVERY_MS).unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  private get testMode() {
    return this.campay.config.testAmountXaf !== undefined;
  }

  private get sandbox() {
    return new URL(this.campay.config.baseUrl).hostname.toLowerCase() === "demo.campay.net";
  }

  private view = (p: Row): payment.Payment => ({
    id: p.id,
    orderId: p.orderId,
    userId: p.userId,
    channel: p.channel,
    amountXaf: p.amountXaf,
    chargedXaf: p.chargedXaf,
    testMode: this.testMode,
    status: p.status,
    providerReference: p.providerReference ?? undefined,
    ussdCode: p.ussdCode ?? undefined,
    payerPhone: p.payerPhone,
    expiresAt: p.expiresAt.toISOString(),
    createdAt: p.createdAt.toISOString(),
    failureReason: p.failureReason ?? undefined,
    needsRefund: p.needsRefund,
    orderPaid: p.orderSyncedAt !== null,
  });

  @GrpcMethod(payment.PAYMENT_SERVICE_NAME)
  getPaymentOptions(): payment.PaymentOptions {
    return { testMode: this.testMode, testAmountXaf: this.campay.config.testAmountXaf };
  }

  /** Admin order page (Phase 9): every attempt of these orders, newest first. */
  @GrpcMethod(payment.PAYMENT_SERVICE_NAME)
  async listPaymentsByOrderIds(req: payment.OrderIds): Promise<payment.PaymentList> {
    if (req.ids.length > 500) throw rpcError(status.INVALID_ARGUMENT, "At most 500 ids");
    const rows = req.ids.length ? await this.prisma.db.payment.findMany({ where: { orderId: { in: req.ids } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] }) : [];
    return { items: rows.map(this.view) };
  }

  /** Dashboard (F20): outcomes of attempts started in [from, to); waiting and to-refund counts right now. */
  @GrpcMethod(payment.PAYMENT_SERVICE_NAME)
  async getPaymentStats(req: payment.PaymentStatsRequest): Promise<payment.PaymentStats> {
    const [from, to] = [new Date(req.from), new Date(req.to)];
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to <= from) throw rpcError(status.INVALID_ARGUMENT, "from/to: two dates, to after from");
    const db = this.prisma.db;
    const [byStatus, pendingNow, needsRefund] = await Promise.all([
      db.payment.groupBy({ by: ["status"], where: { createdAt: { gte: from, lt: to } }, _count: { _all: true } }),
      db.payment.count({ where: { status: "PENDING" } }),
      db.payment.count({ where: { needsRefund: true } }),
    ]);
    const n = (s: string) => byStatus.find((g) => g.status === s)?._count._all ?? 0;
    return { successful: n("SUCCESSFUL"), failed: n("FAILED"), expired: n("EXPIRED"), pendingNow, needsRefund };
  }

  /**
   * Starts a payment of one of the user's orders (G4): the order must be PENDING_PAYMENT within its window; the amount
   * is the order total read from order-service (never from the client), and chargedXaf is what Campay collects (the
   * test amount in demo mode, R5). Payment(PENDING) is saved first, then Campay's collect with external_reference = its id.
   * - The same (user, Idempotency-Key) returns the same payment (concurrent duplicates too: one row, one collect).
   * - At most one PENDING payment per order (a partial unique index): a new attempt while one waits is refused with
   *   PAYMENT_PENDING + its id, after asking Campay whether it ended meanwhile. FAILED or EXPIRED ones do not block.
   * - Collect refused or unanswered: this payment is FAILED and the order stays payable until its own window ends. If
   *   Campay did send the prompt and the customer approves, the webhook still records the (late) success.
   */
  @GrpcMethod(payment.PAYMENT_SERVICE_NAME)
  async initiatePayment(req: payment.InitiatePaymentRequest): Promise<payment.Payment> {
    if (!req.userId || !req.orderId) throw rpcError(status.INVALID_ARGUMENT, "userId and orderId are required");
    const idempotencyKey = parse(idempotencyKeySchema, req.idempotencyKey, "idempotencyKey");
    if (!PAYMENT_CHANNELS.includes(req.channel as PaymentChannel)) throw rpcError(status.INVALID_ARGUMENT, "channel: MTN_MOMO or ORANGE_MONEY");
    const phone = parse(phoneSchema, req.payerPhone, "phone");
    const db = this.prisma.db;
    const replay = async () => {
      const p = await db.payment.findUnique({ where: { userId_idempotencyKey: { userId: req.userId, idempotencyKey } } });
      if (p && p.orderId !== req.orderId) throw rpcError(status.INVALID_ARGUMENT, "This Idempotency-Key was used for another order");
      return p;
    };
    const done = await replay();
    if (done) return this.view(done);

    const o = await remote(this.orders.getOrder({ id: req.orderId, userId: req.userId })); // another user's order: NOT_FOUND
    if (o.status !== "PENDING_PAYMENT" || Date.parse(o.expiresAt) <= Date.now())
      throw rpcError(status.FAILED_PRECONDITION, "This order can no longer be paid", { error: "ORDER_NOT_PAYABLE", status: o.status });
    for (const waiting of await db.payment.findMany({ where: { orderId: o.id, status: "PENDING" } }))
      await this.refresh(waiting).catch((e: unknown) => this.log.warn(`payment ${waiting.id}: status check failed: ${String(e)}`));
    if (await db.payment.count({ where: { orderId: o.id, status: "SUCCESSFUL", needsRefund: false } }))
      throw rpcError(status.FAILED_PRECONDITION, "This order is already paid", { error: "ALREADY_PAID" });

    let p: Row;
    try {
      p = await db.payment.create({
        data: {
          orderId: o.id,
          orderNumber: o.number,
          userId: req.userId,
          channel: req.channel as PaymentChannel,
          amountXaf: o.totalXaf,
          chargedXaf: this.campay.config.testAmountXaf ?? o.totalXaf,
          payerPhone: phone,
          idempotencyKey,
          expiresAt: new Date(Date.now() + PAYMENT_WINDOW_SECONDS * 1000),
          nextCheckAt: new Date(Date.now() + backoffSeconds(0) * 1000),
        },
      });
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      const won = await replay(); // a concurrent request with the same key
      if (won) return this.view(won);
      const waiting = await db.payment.findFirst({ where: { orderId: o.id, status: "PENDING" }, select: { id: true } });
      throw rpcError(status.FAILED_PRECONDITION, "A payment of this order is waiting for approval on the phone", { error: "PAYMENT_PENDING", paymentId: waiting?.id });
    }

    let c: CampayCollect;
    try {
      c = await this.campay.collect({ amountXaf: p.chargedXaf, phone, description: `Commande ${o.number}`, externalReference: p.id });
    } catch (e) {
      this.log.warn(`payment ${p.id}: collect failed: ${String(e)}`);
      return this.view(await this.apply(p.id, { status: "FAILED", reason: e instanceof CampayRejected ? e.message : "Payment provider unavailable" }));
    }
    // The prompt is on its way: a database error from here on leaves the payment PENDING (a retry with the same key
    // returns it; the webhook adopts the reference), never FAILED, which would invite a second payment.
    return this.view(await db.payment.update({ where: { id: p.id }, data: { providerReference: c.reference, ussdCode: c.ussd_code ?? null } }));
  }

  /** By id, or the latest payment of an order. With userId (always set by the gateway), another user's is NOT_FOUND. */
  @GrpcMethod(payment.PAYMENT_SERVICE_NAME)
  async getPayment(ref: payment.PaymentRef): Promise<payment.Payment> {
    if (!ref.id && !ref.orderId) throw rpcError(status.INVALID_ARGUMENT, "id or orderId is required");
    const owner = ref.userId ? { userId: ref.userId } : {};
    const p = await this.prisma.db.payment.findFirst({
      where: ref.id ? { id: ref.id, ...owner } : { orderId: ref.orderId, ...owner },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    if (!p) throw rpcError(status.NOT_FOUND, "Payment not found");
    return this.view(p);
  }

  /**
   * Campay's callback (R5): the JWT signature must verify with CAMPAY_WEBHOOK_KEY; then the payment (by our
   * external_reference, else Campay's reference) is re-queried from Campay. The query string's status and amount are
   * never used. A replayed (still validly signed) webhook therefore only repeats a status query.
   */
  @GrpcMethod(payment.PAYMENT_SERVICE_NAME)
  async handleCampayWebhook(req: payment.CampayWebhook): Promise<payment.Empty> {
    const q = new URLSearchParams(req.queryString);
    if (!verifySignature(req.signature || q.get("signature") || undefined, this.campay.config.webhookKey))
      throw rpcError(status.UNAUTHENTICATED, "Invalid signature");
    const ours = q.get("external_reference");
    const theirs = q.get("reference") ?? undefined;
    const db = this.prisma.db;
    const p = (ours && (await db.payment.findUnique({ where: { id: ours } }))) || (theirs && (await db.payment.findUnique({ where: { providerReference: theirs } })));
    if (!p) {
      this.log.warn(`webhook for an unknown payment (external_reference ${ours}, reference ${theirs})`);
      throw rpcError(status.NOT_FOUND, "Unknown payment");
    }
    await this.refresh(p, theirs).catch((e: unknown) => {
      if (e instanceof RpcException) throw e;
      this.log.warn(`webhook for payment ${p.id}: status check failed, the poller catches up: ${String(e)}`);
      throw rpcError(status.UNAVAILABLE, "Payment provider unavailable");
    });
    return {};
  }

  /**
   * Asks Campay for the payment's status and applies the answer. `candidate`: a reference from a webhook, used only when
   * collect never told us ours (its reply was lost) and only if Campay's answer names this payment as external_reference.
   */
  async refresh(p: Row, candidate?: string): Promise<Row> {
    const reference = p.providerReference ?? candidate;
    if (!reference) return p; // nothing to ask yet
    const t = await this.campay.status(reference);
    if (t.external_reference ? t.external_reference !== p.id : !p.providerReference) {
      this.log.error(`Campay transaction ${reference} is not payment ${p.id} (external_reference ${t.external_reference}): ignored`);
      return p;
    }
    return this.apply(p.id, judge(p, t, this.sandbox), { ...t, checkedAt: new Date().toISOString() }, p.providerReference ? undefined : reference);
  }

  /** THE status change, under the payment's row lock, with its event (outbox) in the same transaction. */
  async apply(id: string, v: Verdict, event?: object, reference?: string): Promise<Row> {
    const { row, changed } = await this.prisma.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM payments."Payment" WHERE id = ${id} FOR UPDATE`;
      const p = await tx.payment.findUniqueOrThrow({ where: { id } });
      const adopt = reference && !p.providerReference ? { providerReference: reference } : {};
      if (v.status === "PENDING" || !canApply(p, v)) return { row: reference && !p.providerReference ? await tx.payment.update({ where: { id }, data: adopt }) : p, changed: false };
      const updated = await tx.payment.update({
        where: { id },
        data: {
          ...adopt,
          status: v.status,
          failureReason: v.status === "SUCCESSFUL" ? null : v.reason,
          ...(v.status !== "SUCCESSFUL" && v.refund ? { needsRefund: true, refundReason: v.refund } : {}),
          ...(event ? { rawProviderEvents: [...(p.rawProviderEvents as Prisma.JsonArray), event as Prisma.InputJsonObject] } : {}),
          // A success waits for its order: the poller re-sends payment.succeeded if the order is not PAID by then.
          // `checks` counts those re-sends from here on (it counted status checks while PENDING).
          nextCheckAt: new Date(Date.now() + (v.status === "SUCCESSFUL" ? RESEND_SECONDS * 1000 : 0)),
          ...(v.status === "SUCCESSFUL" ? { checks: 0 } : {}),
        },
      });
      const e = paymentEvent(updated);
      if (e) await tx.paymentsOutboxEvent.create({ data: e });
      return { row: updated, changed: true };
    });
    if (!changed) return row;
    this.log.log(`payment ${id} -> ${row.status}`);
    if (row.needsRefund) this.alert(row);
    return row;
  }

  /** Ops log; the admins get a REFUND_NEEDED notification from the event (payment.failed / order.payment_rejected). Durable flag: needsRefund. */
  alert(p: Row) {
    this.log.error(`ADMIN ALERT (G5): payment ${p.id} of order ${p.orderId} (${p.chargedXaf} XAF) needs a refund: ${p.refundReason}`);
  }

  private async tick() {
    if (this.polling) return;
    this.polling = true;
    try {
      await this.poll();
    } catch (e) {
      this.log.error(e); // database down or reset: the next tick tries again
    } finally {
      this.polling = false;
    }
  }

  /**
   * Polling fallback (R5), safe across replicas: due rows are claimed in one statement (FOR UPDATE SKIP LOCKED, their
   * next check pushed LEASE_SECONDS ahead), then checked one by one outside any transaction. Due = PENDING at its next
   * check, SUCCESSFUL whose order is not PAID yet (payment.succeeded re-sent every RESEND_SECONDS), or EXPIRED and still in its late window (see
   * LATE_SECONDS). `only`: these payment ids (tests on a shared database). Returns how many were checked.
   */
  async poll(only?: string[]): Promise<number> {
    let n = 0;
    for (;;) {
      const due = await this.prisma.db.$queryRaw<{ id: string }[]>`
        UPDATE payments."Payment" SET "nextCheckAt" = (now() AT TIME ZONE 'UTC') + make_interval(secs => ${LEASE_SECONDS})
        WHERE id IN (
          SELECT id FROM payments."Payment"
          WHERE "nextCheckAt" <= (now() AT TIME ZONE 'UTC')
            AND (status = 'PENDING' OR (status = 'SUCCESSFUL' AND "orderSyncedAt" IS NULL AND NOT "needsRefund")
              OR (status = 'EXPIRED' AND "providerReference" IS NOT NULL
                  AND "expiresAt" > (now() AT TIME ZONE 'UTC') - make_interval(secs => ${LATE_SECONDS})))
            ${only ? Prisma.sql`AND id IN (${Prisma.join(only)})` : Prisma.empty}
          ORDER BY "nextCheckAt" LIMIT ${POLL_BATCH} FOR UPDATE SKIP LOCKED)
        RETURNING id`;
      for (const { id } of due) await this.check(id).catch((e: unknown) => this.log.warn(`payment ${id}: check failed, retried later: ${String(e)}`));
      n += due.length;
      if (due.length < POLL_BATCH) return n;
    }
  }

  private async check(id: string) {
    const p = await this.prisma.db.payment.findUniqueOrThrow({ where: { id } });
    if (p.status === "SUCCESSFUL") {
      if (p.needsRefund || p.orderSyncedAt) return;
      const wait = resendDelaySeconds(p.checks + 1);
      this.log.warn(`payment ${id}: order ${p.orderId} still not paid, payment.succeeded sent again (next in ${wait} s)`);
      if (wait === RESEND_MAX_SECONDS && resendDelaySeconds(p.checks) < RESEND_MAX_SECONDS)
        this.log.error(`ADMIN ALERT: payment ${id} succeeded but order ${p.orderId} is still not confirmed PAID after 9 re-sends over ~2 days (daily from now on): check order-service.payments.dead and payment-service.orders.dead`);
      await this.prisma.db.$transaction([
        this.prisma.db.paymentsOutboxEvent.create({ data: paymentEvent(p)! }),
        this.prisma.db.payment.update({ where: { id }, data: { checks: { increment: 1 }, nextCheckAt: new Date(Date.now() + wait * 1000) } }),
      ]);
      return;
    }
    if (p.status === "EXPIRED") {
      // Approved just after the wait while the webhook was lost? A success applies (canApply); otherwise ask again later.
      if ((await this.refresh(p)).status === "EXPIRED")
        await this.prisma.db.payment.updateMany({ where: { id, status: "EXPIRED" }, data: { nextCheckAt: new Date(Date.now() + LATE_CHECK_SECONDS * 1000) } });
      return;
    }
    if (p.status !== "PENDING") return;
    const expired = p.expiresAt.getTime() <= Date.now();
    let row = p;
    try {
      row = await this.refresh(p);
    } catch (e) {
      if (!expired) throw e;
      // ponytail: Campay unreachable at the end of the wait: expired anyway (the order may get a new attempt); a later
      // success still arrives by webhook.
      this.log.warn(`payment ${id}: last status check failed, expiring: ${String(e)}`);
    }
    if (row.status !== "PENDING") return;
    if (expired) {
      await this.apply(id, { status: "EXPIRED", reason: "Not approved in time" });
      return;
    }
    await this.prisma.db.payment.updateMany({
      where: { id, status: "PENDING" },
      // Never past the end of the wait, so it EXPIRES on time (the countdown, and a new attempt, are not held back).
      data: { checks: { increment: 1 }, nextCheckAt: new Date(Math.min(Date.now() + backoffSeconds(row.checks + 1) * 1000, row.expiresAt.getTime())) },
    });
  }
}

/**
 * Consumer of order-service's answers (R2): order.status_changed to PAID by this payment -> orderSyncedAt (the waiting
 * screen's "orderPaid"); order.payment_rejected, or a paid order CANCELLED by staff -> the payment is flagged for a
 * refund (G5). All are conditional
 * updates, so a redelivery changes nothing.
 */
/** refundReason prefix of a payment order-service refused (order.payment_rejected). */
const REJECTED = "Order not paid: ";

@Injectable()
export class OrderEvents implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(OrderEvents.name);
  private consumer?: Consumer;

  constructor(
    private readonly prisma: PrismaService,
    private readonly rabbit: Rabbit,
  ) {}

  onApplicationBootstrap() {
    this.consumer = consumeEvents(this.rabbit, "payment-service.orders", (e) => this.handle(e), { concurrency: 4 });
  }

  async onModuleDestroy() {
    await this.consumer?.close();
  }

  async handle(e: DomainEvent) {
    const db = this.prisma.db;
    if (e.type === "order.status_changed" && e.data.to === "PAID" && e.data.paymentId) {
      await db.payment.updateMany({ where: { id: e.data.paymentId, orderSyncedAt: null }, data: { orderSyncedAt: new Date() } });
      // An earlier delivery of this payment was rejected (no copy left), a later one paid the order (staff restocked):
      // the rejection's refund flag no longer holds. A staff cancel's flag stays.
      const { count } = await db.payment.updateMany({
        where: { id: e.data.paymentId, needsRefund: true, refundReason: { startsWith: REJECTED } },
        data: { needsRefund: false, refundReason: null },
      });
      if (count) this.log.error(`ADMIN ALERT: payment ${e.data.paymentId} paid order ${e.data.orderId} after an earlier rejection; refund flag cleared`);
    } else if (e.type === "order.status_changed" && e.data.to === "CANCELLED" && e.data.paymentId) {
      // A paid order cancelled by staff (Phase 9): the payment that paid it (named by the event: its PAID event may not be
      // handled yet, the consumer runs 4 at once) is refunded by hand until refunds exist (F29).
      const refundReason = `Order cancelled after payment: ${e.data.reason ?? ""}`.trim();
      // Takes over a rejection's flag too: a late PAID event clears only rejection flags, never this one.
      const { count } = await db.payment.updateMany({
        where: { id: e.data.paymentId, OR: [{ needsRefund: false }, { refundReason: { startsWith: REJECTED } }] },
        data: { needsRefund: true, refundReason },
      });
      if (count) this.log.error(`ADMIN ALERT: order ${e.data.orderId} cancelled after payment; refund needed`);
    } else if (e.type === "order.payment_rejected") {
      const refundReason = `${REJECTED}${e.data.error}: ${e.data.reason}`;
      // orderSyncedAt set: this payment paid the order after all (its PAID event came first), nothing to refund.
      const { count } = await db.payment.updateMany({ where: { id: e.data.paymentId, needsRefund: false, orderSyncedAt: null }, data: { needsRefund: true, refundReason } });
      if (count) this.log.error(`ADMIN ALERT (G5): payment ${e.data.paymentId} of order ${e.data.orderId} needs a refund: ${refundReason}`);
    }
  }
}
