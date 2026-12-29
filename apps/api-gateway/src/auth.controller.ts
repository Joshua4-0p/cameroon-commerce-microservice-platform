import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  type OnModuleInit,
  Param,
  Patch,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";
import type { ClientGrpc } from "@nestjs/microservices";
import { status } from "@grpc/grpc-js";
import { createHash } from "node:crypto";
import { InjectThrottlerStorage, normalizeIp, SkipThrottle, Throttle, ThrottlerException, ThrottlerGuard } from "@nestjs/throttler";
import {
  ACCESS_COOKIE,
  changePasswordSchema,
  inviteStaffSchema,
  loginSchema,
  REFRESH_COOKIE,
  registerSchema,
  STAFF_ROLES,
  updateMeSchema,
  updateProfileSchema,
  updateStaffSchema,
  type z,
} from "@repo/contracts";
import { auth, order } from "@repo/proto";
import { firstValueFrom } from "rxjs";
import { AllowPendingPasswordChange, type AuthedUser, cookieOpts, CurrentUser, type HttpReq, type HttpRes, Public, readCookie, Roles } from "./auth.guard";
import { mergeGuestCart } from "./orders.controller";
import type { CounterStorage } from "./throttler-redis.storage";
import { ZodPipe } from "./zod.pipe";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/**
 * Failed sign-ins per account AND IP (IPv6: per /64): 10 per 15 min, then 429; a successful sign-in clears them. Keyed on
 * both, so wrong passwords sent for someone's phone from elsewhere never lock its owner out (the route's 20/min per IP
 * also applies).
 */
export const LOGIN_FAILURES = { limit: 10, ttl: 900_000 };
/**
 * Failed sign-ins per account from anywhere: past 20 in 15 min every attempt waits 1 s more, up to 5 s, before the
 * password is checked (never refused: refusing would let anyone lock any account out). Slows a guesser spread over many
 * IPs; the wait is a timer before the gRPC call (no pg or gRPC resource held), and the per-IP route limit bounds how many
 * waits one client can start. CAPTCHA / staff MFA: owner decision (Release 2).
 */
export const ACCOUNT_FAILURES = { slowAfter: 20, ttl: 900_000, stepMs: 1_000, maxMs: 5_000 };
export const accountDelayMs = (failures: number) =>
  failures < ACCOUNT_FAILURES.slowAfter ? 0 : Math.min((failures - ACCOUNT_FAILURES.slowAfter + 1) * ACCOUNT_FAILURES.stepMs, ACCOUNT_FAILURES.maxMs);
/** Refresh: a generous ceiling per IP (carrier NAT: many customers, one address), checked first by the route's guard. */
export const REFRESH_PER_IP = { limit: 300, ttl: 60_000 };
/** ...then per refresh token (a 256-bit secret, so per-token counting gives a guesser nothing). */
export const REFRESH_PER_TOKEN = { limit: 20, ttl: 60_000 };
/** What auth-service issues: 32 random bytes, base64url. Any other cookie value is never a counter key. */
const REFRESH_TOKEN = /^[A-Za-z0-9_-]{43}$/;

@Controller("auth")
@UseGuards(ThrottlerGuard) // per IP and per route, Redis-backed (see app.module)
export class AuthController implements OnModuleInit {
  private svc!: auth.AuthServiceClient;
  private orders!: order.OrderServiceClient;
  /** The slow-down timer (tests replace it). */
  wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  constructor(
    @Inject("auth") private readonly client: ClientGrpc,
    @Inject("order") private readonly orderClient: ClientGrpc,
    @InjectThrottlerStorage() private readonly limits: CounterStorage,
  ) {}

  onModuleInit() {
    this.svc = this.client.getService<auth.AuthServiceClient>(auth.AUTH_SERVICE_NAME);
    this.orders = this.orderClient.getService<order.OrderServiceClient>(order.ORDER_SERVICE_NAME);
  }

  /** Session cookies; a guest cart in this browser moves into the user's cart (F03). */
  private async setSession(req: HttpReq, res: HttpRes, t: auth.AuthTokens) {
    const opts = cookieOpts(req);
    res.cookie(ACCESS_COOKIE, t.accessToken, { ...opts, maxAge: t.accessMaxAge * 1000 });
    res.cookie(REFRESH_COOKIE, t.refreshToken, { ...opts, maxAge: t.refreshMaxAge * 1000 });
    if (t.user) await mergeGuestCart(this.orders, req, res, t.user.id);
    return { user: t.user };
  }

  @Public()
  @Post("register")
  async register(@Body(new ZodPipe(registerSchema)) body: z.output<typeof registerSchema>, @Req() req: HttpReq, @Res({ passthrough: true }) res: HttpRes) {
    return this.setSession(req, res, await firstValueFrom(this.svc.register(body)));
  }

  @Public()
  @Post("login")
  @HttpCode(200)
  async login(@Body(new ZodPipe(loginSchema)) body: z.output<typeof loginSchema>, @Req() req: HttpReq, @Res({ passthrough: true }) res: HttpRes) {
    // body.identifier is the login schema's output, the value auth-service looks up: phone as +237XXXXXXXXX, email
    // lowercased. (A user's phone and email are two keys; no user lookup here, so nothing tells whether one exists.)
    const account = sha256(body.identifier);
    const key = `${account}:${normalizeIp(req.ip ?? "unknown")}`;
    // Reserved before the password check (atomic increments), so parallel guesses each see their own count.
    const [mine, all] = await Promise.all([
      this.limits.increment(key, LOGIN_FAILURES.ttl, LOGIN_FAILURES.limit, 0, "login-failures"),
      this.limits.increment(account, ACCOUNT_FAILURES.ttl, Number.MAX_SAFE_INTEGER, 0, "account-failures"),
    ]);
    const undo = () => Promise.all([this.limits.decrement(key, "login-failures"), this.limits.decrement(account, "account-failures")]);
    if (mine.isBlocked) {
      await this.limits.decrement(account, "account-failures"); // refused unchecked: not a failure of the account
      throw new ThrottlerException();
    }
    const delay = accountDelayMs(all.totalHits - 1); // failures before this attempt
    if (delay) await this.wait(delay);
    let tokens: auth.AuthTokens;
    try {
      tokens = await firstValueFrom(this.svc.login(body));
    } catch (e) {
      if ((e as { code?: unknown }).code !== status.UNAUTHENTICATED) await undo(); // an outage (or a deactivated account) is no failed guess
      throw e;
    }
    await Promise.all([this.limits.reset(key, "login-failures"), this.limits.reset(account, "account-failures")]);
    return this.setSession(req, res, tokens);
  }

  @Public()
  @Post("refresh")
  @HttpCode(200)
  @Throttle({ default: REFRESH_PER_IP })
  async refresh(@Req() req: HttpReq, @Res({ passthrough: true }) res: HttpRes) {
    const refreshToken = readCookie(req, REFRESH_COOKIE);
    if (!refreshToken) throw new UnauthorizedException("Not signed in", "UNAUTHENTICATED");
    const { limit, ttl } = REFRESH_PER_TOKEN;
    if (REFRESH_TOKEN.test(refreshToken) && (await this.limits.increment(`refresh:${sha256(refreshToken)}`, ttl, limit, 0, "refresh-token")).isBlocked)
      throw new ThrottlerException();
    try {
      return this.setSession(req, res, await firstValueFrom(this.svc.refresh({ refreshToken })));
    } catch (e) {
      // A dead refresh token must not stay in the browser; an auth-service outage must not sign everyone out.
      const code = (e as { code?: unknown }).code;
      if (code === status.UNAUTHENTICATED || code === status.PERMISSION_DENIED) this.clearSession(req, res);
      throw e;
    }
  }

  private clearSession(req: HttpReq, res: HttpRes) {
    res.clearCookie(ACCESS_COOKIE, cookieOpts(req));
    res.clearCookie(REFRESH_COOKIE, cookieOpts(req));
  }

  @Public()
  @Post("logout")
  @HttpCode(204)
  async logout(@Req() req: HttpReq, @Res({ passthrough: true }) res: HttpRes) {
    const refreshToken = readCookie(req, REFRESH_COOKIE);
    try {
      if (refreshToken) await firstValueFrom(this.svc.logout({ refreshToken }));
    } finally {
      this.clearSession(req, res); // signed out in this browser even if auth-service is unreachable
    }
  }

  @SkipThrottle()
  @AllowPendingPasswordChange()
  @Get("me")
  async me(@CurrentUser() user: AuthedUser) {
    return { user: await firstValueFrom(this.svc.getUser({ id: user.id })) };
  }

  @SkipThrottle()
  @AllowPendingPasswordChange()
  @Patch("me")
  async updateMe(@CurrentUser() user: AuthedUser, @Body(new ZodPipe(updateMeSchema)) body: z.output<typeof updateMeSchema>) {
    return { user: await firstValueFrom(this.svc.updateMe({ userId: user.id, locale: body.locale })) };
  }

  /** Signs out every other session and returns fresh cookies (clears the temporary-password flag). */
  @AllowPendingPasswordChange()
  @Post("change-password")
  @HttpCode(200)
  async changePassword(
    @CurrentUser() user: AuthedUser,
    @Body(new ZodPipe(changePasswordSchema)) body: z.output<typeof changePasswordSchema>,
    @Req() req: HttpReq,
    @Res({ passthrough: true }) res: HttpRes,
  ) {
    return this.setSession(req, res, await firstValueFrom(this.svc.changePassword({ userId: user.id, ...body })));
  }
}

/** Staff management (G6), ADMIN only. Every mutation is audited by auth-service in the same transaction. */
@Controller("admin/staff")
@Roles("ADMIN")
export class StaffController implements OnModuleInit {
  private svc!: auth.AuthServiceClient;

  constructor(@Inject("auth") private readonly client: ClientGrpc) {}

  onModuleInit() {
    this.svc = this.client.getService<auth.AuthServiceClient>(auth.AUTH_SERVICE_NAME);
  }

  @Get()
  async list() {
    return firstValueFrom(this.svc.listStaff({}));
  }

  /** Returns the one-time temporary password; it is not retrievable later. */
  @Post()
  async invite(@CurrentUser() actor: AuthedUser, @Body(new ZodPipe(inviteStaffSchema)) body: z.output<typeof inviteStaffSchema>) {
    return firstValueFrom(this.svc.inviteStaff({ actorId: actor.id, ...body }));
  }

  @Patch(":id")
  async update(
    @CurrentUser() actor: AuthedUser,
    @Param("id") userId: string,
    @Body(new ZodPipe(updateStaffSchema)) body: z.output<typeof updateStaffSchema>,
  ) {
    let user: auth.User | undefined;
    if (body.email !== undefined) user = await firstValueFrom(this.svc.setEmail({ actorId: actor.id, userId, email: body.email }));
    if (body.role !== undefined) user = await firstValueFrom(this.svc.setRole({ actorId: actor.id, userId, role: body.role }));
    if (body.isActive !== undefined) user = await firstValueFrom(this.svc.setActive({ actorId: actor.id, userId, active: body.isActive }));
    return { user };
  }
}

/** A staff member's own settings (Phase 9): the email their admin emails go to. Audited by auth-service. */
@Controller("admin/profile")
@Roles(...STAFF_ROLES)
export class ProfileController implements OnModuleInit {
  private svc!: auth.AuthServiceClient;

  constructor(@Inject("auth") private readonly client: ClientGrpc) {}

  onModuleInit() {
    this.svc = this.client.getService<auth.AuthServiceClient>(auth.AUTH_SERVICE_NAME);
  }

  /** `{email}`: "" or null removes it. 409 when another account uses it. */
  @Patch()
  async update(@CurrentUser() user: AuthedUser, @Body(new ZodPipe(updateProfileSchema)) body: z.output<typeof updateProfileSchema>) {
    return { user: await firstValueFrom(this.svc.setEmail({ actorId: user.id, userId: user.id, email: body.email })) };
  }
}
