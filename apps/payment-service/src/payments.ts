import { status } from "@grpc/grpc-js";
import { Controller, Inject, Logger, type OnApplicationBootstrap, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { type ClientGrpc, GrpcMethod, RpcException } from "@nestjs/microservices";
import { idempotencyKeySchema, PAYMENT_CHANNELS, type PaymentChannel, phoneSchema, type z } from "@repo/contracts";
import { Prisma, type Payment as Row } from "@repo/database";
import { ERROR_DETAILS_KEY, order, payment } from "@repo/proto";
import { PrismaService, remote, rpcError } from "@repo/service-kit";
import { type CampayCollect, CampayClient, CampayRejected, type CampayTransaction, verifySignature } from "./campay";

/** How long a payment waits for the customer's approval on the phone before it is EXPIRED (a new attempt may then start). */
export const PAYMENT_WINDOW_SECONDS = 300;
const POLL_EVERY_MS = 5_000;
const POLL_BATCH = 20;
/** A claimed row is skipped by other pollers (replicas) this long, also when its check fails. */
const LEASE_SECONDS = 60;
/** Polling fallback (webhooks can be lost): 5, 10, 20, then every 30 s. */
export const backoffSeconds = (checks: number) => Math.min(5 * 2 ** checks, 30);
const ORDER_RETRY_MS = 15_000;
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
 */
export function judge(p: { chargedXaf: number }, t: Pick<CampayTransaction, "status" | "amount" | "currency" | "reason">): Verdict {
  if (t.status === "SUCCESSFUL") {
    if (t.currency === "XAF" && Number(t.amount) === p.chargedXaf) return { status: "SUCCESSFUL" };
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

/** Code, message and error-details of a failed call to another service (remote() turns it into an RpcException). */
function failureOf(e: unknown): { code?: status; text: string } {
  if (!(e instanceof RpcException)) return { text: String(e) };
  const err = e.getError() as { code?: status; message?: string; metadata?: { get(k: string): unknown[] } };
  const raw = err.metadata?.get(ERROR_DETAILS_KEY)[0];
  const details = raw ? (JSON.parse(String(raw)) as { error?: string }) : {};
  return { code: err.code, text: `${details.error ?? status[err.code ?? status.UNKNOWN]}: ${err.message}` };
}

/**
 * Mobile Money payments through Campay (S4, G4, G5, R5). Every status change goes through apply(): Campay's answer to a
 * status query, under the payment's row lock, through canApply(). The webhook and the poller only trigger that query,
 * so a replayed webhook, or a webhook racing the poller, applies a change once.
 */
@Controller()
export class PaymentController implements Pick<payment.PaymentServiceController, "initiatePayment" | "getPayment" | "handleCampayWebhook" | "getPaymentOptions">, OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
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
    return this.apply(p.id, judge(p, t), { ...t, checkedAt: new Date().toISOString() }, p.providerReference ? undefined : reference);
  }

  /** THE status change, under the payment's row lock. A new success then pays the order. */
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
          nextCheckAt: new Date(),
        },
      });
      return { row: updated, changed: true };
    });
    if (!changed) return row;
    this.log.log(`payment ${id} -> ${row.status}`);
    if (row.needsRefund) this.alert(row);
    return row.status === "SUCCESSFUL" ? this.syncOrder(row) : row;
  }

  /**
   * order-service MarkOrderPaid, with the same payment id until it answers (idempotent there). Any FAILED_PRECONDITION
   * (paid too late and no copies left, order cancelled, already paid by another payment) or NOT_FOUND: this payment will
   * never pay the order, so it is flagged for a refund (G5). Other errors (order-service down): the poller retries.
   * ponytail: direct gRPC call; Phase 7 moves it onto the payment.succeeded event (outbox).
   */
  async syncOrder(p: Row): Promise<Row> {
    const db = this.prisma.db;
    try {
      await remote(this.orders.markOrderPaid({ orderId: p.orderId, paymentId: p.id }));
      return await db.payment.update({ where: { id: p.id }, data: { orderSyncedAt: new Date() } });
    } catch (e) {
      const { code, text } = failureOf(e);
      if (code === status.FAILED_PRECONDITION || code === status.NOT_FOUND) {
        const row = await db.payment.update({ where: { id: p.id }, data: { needsRefund: true, refundReason: `Order not paid: ${text}` } });
        this.alert(row);
        return row;
      }
      this.log.warn(`payment ${p.id}: order ${p.orderId} not marked paid yet, retrying: ${text}`);
      return db.payment.update({ where: { id: p.id }, data: { nextCheckAt: new Date(Date.now() + ORDER_RETRY_MS) } });
    }
  }

  /** ponytail: an error log until Phase 7's admin notifications; the durable flag is Payment.needsRefund (admin list: Phase 9). */
  private alert(p: Row) {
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
   * check, SUCCESSFUL whose order update has not gone through yet, or EXPIRED and still in its late window (see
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
      if (!p.needsRefund && !p.orderSyncedAt) await this.syncOrder(p);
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
