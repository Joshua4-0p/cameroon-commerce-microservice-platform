import { Body, Controller, Get, Header, Headers, HttpCode, Inject, type OnModuleInit, Param, Post, Req, UseGuards } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import type { ClientGrpc } from "@nestjs/microservices";
import {
  IDEMPOTENCY_HEADER,
  idempotencyKeySchema,
  initiatePaymentSchema,
  type PaymentOptionsView,
  type PaymentView,
  type z,
} from "@repo/contracts";
import { payment } from "@repo/proto";
import { firstValueFrom } from "rxjs";
import { type AuthedUser, CurrentUser, Public } from "./auth.guard";
import { UserThrottlerGuard } from "./throttler-redis.storage";
import { ZodPipe } from "./zod.pipe";

/** Each attempt sends a USSD prompt to a phone: 6 per user per 5 minutes is plenty for retries and operator switches. */
export const INITIATE_LIMIT = { limit: 6, ttl: 300_000 };

/** What a customer sees of a payment: no Campay reference, no user id. */
const forCustomer = ({ providerReference: _ref, userId: _user, ...p }: payment.Payment) => p as PaymentView;

/** Mobile Money payments (S4, G4, F06, R5). The user id is always the token subject; another user's payment is a 404. */
@Controller()
export class PaymentsController implements OnModuleInit {
  private payments!: payment.PaymentServiceClient;

  constructor(@Inject("payment") private readonly client: ClientGrpc) {}

  onModuleInit() {
    this.payments = this.client.getService<payment.PaymentServiceClient>(payment.PAYMENT_SERVICE_NAME);
  }

  /** Demo mode (R5): the payment step shows "TEST MODE — {testAmountXaf} FCFA will be charged" before anything starts. */
  @Public()
  @Get("payments/options")
  @Header("Cache-Control", "no-store")
  options(): Promise<PaymentOptionsView> {
    return firstValueFrom(this.payments.getPaymentOptions({})) as Promise<PaymentOptionsView>;
  }

  /**
   * 201 + the payment: PENDING with the USSD code (the phone prompt is on its way), or FAILED when Campay refused or did
   * not answer (start a new attempt). Idempotency-Key required, one per attempt: a retry with it returns the same payment.
   * 409 PAYMENT_PENDING (+ paymentId) while another attempt waits; 409 ORDER_NOT_PAYABLE / ALREADY_PAID.
   * 429 after INITIATE_LIMIT attempts (per user, Redis).
   */
  @Post("me/orders/:id/payments")
  @UseGuards(UserThrottlerGuard)
  @Throttle({ default: INITIATE_LIMIT })
  async initiate(
    @CurrentUser() user: AuthedUser,
    @Param("id") orderId: string,
    @Headers(IDEMPOTENCY_HEADER) key: string | undefined,
    @Body(new ZodPipe(initiatePaymentSchema)) b: z.output<typeof initiatePaymentSchema>,
  ): Promise<PaymentView> {
    const idempotencyKey = new ZodPipe(idempotencyKeySchema).transform(key);
    return forCustomer(await firstValueFrom(this.payments.initiatePayment({ orderId, userId: user.id, channel: b.channel, payerPhone: b.phone, idempotencyKey })));
  }

  /** The order's latest payment (resume the waiting screen after a reload); 404 when there is none. */
  @Get("me/orders/:id/payment")
  @Header("Cache-Control", "no-store")
  async latest(@CurrentUser() user: AuthedUser, @Param("id") orderId: string): Promise<PaymentView> {
    return forCustomer(await firstValueFrom(this.payments.getPayment({ orderId, userId: user.id })));
  }

  /** Poll it every 3 s while PENDING (F06). */
  @Get("me/payments/:id")
  @Header("Cache-Control", "no-store")
  async get(@CurrentUser() user: AuthedUser, @Param("id") id: string): Promise<PaymentView> {
    return forCustomer(await firstValueFrom(this.payments.getPayment({ id, userId: user.id })));
  }

  /**
   * Campay's callback (a GET, so no CSRF header; public). The raw query string goes to payment-service, which checks the
   * JWT signature and re-queries Campay: nothing in the query is trusted here. 401 bad signature, 404 unknown payment.
   * Never rate-limited: Campay sends each webhook once (a throttled one would be lost; the poller is only a fallback).
   * A forged one costs one HMAC check, or one status query when it carries a valid signature.
   */
  @Public()
  @Get("webhooks/campay")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async campay(@Req() req: { originalUrl?: string; url: string }) {
    const url = req.originalUrl ?? req.url;
    const queryString = url.includes("?") ? url.slice(url.indexOf("?") + 1) : "";
    await firstValueFrom(this.payments.handleCampayWebhook({ queryString, signature: "" }));
    return { received: true };
  }
}
