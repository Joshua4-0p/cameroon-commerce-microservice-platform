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
import { InjectThrottlerStorage, SkipThrottle, Throttle, ThrottlerException, ThrottlerGuard, type ThrottlerStorage } from "@nestjs/throttler";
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
import { ZodPipe } from "./zod.pipe";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Sign-in attempts per account (phone or email), whatever the IP: a guesser spread over many IPs gets 10 per 15 min. */
export const LOGIN_PER_IDENTIFIER = { limit: 10, ttl: 900_000 };

/**
 * Refresh is throttled per refresh token, not per IP: every signed-in tab refreshes every 15 minutes, and many customers
 * share one carrier-NAT address (a 429 here signs them out). The token is a 256-bit secret, so a guesser gains nothing.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- ThrottlerGetTrackerFunction takes Record<string, any>
export const refreshTracker = (req: Record<string, any>) => {
  const token = readCookie(req as HttpReq, REFRESH_COOKIE);
  return Promise.resolve(token ? `refresh:${sha256(token)}` : String(req.ip ?? "unknown"));
};

@Controller("auth")
@UseGuards(ThrottlerGuard) // per IP and per route, Redis-backed (see app.module)
export class AuthController implements OnModuleInit {
  private svc!: auth.AuthServiceClient;
  private orders!: order.OrderServiceClient;

  constructor(
    @Inject("auth") private readonly client: ClientGrpc,
    @Inject("order") private readonly orderClient: ClientGrpc,
    @InjectThrottlerStorage() private readonly limits: ThrottlerStorage,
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
    const { limit, ttl } = LOGIN_PER_IDENTIFIER;
    if ((await this.limits.increment(`login:${sha256(body.identifier)}`, ttl, limit, 0, "login-identifier")).isBlocked) throw new ThrottlerException();
    return this.setSession(req, res, await firstValueFrom(this.svc.login(body)));
  }

  @Public()
  @Post("refresh")
  @HttpCode(200)
  @Throttle({ default: { getTracker: refreshTracker } })
  async refresh(@Req() req: HttpReq, @Res({ passthrough: true }) res: HttpRes) {
    const refreshToken = readCookie(req, REFRESH_COOKIE);
    if (!refreshToken) throw new UnauthorizedException("Not signed in", "UNAUTHENTICATED");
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
