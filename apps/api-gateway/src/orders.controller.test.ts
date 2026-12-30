import { type INestApplication, Module } from "@nestjs/common";
import { APP_GUARD, NestFactory } from "@nestjs/core";
import { ThrottlerModule } from "@nestjs/throttler";
import { ACCESS_COOKIE, CSRF_HEADER, GUEST_CART_COOKIE, IDEMPOTENCY_HEADER, REFRESH_COOKIE } from "@repo/contracts";
import { SignJWT } from "jose";
import { of } from "rxjs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthGuard } from "./auth.guard";
import { CartController, CHECKOUT_LIMIT, OrdersController } from "./orders.controller";

const SECRET = "test-only-secret-at-least-32-characters-long";
process.env.JWT_ACCESS_SECRET = SECRET;

const cart = { items: [], subtotalXaf: 0, itemCount: 0 };
const anOrder = {
  id: "o1",
  number: "CMD-00001",
  status: "PENDING_PAYMENT",
  history: [{ toStatus: "PENDING_PAYMENT", actorId: "user-1", reason: "Order placed", at: "2026-12-16T10:00:00.000Z" }],
};
const svc = {
  getCart: vi.fn((_req: unknown) => of(cart)),
  addCartItem: vi.fn((_req: unknown) => of(cart)),
  setCartItem: vi.fn((_req: unknown) => of(cart)),
  checkout: vi.fn((_req: unknown) => of(anOrder)),
  listOrders: vi.fn((_req: unknown) => of({ items: [anOrder], total: 1, page: 1, pageSize: 10 })),
  getOrder: vi.fn((_req: unknown) => of(anOrder)),
};

@Module({
  imports: [ThrottlerModule.forRoot({ throttlers: [{ ttl: 60_000, limit: 20 }] })], // in-memory counters here
  controllers: [CartController, OrdersController],
  providers: [
    { provide: "order", useValue: { getService: () => svc } },
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
})
class TestModule {}

const token = (sub = "user-1") =>
  new SignJWT({ role: "CUSTOMER" }).setProtectedHeader({ alg: "HS256" }).setSubject(sub).setExpirationTime("15m").sign(new TextEncoder().encode(SECRET));
const guest = "G".repeat(43);
const key = "0b7e9a52-3c1d-4f6e-9a8b-1c2d3e4f5a6b";

describe("cart, checkout and my-orders routes", () => {
  let app: INestApplication;
  let base: string;
  const call = (path: string, init: { method?: string; cookie?: string; body?: unknown; headers?: Record<string, string>; csrf?: boolean } = {}) =>
    fetch(`${base}${path}`, {
      method: init.method ?? "GET",
      headers: {
        "content-type": "application/json",
        ...(init.csrf !== false && { [CSRF_HEADER]: "1" }),
        ...(init.cookie && { cookie: init.cookie }),
        ...init.headers,
      },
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

  it("a guest with no cart: GET is an empty cart, not cached, and creates nothing", async () => {
    const res = await call("/cart");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(await res.json()).toEqual(cart);
    expect(svc.getCart).not.toHaveBeenCalled();
  });

  it("a guest's first add issues the httpOnly guest cookie; later writes reuse it; prices from the client are dropped", async () => {
    expect((await call("/cart/items", { method: "POST", body: { variantId: "v1" }, csrf: false })).status).toBe(403);
    const res = await call("/cart/items", { method: "POST", body: { variantId: "v1", quantity: 2, unitPriceXaf: 1 } });
    expect(res.status).toBe(200);
    const cookie = res.headers.get("set-cookie")!;
    expect(cookie).toMatch(new RegExp(`^${GUEST_CART_COOKIE}=[A-Za-z0-9_-]{43}; Max-Age=2592000; Path=/; Expires=.+; HttpOnly; SameSite=Lax$`));
    const issued = cookie.split(";")[0].split("=")[1];
    expect(svc.addCartItem).toHaveBeenCalledWith({ cart: { guestToken: issued }, variantId: "v1", quantity: 2 });

    await call("/cart/items/v1", { method: "PUT", body: { quantity: 5 }, cookie: `${GUEST_CART_COOKIE}=${guest}` });
    expect(svc.setCartItem).toHaveBeenLastCalledWith({ cart: { guestToken: guest }, variantId: "v1", quantity: 5 });
    await call("/cart/items/v1", { method: "DELETE", cookie: `${GUEST_CART_COOKIE}=${guest}` });
    expect(svc.setCartItem).toHaveBeenLastCalledWith({ cart: { guestToken: guest }, variantId: "v1", quantity: 0 });
    await call("/cart", { cookie: `${GUEST_CART_COOKIE}=${guest}` });
    expect(svc.getCart).toHaveBeenLastCalledWith({ guestToken: guest });
    expect((await call("/cart/items/v1", { method: "PUT", body: { quantity: 21 } })).status).toBe(400);
  });

  it("signed in: the user's cart (token subject), no guest cookie; a stale session gets 401 so the client refreshes", async () => {
    const res = await call("/cart/items", { method: "POST", body: { variantId: "v1" }, cookie: await signedIn("user-7") });
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(svc.addCartItem).toHaveBeenCalledWith({ cart: { userId: "user-7" }, variantId: "v1", quantity: 1 });
    expect((await call("/cart", { cookie: `${REFRESH_COOKIE}=r; ${GUEST_CART_COOKIE}=${guest}` })).status).toBe(401);
    expect((await call("/cart", { cookie: `${ACCESS_COOKIE}=expired-or-forged` })).status).toBe(401);
    expect(svc.getCart).not.toHaveBeenCalled();
  });

  it("checkout: signed in, Idempotency-Key required and valid; the user id comes from the token, never the body", async () => {
    const body = { addressId: "a1" };
    expect((await call("/checkout", { method: "POST", body, headers: { [IDEMPOTENCY_HEADER]: key } })).status).toBe(401);
    const cookie = await signedIn();
    expect((await call("/checkout", { method: "POST", body, cookie })).status).toBe(400);
    expect((await call("/checkout", { method: "POST", body, cookie, headers: { [IDEMPOTENCY_HEADER]: "short" } })).status).toBe(400);
    expect((await call("/checkout", { method: "POST", body: { addressId: "a1", address: {} }, cookie, headers: { [IDEMPOTENCY_HEADER]: key } })).status).toBe(400);
    expect(svc.checkout).not.toHaveBeenCalled();

    const res = await call("/checkout", { method: "POST", body: { ...body, userId: "someone-else" }, cookie, headers: { [IDEMPOTENCY_HEADER]: key } });
    expect(res.status).toBe(201);
    expect(svc.checkout).toHaveBeenCalledWith({ userId: "user-1", idempotencyKey: key, addressId: "a1", address: undefined });
    // The timeline is shown without staff ids.
    expect(((await res.json()) as typeof anOrder).history).toEqual([{ toStatus: "PENDING_PAYMENT", reason: "Order placed", at: anOrder.history[0].at }]);
  });

  it("my orders: the token's user only, paginated, not cached", async () => {
    const cookie = await signedIn("user-9");
    expect((await call("/me/orders")).status).toBe(401);
    const res = await call("/me/orders?page=2&pageSize=5", { cookie });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(svc.listOrders).toHaveBeenCalledWith({ userId: "user-9", page: 2, pageSize: 5 });
    expect(((await res.json()) as { items: { history: object[] }[] }).items[0].history[0]).not.toHaveProperty("actorId");
    await call("/me/orders/o1", { cookie });
    expect(svc.getOrder).toHaveBeenCalledWith({ id: "o1", userId: "user-9" });
    expect((await call("/me/orders?pageSize=500", { cookie })).status).toBe(400);
  });

  it("checkout is rate-limited per user (CHECKOUT_LIMIT, then 429); another user is not affected", async () => {
    const [a, b] = [await signedIn("user-rl-a"), await signedIn("user-rl-b")];
    const place = (cookie: string) => call("/checkout", { method: "POST", body: { addressId: "a1" }, cookie, headers: { [IDEMPOTENCY_HEADER]: key } });
    const codes = [];
    for (let i = 0; i <= CHECKOUT_LIMIT.limit; i++) codes.push((await place(a)).status);
    expect(codes).toEqual([...Array<number>(CHECKOUT_LIMIT.limit).fill(201), 429]);
    expect((await place(b)).status).toBe(201);
  });
});
