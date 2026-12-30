import { status } from "@grpc/grpc-js";
import type { ClientGrpc } from "@nestjs/microservices";
import { ACCESS_COOKIE, GUEST_CART_COOKIE, REFRESH_COOKIE } from "@repo/contracts";
import { of, throwError } from "rxjs";
import { describe, expect, it } from "vitest";
import { loginSchema } from "@repo/contracts";
import { ACCOUNT_FAILURES, accountDelayMs, AuthController, LOGIN_FAILURES, REFRESH_PER_IP, REFRESH_PER_TOKEN } from "./auth.controller";

/** CounterStorage in memory: hits per key, never expiring (enough within one test). */
const memoryLimits = () => {
  const hits = new Map<string, number>();
  return {
    increment: (key: string, _ttl: number, limit: number) => {
      const n = (hits.get(key) ?? 0) + 1;
      hits.set(key, n);
      return Promise.resolve({ totalHits: n, timeToExpire: 1, isBlocked: n > limit, timeToBlockExpire: 0 });
    },
    decrement: (key: string) => Promise.resolve(void hits.set(key, (hits.get(key) ?? 1) - 1)),
    reset: (key: string) => Promise.resolve(void hits.delete(key)),
  } as never;
};

const failingWith = (code: status) => {
  const svc = { refresh: () => throwError(() => ({ code, details: "x" })), logout: () => throwError(() => ({ code, details: "x" })) };
  const ctl = new AuthController({ getService: () => svc } as unknown as ClientGrpc, { getService: () => ({}) } as unknown as ClientGrpc, memoryLimits());
  ctl.onModuleInit();
  const cleared: string[] = [];
  const res = { cookie: () => {}, clearCookie: (name: string) => void cleared.push(name) };
  const req = { method: "POST", headers: { cookie: `${REFRESH_COOKIE}=abc` } };
  return { ctl, req, res, cleared };
};

describe("AuthController session cookies", () => {
  it("refresh clears cookies when the token is rejected, keeps them when auth-service is down", async () => {
    for (const code of [status.UNAUTHENTICATED, status.PERMISSION_DENIED]) {
      const { ctl, req, res, cleared } = failingWith(code);
      await expect(ctl.refresh(req, res)).rejects.toMatchObject({ code });
      expect(cleared).toHaveLength(2);
    }
    const { ctl, req, res, cleared } = failingWith(status.UNAVAILABLE);
    await expect(ctl.refresh(req, res)).rejects.toMatchObject({ code: status.UNAVAILABLE });
    expect(cleared).toHaveLength(0);
  });

  it("logout clears cookies even if auth-service is unreachable", async () => {
    const { ctl, req, res, cleared } = failingWith(status.UNAVAILABLE);
    await expect(ctl.logout(req, res)).rejects.toBeTruthy();
    expect(cleared).toHaveLength(2);
  });
});

describe("AuthController: the guest cart joins the user's cart on sign-in", () => {
  const tokens = { accessToken: "a", refreshToken: "r", accessMaxAge: 900, refreshMaxAge: 86_400, user: { id: "u1" } };
  const guest = "g".repeat(43);
  const login = { identifier: "+237671234567", password: "secret123" };
  const setup = (merge: () => unknown) => {
    const merges: unknown[] = [];
    const orders = {
      mergeGuestCart: (r: unknown) => {
        merges.push(r);
        return merge();
      },
    };
    const ctl = new AuthController({ getService: () => ({ login: () => of(tokens) }) } as unknown as ClientGrpc, { getService: () => orders } as unknown as ClientGrpc, memoryLimits());
    ctl.onModuleInit();
    const set: string[] = [];
    const cleared: string[] = [];
    const res = { cookie: (n: string) => void set.push(n), clearCookie: (n: string) => void cleared.push(n) };
    const req = (cookie: string) => ({ method: "POST", headers: { cookie } });
    return { ctl, merges, set, cleared, res, req };
  };

  it("merges into the token user's cart and clears the guest cookie", async () => {
    const { ctl, merges, set, cleared, res, req } = setup(() => of({ items: [] }));
    expect(await ctl.login(login as never, req(`${GUEST_CART_COOKIE}=${guest}`), res)).toEqual({ user: { id: "u1" } });
    expect(merges).toEqual([{ userId: "u1", guestToken: guest }]);
    expect(set).toEqual([ACCESS_COOKIE, REFRESH_COOKIE]);
    expect(cleared).toEqual([GUEST_CART_COOKIE]);
  });

  it("a forged guest cookie is ignored; a failed merge never fails the sign-in and keeps the cookie", async () => {
    const forged = setup(() => of({}));
    await forged.ctl.login(login as never, forged.req(`${GUEST_CART_COOKIE}=forged`), forged.res);
    expect(forged.merges).toEqual([]);
    const down = setup(() => throwError(() => ({ code: status.UNAVAILABLE, details: "down" })));
    expect(await down.ctl.login(login as never, down.req(`${GUEST_CART_COOKIE}=${guest}`), down.res)).toEqual({ user: { id: "u1" } });
    expect(down.cleared).toEqual([]);
  });
});

describe("AuthController rate limits (A-M3)", () => {
  const ctlWith = (svc: object) => {
    const ctl = new AuthController({ getService: () => svc } as unknown as ClientGrpc, { getService: () => ({ mergeGuestCart: () => of({}) }) } as unknown as ClientGrpc, memoryLimits());
    ctl.onModuleInit();
    return ctl;
  };
  const res = { cookie: () => {}, clearCookie: () => {} };
  const tokens = { accessToken: "a", refreshToken: "r", accessMaxAge: 900, refreshMaxAge: 86_400, user: { id: "u1" } };
  const victim = "+237671234567";

  it("sign-in: LOGIN_FAILURES failed attempts per account and IP; the owner from another IP still gets in; a success clears the count", async () => {
    let password = "";
    const ctl = ctlWith({ login: (b: { password: string }) => (b.password === password ? of(tokens) : throwError(() => ({ code: status.UNAUTHENTICATED, details: "Wrong" }))) });
    const attempt = (pw: string, ip: string) => ctl.login({ identifier: victim, password: pw }, { method: "POST", headers: {}, ip }, res);
    password = "right";
    for (let i = 0; i < LOGIN_FAILURES.limit; i++) await expect(attempt("guess", "6.6.6.6")).rejects.toMatchObject({ code: status.UNAUTHENTICATED });
    await expect(attempt("right", "6.6.6.6")).rejects.toMatchObject({ status: 429 }); // blocked before the password is checked
    expect(await attempt("right", "1.2.3.4")).toEqual({ user: { id: "u1" } }); // the owner, elsewhere
    // Successes never count, and a success forgets the failures before it.
    for (let i = 0; i < LOGIN_FAILURES.limit - 1; i++) await expect(attempt("typo", "1.2.3.4")).rejects.toBeTruthy();
    await attempt("right", "1.2.3.4");
    for (let i = 0; i < LOGIN_FAILURES.limit - 1; i++) await expect(attempt("typo", "1.2.3.4")).rejects.toMatchObject({ code: status.UNAUTHENTICATED });
    expect(await attempt("right", "1.2.3.4")).toEqual({ user: { id: "u1" } });
  });

  it("parallel wrong passwords: no more than LOGIN_FAILURES reach auth-service; an outage is not counted", async () => {
    let checked = 0;
    let down = false;
    const ctl = ctlWith({
      login: () => (checked++, throwError(() => (down ? { code: status.UNAVAILABLE, details: "down" } : { code: status.UNAUTHENTICATED, details: "Wrong" }))),
    });
    const attempt = () => ctl.login({ identifier: victim, password: "guess" }, { method: "POST", headers: {}, ip: "6.6.6.6" }, res).catch((e: unknown) => e);
    down = true;
    await Promise.all(Array.from({ length: 5 }, attempt)); // 5 answered UNAVAILABLE: given back
    down = false;
    checked = 0;
    const out = await Promise.all(Array.from({ length: 3 * LOGIN_FAILURES.limit }, attempt));
    expect(checked).toBe(LOGIN_FAILURES.limit);
    expect(out.filter((e) => (e as { status?: number }).status === 429)).toHaveLength(2 * LOGIN_FAILURES.limit);
  });

  it("the counters use the normalised identifier: +237 6.., 6.. and 2376.. are one account", async () => {
    const ctl = ctlWith({ login: () => throwError(() => ({ code: status.UNAUTHENTICATED, details: "Wrong" })) });
    const forms = ["+237 671 23 45 67", "671234567", "237671234567"];
    for (let i = 0; i < LOGIN_FAILURES.limit; i++) {
      const body = loginSchema.parse({ identifier: forms[i % 3], password: "guess" });
      await expect(ctl.login(body, { method: "POST", headers: {}, ip: "6.6.6.6" }, res)).rejects.toMatchObject({ code: status.UNAUTHENTICATED });
    }
    const last = loginSchema.parse({ identifier: "6 71-23-45-67", password: "guess" });
    expect(last.identifier).toBe("+237671234567");
    await expect(ctl.login(last, { method: "POST", headers: {}, ip: "6.6.6.6" }, res)).rejects.toMatchObject({ status: 429 });
  });

  it("an IPv6 client is one client per /64: rotating addresses inside it shares the failure count", async () => {
    const ctl = ctlWith({ login: () => throwError(() => ({ code: status.UNAUTHENTICATED, details: "Wrong" })) });
    const attempt = (ip: string) => ctl.login({ identifier: victim, password: "guess" }, { method: "POST", headers: {}, ip }, res);
    for (let i = 0; i < LOGIN_FAILURES.limit; i++) await expect(attempt(`2001:db8:1:2::${(i + 1).toString(16)}`)).rejects.toMatchObject({ code: status.UNAUTHENTICATED });
    await expect(attempt("2001:db8:1:2:ffff::9")).rejects.toMatchObject({ status: 429 });
    await expect(attempt("2001:db8:1:3::1")).rejects.toMatchObject({ code: status.UNAUTHENTICATED }); // another /64
  });

  it("failures across many IPs slow every sign-in of the account (1 s more each, up to 5 s), never refuse it; a success resets", async () => {
    expect([19, 20, 21, 24, 25, 100].map(accountDelayMs)).toEqual([0, 1000, 2000, 5000, 5000, 5000]);
    let password = "";
    const ctl = ctlWith({ login: (b: { password: string }) => (b.password === password ? of(tokens) : throwError(() => ({ code: status.UNAUTHENTICATED, details: "Wrong" }))) });
    const waits: number[] = [];
    ctl.wait = (ms) => (waits.push(ms), Promise.resolve());
    password = "right";
    const attempt = (pw: string, i: number) => ctl.login({ identifier: victim, password: pw }, { method: "POST", headers: {}, ip: `10.0.${i}.1` }, res);
    for (let i = 0; i < ACCOUNT_FAILURES.slowAfter; i++) await expect(attempt("guess", i)).rejects.toMatchObject({ code: status.UNAUTHENTICATED });
    expect(waits).toEqual([]);
    await expect(attempt("guess", 100)).rejects.toMatchObject({ code: status.UNAUTHENTICATED }); // slowed, not refused
    expect(await attempt("right", 101)).toEqual({ user: { id: "u1" } }); // the owner gets in after the wait
    expect(waits).toEqual([1000, 2000]);
    await expect(attempt("guess", 102)).rejects.toBeTruthy();
    expect(waits).toHaveLength(2); // the success reset the account count
  });

  it("refresh: counted per well-formed token (REFRESH_PER_TOKEN); a made-up cookie value is never a key of its own", async () => {
    const calls: string[] = [];
    const ctl = ctlWith({ refresh: ({ refreshToken }: { refreshToken: string }) => (calls.push(refreshToken), of(tokens)) });
    const refresh = (token: string) => ctl.refresh({ method: "POST", headers: { cookie: `${REFRESH_COOKIE}=${token}` }, ip: "1.2.3.4" }, res);
    const t1 = "a".repeat(43);
    for (let i = 0; i < REFRESH_PER_TOKEN.limit; i++) await refresh(t1);
    await expect(refresh(t1)).rejects.toMatchObject({ status: 429 });
    await refresh("b".repeat(43)); // another tab's token
    // Rotating junk values: no per-token counter (the route's per-IP ceiling, REFRESH_PER_IP, covers them).
    for (let i = 0; i < REFRESH_PER_TOKEN.limit + 5; i++) await refresh(`junk-${i}`);
    expect(calls).toHaveLength(REFRESH_PER_TOKEN.limit + 1 + REFRESH_PER_TOKEN.limit + 5);
    // The route guard's (per IP) limit on /auth/refresh is the generous NAT ceiling, not the default 20/min.
    expect(Reflect.getMetadata("THROTTLER:LIMITdefault", AuthController.prototype.refresh)).toBe(REFRESH_PER_IP.limit);
  });
});
