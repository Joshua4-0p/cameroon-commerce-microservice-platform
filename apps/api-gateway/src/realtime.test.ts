import { type INestApplication, Module } from "@nestjs/common";
import { APP_FILTER, APP_GUARD, NestFactory } from "@nestjs/core";
import { ACCESS_COOKIE, CSRF_HEADER } from "@repo/contracts";
import type { notification } from "@repo/proto";
import { SignJWT } from "jose";
import { of, Subject } from "rxjs";
import { io, type Socket } from "socket.io-client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AuthGuard } from "./auth.guard";
import { GrpcExceptionFilter } from "./grpc-exception.filter";
import { NotificationsController } from "./notifications.controller";
import { AdminSockets, clientIp, handshakeLimiter, MeSockets, PushRelay } from "./realtime";

const SECRET = "test-only-secret-at-least-32-characters-long";
process.env.JWT_ACCESS_SECRET = SECRET;
process.env.CORS_ORIGIN = "http://shop.test";

let stream = new Subject<notification.Push>();
const svc = {
  subscribe: vi.fn(() => (stream = new Subject<notification.Push>())),
  listNotifications: vi.fn((_r: notification.ListNotificationsRequest) =>
    of({ items: [{ id: "n1", type: "LOW_STOCK", title: "t", body: "b", dataJson: '{"link":"/admin/inventory?q=1"}', createdAt: "2026-12-16T10:00:00.000Z" }], nextCursor: "n1", unread: 3 }),
  ),
  countUnread: vi.fn(() => of({ unread: 3 })),
  markRead: vi.fn((_r: notification.MarkReadRequest) => of({ unread: 0 })),
  getPreferences: vi.fn((r: notification.Recipient) => of({ ...r, emailOrders: false, emailPayments: true, emailStock: true })),
  setPreferences: vi.fn((r: notification.Preferences) => of(r)),
};

@Module({
  controllers: [NotificationsController],
  providers: [
    { provide: "notification", useValue: { getService: () => svc } },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_FILTER, useClass: GrpcExceptionFilter },
    AdminSockets,
    MeSockets,
    PushRelay,
  ],
})
class TestModule {}

const token = (sub: string, role: string, opts: { mcp?: boolean; exp?: string } = {}) =>
  new SignJWT({ role, ...(opts.mcp && { mcp: true }) })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(sub)
    .setExpirationTime(opts.exp ?? "15m")
    .sign(new TextEncoder().encode(SECRET));

let app: INestApplication;
let base = "";
const sockets: Socket[] = [];
const connect = async (nsp: string, jwt?: string, origin = "http://shop.test") => {
  const s = io(`${base}${nsp}`, {
    transports: ["websocket"],
    reconnection: false,
    forceNew: true, // one connection per socket: each carries its own headers
    extraHeaders: { origin, ...(jwt && { cookie: `${ACCESS_COOKIE}=${jwt}` }) },
  });
  sockets.push(s);
  return new Promise<{ s: Socket; error?: string }>((resolve) => {
    s.on("connect", () => resolve({ s }));
    s.on("connect_error", (e) => resolve({ s, error: e.message }));
  });
};
const next = (s: Socket, event: string) => new Promise<unknown>((r) => s.once(event, r));
const nothing = (s: Socket, event: string) =>
  new Promise<boolean>((r) => {
    const t = setTimeout(() => r(true), 300);
    s.once(event, () => (clearTimeout(t), r(false)));
  });

beforeAll(async () => {
  app = await NestFactory.create(TestModule, { logger: false });
  app.setGlobalPrefix("api");
  await app.listen(0, "127.0.0.1");
  base = (await app.getUrl()).replace("[::1]", "127.0.0.1");
});

afterAll(async () => {
  for (const s of sockets) s.close();
  await app.close();
});

describe("Socket.IO /admin and /me", () => {
  it("handshake: our origin, a valid access cookie, no pending password change, and staff for /admin", async () => {
    const staff = await token("admin-1", "ADMIN");
    expect((await connect("/admin", staff, "http://evil.test")).error).toBe("FORBIDDEN_ORIGIN");
    expect((await connect("/admin")).error).toBe("UNAUTHENTICATED");
    expect((await connect("/admin", "not-a-jwt")).error).toBe("UNAUTHENTICATED");
    expect((await connect("/admin", await token("c", "CUSTOMER"))).error).toBe("PERMISSION_DENIED");
    expect((await connect("/admin", await token("new", "SUPPORT_AGENT", { mcp: true }))).error).toBe("PASSWORD_CHANGE_REQUIRED");
    expect((await connect("/admin", staff)).error).toBeUndefined();
    expect((await connect("/me", await token("c", "CUSTOMER"))).error).toBeUndefined();
    expect((await connect("/me", await token("c", "CUSTOMER"), "http://evil.test")).error).toBe("FORBIDDEN_ORIGIN");
  });

  it("a push reaches only its recipient's sockets (every tab) in the right namespace", async () => {
    const a1 = (await connect("/admin", await token("staff-a", "ADMIN"))).s;
    const a2 = (await connect("/admin", await token("staff-a", "ADMIN"))).s;
    const b = (await connect("/admin", await token("staff-b", "INVENTORY_MANAGER"))).s;
    const meA = (await connect("/me", await token("staff-a", "ADMIN"))).s;
    const cust = (await connect("/me", await token("cust-1", "CUSTOMER"))).s;
    const view = { id: "n1", type: "PAYMENT_SUCCEEDED", title: "Paiement reçu", body: "x", data: { link: "/admin/orders/o1" }, createdAt: "2026-12-16T10:00:00.000Z" };
    const got = [next(a1, "notification"), next(a2, "notification")];
    const quietB = nothing(b, "notification");
    const quietMe = nothing(meA, "notification");
    stream.next({ channel: "admin", recipientId: "staff-a", event: "notification", dataJson: JSON.stringify(view) });
    expect(await Promise.all(got)).toEqual([view, view]);
    expect(await quietB).toBe(true);
    expect(await quietMe).toBe(true);

    const status = { orderId: "o1", number: "CMD-1", from: "PENDING_PAYMENT", to: "PAID", paymentId: "p1" };
    const forCust = next(cust, "order.status_changed");
    const notForA = nothing(meA, "order.status_changed");
    stream.next({ channel: "me", recipientId: "cust-1", event: "order.status_changed", dataJson: JSON.stringify(status) });
    expect(await forCust).toEqual(status);
    expect(await notForA).toBe(true);
  });

  it("the gateway re-opens the stream when notification-service goes away", async () => {
    const calls = svc.subscribe.mock.calls.length;
    stream.error({ code: 14, details: "No connection established" });
    await vi.waitFor(() => expect(svc.subscribe.mock.calls.length).toBe(calls + 1), { timeout: 3000 });
    const s = (await connect("/admin", await token("staff-c", "ADMIN"))).s;
    const got = next(s, "notification");
    stream.next({ channel: "admin", recipientId: "staff-c", event: "notification", dataJson: '{"id":"n2"}' });
    expect(await got).toEqual({ id: "n2" });
  });

  it("closes the socket when the access token expires", async () => {
    const { s } = await connect("/admin", await token("staff-d", "ADMIN", { exp: "2s" }));
    const reason = await next(s, "disconnect");
    expect(reason).toBe("io server disconnect");
  });
});

describe("notification REST", () => {
  const call = async (path: string, init: { method?: string; jwt?: string; body?: unknown } = {}) => {
    const res = await fetch(`${base}/api${path}`, {
      method: init.method ?? "GET",
      headers: { "content-type": "application/json", [CSRF_HEADER]: "1", ...(init.jwt && { cookie: `${ACCESS_COOKIE}=${init.jwt}` }) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown>, cache: res.headers.get("cache-control") };
  };

  it("staff only, always the token subject's; the group filter becomes types; data is parsed", async () => {
    expect((await call("/admin/notifications")).status).toBe(401);
    expect((await call("/admin/notifications", { jwt: await token("c", "CUSTOMER") })).status).toBe(403);
    const jwt = await token("staff-a", "INVENTORY_MANAGER");
    const r = await call("/admin/notifications?group=stock&unread=1&limit=5&recipientId=someone-else", { jwt });
    expect(r.status).toBe(200);
    expect(r.cache).toBe("no-store");
    expect(svc.listNotifications).toHaveBeenLastCalledWith({ recipientId: "staff-a", unreadOnly: true, types: ["LOW_STOCK", "OUT_OF_STOCK"], cursor: undefined, limit: 5 });
    expect(r.body).toEqual({ items: [{ id: "n1", type: "LOW_STOCK", title: "t", body: "b", data: { link: "/admin/inventory?q=1" }, createdAt: "2026-12-16T10:00:00.000Z" }], nextCursor: "n1", unread: 3 });
    expect((await call("/admin/notifications?group=chat", { jwt })).status).toBe(400);
    expect((await call("/admin/notifications/unread-count", { jwt })).body).toEqual({ unread: 3 });
  });

  it("mark read: ids or all; preferences get/put", async () => {
    const jwt = await token("staff-a", "ADMIN");
    expect((await call("/admin/notifications/read", { method: "POST", jwt, body: { all: true } })).body).toEqual({ unread: 0 });
    expect(svc.markRead).toHaveBeenLastCalledWith({ recipientId: "staff-a", ids: [], all: true });
    const id = "019b2a4e-0000-7000-8000-000000000000";
    await call("/admin/notifications/read", { method: "POST", jwt, body: { ids: [id] } });
    expect(svc.markRead).toHaveBeenLastCalledWith({ recipientId: "staff-a", ids: [id], all: false });
    expect((await call("/admin/notifications/read", { method: "POST", jwt, body: {} })).status).toBe(400);
    expect((await call("/admin/notification-preferences", { jwt })).body).toEqual({ orders: false, payments: true, stock: true });
    const put = await call("/admin/notification-preferences", { method: "PUT", jwt, body: { orders: true, payments: false, stock: true } });
    expect(put.body).toEqual({ orders: true, payments: false, stock: true });
    expect(svc.setPreferences).toHaveBeenLastCalledWith({ recipientId: "staff-a", role: "ADMIN", emailOrders: true, emailPayments: false, emailStock: true });
    expect((await call("/admin/notification-preferences", { method: "PUT", jwt, body: { orders: true } })).status).toBe(400);
  });
});

describe("engine.io handshake limiter", () => {
  const req = (peer: string, xff?: string) => ({ headers: xff ? { "x-forwarded-for": xff } : {}, socket: { remoteAddress: peer } }) as never;
  const asker = (trust: (a: string, i: number) => boolean, now: () => number) => {
    const allow = handshakeLimiter(trust, 2, now);
    return (peer: string, xff?: string) => {
      let ok = false;
      allow(req(peer, xff), (_e, r) => (ok = r));
      return ok;
    };
  };

  it("allows `limit` handshakes per IP per minute, then refuses until the next minute; IPs are counted apart", () => {
    let t = 0;
    const ask = asker(() => false, () => t);
    expect([ask("1.1.1.1"), ask("1.1.1.1"), ask("1.1.1.1"), ask("2.2.2.2")]).toEqual([true, true, false, true]);
    expect(ask("9.9.9.9", "1.1.1.1")).toBe(true); // no trusted proxy: X-Forwarded-For ignored
    t = 60_000;
    expect(ask("1.1.1.1")).toBe(true);
  });

  it("behind one trusted proxy, the key is the hop the proxy saw (from the right): a spoofed left-most entry changes nothing", () => {
    const trust = (_addr: string, hop: number) => hop < 1; // what Express compiles for TRUST_PROXY=1 (hop count)
    expect(clientIp(req("10.0.0.1", "6.6.6.6, 5.5.5.5"), trust)).toBe("5.5.5.5");
    const ask = asker(trust, () => 0);
    expect([ask("10.0.0.1", "1.1.1.1, 5.5.5.5"), ask("10.0.0.1", "2.2.2.2, 5.5.5.5"), ask("10.0.0.1", "3.3.3.3, 5.5.5.5")]).toEqual([true, true, false]);
    expect(clientIp(req("10.0.0.1", "not-an-ip"), trust)).toBe("10.0.0.1"); // garbage: the peer
    expect(clientIp(req("garbage"), () => false)).toBe("unknown");
  });
});
