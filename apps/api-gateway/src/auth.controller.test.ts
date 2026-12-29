import { status } from "@grpc/grpc-js";
import type { ClientGrpc } from "@nestjs/microservices";
import { ACCESS_COOKIE, GUEST_CART_COOKIE, REFRESH_COOKIE } from "@repo/contracts";
import { of, throwError } from "rxjs";
import { describe, expect, it } from "vitest";
import { AuthController, LOGIN_PER_IDENTIFIER, refreshTracker } from "./auth.controller";

/** ThrottlerStorage in memory: hits per key, never expiring (enough within one test). */
const memoryLimits = () => {
  const hits = new Map<string, number>();
  return {
    increment: (key: string, _ttl: number, limit: number) => {
      const n = (hits.get(key) ?? 0) + 1;
      hits.set(key, n);
      return Promise.resolve({ totalHits: n, timeToExpire: 1, isBlocked: n > limit, timeToBlockExpire: 0 });
    },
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
  it("sign-in: LOGIN_PER_IDENTIFIER attempts per account, whatever the IP; another account is not affected", async () => {
    const ctl = new AuthController(
      { getService: () => ({ login: () => throwError(() => ({ code: status.UNAUTHENTICATED, details: "Wrong" })) }) } as unknown as ClientGrpc,
      { getService: () => ({}) } as unknown as ClientGrpc,
      memoryLimits(),
    );
    ctl.onModuleInit();
    const res = { cookie: () => {}, clearCookie: () => {} };
    const attempt = (identifier: string, ip: string) => ctl.login({ identifier, password: "x" }, { method: "POST", headers: {}, ip } as never, res);
    for (let i = 0; i < LOGIN_PER_IDENTIFIER.limit; i++) await expect(attempt("+237671234567", `10.0.0.${i}`)).rejects.toMatchObject({ code: status.UNAUTHENTICATED });
    await expect(attempt("+237671234567", "10.0.1.1")).rejects.toMatchObject({ status: 429 });
    await expect(attempt("+237699999999", "10.0.1.1")).rejects.toMatchObject({ code: status.UNAUTHENTICATED });
  });

  it("refresh is keyed by the refresh token (never the raw token), else the IP", async () => {
    const a = await refreshTracker({ method: "POST", headers: { cookie: `${REFRESH_COOKIE}=tokenA` }, ip: "1.2.3.4" });
    const b = await refreshTracker({ method: "POST", headers: { cookie: `${REFRESH_COOKIE}=tokenB` }, ip: "1.2.3.4" });
    expect(a).toMatch(/^refresh:[0-9a-f]{64}$/);
    expect(a).not.toBe(b);
    expect(a).not.toContain("tokenA");
    expect(await refreshTracker({ method: "POST", headers: {}, ip: "1.2.3.4" })).toBe("1.2.3.4");
  });
});
