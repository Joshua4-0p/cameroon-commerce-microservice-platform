import { Body, Controller, Get, type INestApplication, Module, Post } from "@nestjs/common";
import { APP_GUARD, NestFactory } from "@nestjs/core";
import { ACCESS_COOKIE, CSRF_HEADER, phoneSchema, type Role, z } from "@repo/contracts";
import { SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AllowPendingPasswordChange, type AuthedUser, AuthGuard, CurrentUser, Public, Roles } from "./auth.guard";
import { ZodPipe } from "./zod.pipe";

const SECRET = "test-only-secret-at-least-32-characters-long";
process.env.JWT_ACCESS_SECRET = SECRET;

@Controller()
class TestController {
  @Public()
  @Get("open")
  open() {
    return { ok: true };
  }

  @Public()
  @Post("open")
  openPost(@Body(new ZodPipe(z.object({ phone: phoneSchema }))) body: { phone: string }) {
    return body;
  }

  @Get("me")
  me(@CurrentUser() user: AuthedUser) {
    return user;
  }

  /** Stand-in for the inventory APIs (Phase 4). */
  @Roles("ADMIN", "INVENTORY_MANAGER")
  @Post("inventory")
  inventory() {
    return { ok: true };
  }

  @AllowPendingPasswordChange()
  @Get("pending-ok")
  pendingOk() {
    return { ok: true };
  }
}

/** An admin controller whose author forgot @Roles(). */
@Controller("admin/forgotten")
class ForgottenAdminController {
  @Get()
  list() {
    return { ok: true };
  }
}

@Module({ controllers: [TestController, ForgottenAdminController], providers: [{ provide: APP_GUARD, useClass: AuthGuard }] })
class TestModule {}

const token = (role: Role, opts: { mcp?: boolean; exp?: string; secret?: string; sub?: string } = {}) =>
  new SignJWT({ role, ...(opts.mcp && { mcp: true }) })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(opts.sub ?? "user-1")
    .setIssuedAt()
    .setExpirationTime(opts.exp ?? "15m")
    .sign(new TextEncoder().encode(opts.secret ?? SECRET));

describe("AuthGuard", () => {
  let app: INestApplication;
  let base: string;
  const call = (path: string, init: { method?: string; jwt?: string; csrf?: boolean; body?: unknown } = {}) =>
    fetch(`${base}${path}`, {
      method: init.method ?? "GET",
      headers: {
        "content-type": "application/json",
        ...(init.jwt && { cookie: `other=1; ${ACCESS_COOKIE}=${init.jwt}` }),
        ...(init.csrf !== false && init.method && init.method !== "GET" && { [CSRF_HEADER]: "1" }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });

  beforeAll(async () => {
    app = await NestFactory.create(TestModule, { logger: false });
    await app.listen(0);
    base = await app.getUrl();
  });
  afterAll(() => app.close());

  describe("CSRF", () => {
    it("rejects a mutation without the CSRF header, even on public routes", async () => {
      const res = await call("/open", { method: "POST", csrf: false, body: { phone: "671234567" } });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: "CSRF_HEADER_MISSING" });
    });
    it("rejects an authenticated mutation without the header before checking roles", async () => {
      const res = await call("/inventory", { method: "POST", csrf: false, jwt: await token("ADMIN") });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: "CSRF_HEADER_MISSING" });
    });
    it("allows GET without the header and POST with it", async () => {
      expect((await call("/open")).status).toBe(200);
      const res = await call("/open", { method: "POST", body: { phone: "6 71 23 45 67" } });
      expect(res.status).toBe(201);
      expect(await res.json()).toEqual({ phone: "+237671234567" });
    });
  });

  it("validates bodies with the shared zod schema (400 + issues)", async () => {
    const res = await call("/open", { method: "POST", body: { phone: "12345" } });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "INVALID_ARGUMENT", issues: [{ path: ["phone"] }] });
  });

  describe("local JWT verification", () => {
    it("401 without a cookie", async () => {
      const res = await call("/me");
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ error: "UNAUTHENTICATED" });
    });
    it("401 for a wrong signature, an expired token or garbage", async () => {
      for (const jwt of [await token("ADMIN", { secret: "x".repeat(40) }), await token("ADMIN", { exp: "-1s" }), "not.a.jwt"])
        expect((await call("/me", { jwt })).status).toBe(401);
    });
    it("puts the verified user on the request", async () => {
      const res = await call("/me", { jwt: await token("CUSTOMER", { sub: "abc" }) });
      expect(await res.json()).toEqual({ id: "abc", role: "CUSTOMER" });
    });
  });

  describe("@Roles()", () => {
    it("a SUPPORT_AGENT gets 403 on an inventory-manager route", async () => {
      const res = await call("/inventory", { method: "POST", jwt: await token("SUPPORT_AGENT") });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: "PERMISSION_DENIED" });
      expect((await call("/inventory", { method: "POST", jwt: await token("CUSTOMER") })).status).toBe(403);
    });
    it("allowed roles pass", async () => {
      expect((await call("/inventory", { method: "POST", jwt: await token("INVENTORY_MANAGER") })).status).toBe(201);
      expect((await call("/inventory", { method: "POST", jwt: await token("ADMIN") })).status).toBe(201);
    });
    it("an /admin controller without @Roles() is denied to every role (default-deny)", async () => {
      for (const role of ["CUSTOMER", "ADMIN"] as const) expect((await call("/admin/forgotten", { jwt: await token(role) })).status).toBe(403);
    });
  });

  it("a pending password change blocks every route except those allowed", async () => {
    const jwt = await token("ADMIN", { mcp: true });
    const res = await call("/inventory", { method: "POST", jwt });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "PASSWORD_CHANGE_REQUIRED" });
    expect((await call("/pending-ok", { jwt })).status).toBe(200);
  });
});
