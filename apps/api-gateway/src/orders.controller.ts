import { randomBytes } from "node:crypto";
import { Body, Controller, Delete, type ExecutionContext, Get, Header, Headers, HttpCode, Inject, Logger, Param, Post, Put, Query, Req, Res, UseGuards } from "@nestjs/common";
import type { ClientGrpc } from "@nestjs/microservices";
import { SkipThrottle, Throttle } from "@nestjs/throttler";
import {
  addCartItemSchema,
  checkoutSchema,
  GUEST_CART_COOKIE,
  GUEST_CART_DAYS,
  IDEMPOTENCY_HEADER,
  idempotencyKeySchema,
  listOrdersQuerySchema,
  setCartItemSchema,
  type CartView,
  type OrderView,
  type z,
} from "@repo/contracts";
import type { order } from "@repo/proto";
import { firstValueFrom } from "rxjs";
import { type AuthedUser, cookieOpts, CurrentUser, type HttpReq, type HttpRes, OptionalAuth, readCookie } from "./auth.guard";
import { OrderClient } from "./shipping.controller";
import { UserThrottlerGuard } from "./throttler-redis.storage";
import { ZodPipe } from "./zod.pipe";

type CartReq = HttpReq & { user?: AuthedUser };

/** 32 random bytes, base64url: what the gateway issues. Anything else in the cookie is ignored. */
const GUEST_TOKEN = /^[A-Za-z0-9_-]{43}$/;
const guestTokenOf = (req: HttpReq) => {
  const t = readCookie(req, GUEST_CART_COOKIE);
  return t && GUEST_TOKEN.test(t) ? t : undefined;
};
const EMPTY_CART: CartView = { items: [], subtotalXaf: 0, itemCount: 0 };

const log = new Logger("GuestCart");

/** Each checkout reserves copies for the payment window (A-I1): 10 per user per 10 minutes, beside order-service's cap. */
export const CHECKOUT_LIMIT = { limit: 10, ttl: 600_000 };
/**
 * Cart writes (they reserve nothing): plenty for + / - clicks, not for a script. Guests are counted per IP, and many
 * customers share one carrier-NAT address, hence the higher guest figure.
 */
export const CART_WRITE_LIMIT = { limit: (ctx: ExecutionContext) => (ctx.switchToHttp().getRequest<CartReq>().user ? 120 : 600), ttl: 60_000 };

/** After sign-in/registration/refresh: the browser's guest cart joins the user's, then the cookie goes. Never fails the sign-in. */
export async function mergeGuestCart(orders: order.OrderServiceClient, req: HttpReq, res: HttpRes, userId: string) {
  const guestToken = guestTokenOf(req);
  if (!guestToken) return;
  try {
    await firstValueFrom(orders.mergeGuestCart({ userId, guestToken }));
    res.clearCookie(GUEST_CART_COOKIE, cookieOpts(req));
  } catch (e) {
    log.warn(`guest cart not merged (kept for the next sign-in): ${String((e as { details?: unknown }).details ?? e)}`);
  }
}

/**
 * The cart (F03): the signed-in user's, else the guest's (httpOnly guest_token cookie, issued on the first write).
 * Every response is priced by the catalogue now; the client only ever sends edition ids and quantities.
 */
@OptionalAuth()
@Controller("cart")
@UseGuards(UserThrottlerGuard)
@Throttle({ default: CART_WRITE_LIMIT })
export class CartController extends OrderClient {
  constructor(@Inject("order") client: ClientGrpc) {
    super(client);
  }

  /** A write's cart: the user's, or the guest's (a new token when there is none; the cookie is renewed for GUEST_CART_DAYS). */
  private writeRef(req: CartReq, res: HttpRes): order.CartRef {
    if (req.user) return { userId: req.user.id };
    const guestToken = guestTokenOf(req) ?? randomBytes(32).toString("base64url");
    res.cookie(GUEST_CART_COOKIE, guestToken, { ...cookieOpts(req), maxAge: GUEST_CART_DAYS * 86_400_000 });
    return { guestToken };
  }

  @Get()
  @SkipThrottle()
  @Header("Cache-Control", "no-store")
  async get(@Req() req: CartReq): Promise<CartView> {
    const guestToken = guestTokenOf(req);
    if (req.user) return firstValueFrom(this.orders.getCart({ userId: req.user.id })) as Promise<CartView>;
    return guestToken ? (firstValueFrom(this.orders.getCart({ guestToken })) as Promise<CartView>) : EMPTY_CART;
  }

  /** Adds copies to the edition's line (capped at CART_MAX_QUANTITY). */
  @Post("items")
  @HttpCode(200)
  add(@Req() req: CartReq, @Res({ passthrough: true }) res: HttpRes, @Body(new ZodPipe(addCartItemSchema)) b: z.output<typeof addCartItemSchema>) {
    return firstValueFrom(this.orders.addCartItem({ cart: this.writeRef(req, res), ...b })) as Promise<CartView>;
  }

  /** Sets the line's quantity; 0 removes it. */
  @Put("items/:variantId")
  set(
    @Req() req: CartReq,
    @Res({ passthrough: true }) res: HttpRes,
    @Param("variantId") variantId: string,
    @Body(new ZodPipe(setCartItemSchema)) b: z.output<typeof setCartItemSchema>,
  ) {
    return firstValueFrom(this.orders.setCartItem({ cart: this.writeRef(req, res), variantId, quantity: b.quantity })) as Promise<CartView>;
  }

  @Delete("items/:variantId")
  remove(@Req() req: CartReq, @Res({ passthrough: true }) res: HttpRes, @Param("variantId") variantId: string) {
    return firstValueFrom(this.orders.setCartItem({ cart: this.writeRef(req, res), variantId, quantity: 0 })) as Promise<CartView>;
  }
}

/** What a customer sees of an order: the timeline without staff ids. */
const forCustomer = (o: order.Order): OrderView =>
  ({ ...o, history: o.history.map((h) => ({ fromStatus: h.fromStatus, toStatus: h.toStatus, reason: h.reason, at: h.at })) }) as OrderView;

/** Checkout and the customer's orders (F04, G1-G3). The user id is always the token subject. */
@Controller()
export class OrdersController extends OrderClient {
  constructor(@Inject("order") client: ClientGrpc) {
    super(client);
  }

  /**
   * 201 + the order (PENDING_PAYMENT, copies reserved until expiresAt). Idempotency-Key header required: retrying with
   * the same key returns the same order. 409 INSUFFICIENT_STOCK with `lines` when copies ran out; 409 when the cart is empty;
   * 409 TOO_MANY_PENDING_ORDERS while the user holds MAX_OPEN_ORDERS unpaid ones; 429 after CHECKOUT_LIMIT attempts.
   */
  @Post("checkout")
  @UseGuards(UserThrottlerGuard)
  @Throttle({ default: CHECKOUT_LIMIT })
  async checkout(
    @CurrentUser() user: AuthedUser,
    @Headers(IDEMPOTENCY_HEADER) key: string | undefined,
    @Body(new ZodPipe(checkoutSchema)) b: z.output<typeof checkoutSchema>,
  ): Promise<OrderView> {
    const idempotencyKey = new ZodPipe(idempotencyKeySchema).transform(key);
    const o = await firstValueFrom(
      this.orders.checkout({ userId: user.id, idempotencyKey, addressId: b.addressId, address: b.address && { ...b.address, userId: user.id } }),
    );
    return forCustomer(o);
  }

  /** Newest first. */
  @Get("me/orders")
  @Header("Cache-Control", "no-store")
  async list(@CurrentUser() user: AuthedUser, @Query(new ZodPipe(listOrdersQuerySchema)) q: z.output<typeof listOrdersQuerySchema>) {
    const page = await firstValueFrom(this.orders.listOrders({ userId: user.id, page: q.page, pageSize: q.pageSize }));
    return { ...page, items: page.items.map(forCustomer) };
  }

  /** Another customer's order is a 404. */
  @Get("me/orders/:id")
  @Header("Cache-Control", "no-store")
  async get(@CurrentUser() user: AuthedUser, @Param("id") id: string): Promise<OrderView> {
    return forCustomer(await firstValueFrom(this.orders.getOrder({ id, userId: user.id })));
  }
}
