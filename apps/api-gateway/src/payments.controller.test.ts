import { status } from "@grpc/grpc-js";
import { type INestApplication, Module } from "@nestjs/common";
import { APP_FILTER, APP_GUARD, NestFactory } from "@nestjs/core";
import { ThrottlerModule } from "@nestjs/throttler";
import { ACCESS_COOKIE, CSRF_HEADER, IDEMPOTENCY_HEADER } from "@repo/contracts";
import { ERROR_DETAILS_KEY } from "@repo/proto";
import { SignJWT } from "jose";
import { of, throwError } from "rxjs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthGuard } from "./auth.guard";
import { GrpcExceptionFilter } from "./grpc-exception.filter";
import { PAYMENT_CALL_DEADLINE_MS, PaymentsController } from "./payments.controller";

const SECRET = "test-only-secret-at-least-32-characters-long";
process.env.JWT_ACCESS_SECRET = SECRET;

const aPayment = {
  id: "p1",
  orderId: "o1",
  userId: "user-1",
  channel: "MTN_MOMO",
  status: "PENDING",
  amountXaf: 13500,
  chargedXaf: 25,
  testMode: true,
  payerPhone: "+237677123456",
  providerReference: "campay-ref",
  ussdCode: "*126#",
  expiresAt: "2026-12-16T10:05:00.000Z",
  createdAt: "2026-12-16T10:00:00.000Z",
  needsRefund: false,
  orderPaid: false,
};
const svc = {
  getPaymentOptions: vi.fn((_req: unknown) => of({ testMode: true, testAmountXaf: 25 })),
  initiatePayment: vi.fn((_req: unknown) => of(aPayment)),
  getPayment: vi.fn((_req: unknown) => of(aPayment)),
  handleCampayWebhook: vi.fn((_req: unknown) => of({})),
};

@Module({
  imports: [ThrottlerModule.forRoot({ throttlers: [{ ttl: 60_000, limit: 20 }] })], // in-memory counters here
  controllers: [PaymentsController],
  providers: [
    { provide: "payment", useValue: { getService: () => svc } },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_FILTER, useClass: GrpcExceptionFilter },
  ],
})
class TestModule {}

const token = (sub = "user-1") =>
  new SignJWT({ role: "CUSTOMER" }).setProtectedHeader({ alg: "HS256" }).setSubject(sub).setExpirationTime("15m").sign(new TextEncoder().encode(SECRET));
const key = "0b7e9a52-3c1d-4f6e-9a8b-1c2d3e4f5a6b";

describe("payment routes", () => {
  let app: INestApplication;
  let base: string;
  const call = (path: string, init: { method?: string; cookie?: string; body?: unknown; headers?: Record<string, string>; csrf?: boolean } = {}) =>
    fetch(`${base}${path}`, {
      method: init.method ?? "GET",
      headers: { "content-type": "application/json", ...(init.csrf !== false && { [CSRF_HEADER]: "1" }), ...(init.cookie && { cookie: init.cookie }), ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  const signedIn = async (sub?: string) => `${ACCESS_COOKIE}=${await token(sub)}`;

  beforeAll(async () => {
    app = await NestFactory.create(TestModule, { logger: false });
    await app.listen(0);
    base = await app.getUrl();
  });
  afterAll(() => app.close());
  beforeEach(() => vi.clearAllMocks());

  it("initiate: signed in, Idempotency-Key and body checked; user id from the token; no Campay reference or user id out", async () => {
    const body = { channel: "MTN_MOMO", phone: "6 77 12 34 56" };
    const headers = { [IDEMPOTENCY_HEADER]: key };
    expect((await call("/me/orders/o1/payments", { method: "POST", body, headers })).status).toBe(401);
    const cookie = await signedIn();
    expect((await call("/me/orders/o1/payments", { method: "POST", body, headers, cookie, csrf: false })).status).toBe(403);
    expect((await call("/me/orders/o1/payments", { method: "POST", body, cookie })).status).toBe(400);
    expect((await call("/me/orders/o1/payments", { method: "POST", body: { ...body, phone: "12" }, headers, cookie })).status).toBe(400);
    expect((await call("/me/orders/o1/payments", { method: "POST", body: { ...body, channel: "VISA" }, headers, cookie })).status).toBe(400);
    expect(svc.initiatePayment).not.toHaveBeenCalled();

    const res = await call("/me/orders/o1/payments", { method: "POST", body: { ...body, userId: "someone-else", amountXaf: 1 }, headers, cookie });
    expect(res.status).toBe(201);
    expect(svc.initiatePayment.mock.calls[0][0]).toEqual({ orderId: "o1", userId: "user-1", channel: "MTN_MOMO", payerPhone: "+237677123456", idempotencyKey: key });
    // Its own deadline (A-M4): Campay may take two slow requests; the default 15 s would give a 504 with the prompt sent.
    const [, , options] = svc.initiatePayment.mock.calls[0] as unknown as [unknown, unknown, { deadline: number }];
    expect(options.deadline - Date.now()).toBeGreaterThan(PAYMENT_CALL_DEADLINE_MS - 5_000);
    const shown: Partial<typeof aPayment> = { ...aPayment };
    delete shown.providerReference;
    delete shown.userId;
    expect(await res.json()).toEqual(shown);
  });

  it("initiate errors keep their details (409 PAYMENT_PENDING + paymentId)", async () => {
    svc.initiatePayment.mockReturnValueOnce(
      throwError(() => ({ code: status.FAILED_PRECONDITION, details: "A payment of this order is waiting", metadata: { get: (k: string) => (k === ERROR_DETAILS_KEY ? ['{"error":"PAYMENT_PENDING","paymentId":"p0"}'] : []) } })),
    );
    const res = await call("/me/orders/o1/payments", { method: "POST", body: { channel: "ORANGE_MONEY", phone: "699112233" }, headers: { [IDEMPOTENCY_HEADER]: key }, cookie: await signedIn() });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ statusCode: 409, message: "A payment of this order is waiting", error: "PAYMENT_PENDING", paymentId: "p0" });
  });

  it("initiate is rate-limited per user (6 per 5 min, then 429); another user is not affected; the webhook never is", async () => {
    const body = { channel: "MTN_MOMO", phone: "677123456" };
    const headers = { [IDEMPOTENCY_HEADER]: key };
    const [a, b] = [await signedIn("user-rl-a"), await signedIn("user-rl-b")];
    const codes = [];
    for (let i = 0; i < 7; i++) codes.push((await call("/me/orders/o1/payments", { method: "POST", body, headers, cookie: a })).status);
    expect(codes).toEqual([201, 201, 201, 201, 201, 201, 429]);
    expect((await call("/me/orders/o1/payments", { method: "POST", body, headers, cookie: b })).status).toBe(201);
    for (let i = 0; i < 30; i++) expect((await call("/webhooks/campay?signature=x", { csrf: false })).status).toBe(200);
  });

  it("status: the token's user only (another user's is the service's 404), not cached", async () => {
    const cookie = await signedIn("user-9");
    expect((await call("/me/payments/p1")).status).toBe(401);
    const res = await call("/me/payments/p1", { cookie });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(svc.getPayment).toHaveBeenCalledWith({ id: "p1", userId: "user-9" });
    await call("/me/orders/o1/payment", { cookie });
    expect(svc.getPayment).toHaveBeenLastCalledWith({ orderId: "o1", userId: "user-9" });
    svc.getPayment.mockReturnValueOnce(throwError(() => ({ code: status.NOT_FOUND, details: "Payment not found" })));
    expect((await call("/me/payments/p1", { cookie })).status).toBe(404);
  });

  it("webhook: public GET without CSRF; the raw query string is forwarded as is; 401 on a bad signature", async () => {
    const qs = "status=SUCCESSFUL&reference=r%201&amount=25&external_reference=p1&signature=a.b.c";
    const res = await call(`/webhooks/campay?${qs}`, { csrf: false });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
    expect(svc.handleCampayWebhook).toHaveBeenCalledWith({ queryString: qs, signature: "" }, expect.anything(), { deadline: expect.any(Number) as number });
    svc.handleCampayWebhook.mockReturnValueOnce(throwError(() => ({ code: status.UNAUTHENTICATED, details: "Invalid signature" })));
    expect((await call(`/webhooks/campay?${qs}`, { csrf: false })).status).toBe(401);
  });

  it("options: public", async () => {
    const res = await call("/payments/options", { csrf: false });
    expect(await res.json()).toEqual({ testMode: true, testAmountXaf: 25 });
  });
});
