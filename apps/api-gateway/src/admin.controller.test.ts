import { type INestApplication, Module } from "@nestjs/common";
import { APP_GUARD, NestFactory } from "@nestjs/core";
import { ACCESS_COOKIE, CSRF_HEADER, type Role } from "@repo/contracts";
import { SignJWT } from "jose";
import { of } from "rxjs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminAuditController, AdminClients, AdminCustomersController, AdminDashboardController, AdminOrdersController, fillDays, mergeAuditPages } from "./admin.controller";
import { AuthGuard } from "./auth.guard";
import { ProfileController, StaffController } from "./auth.controller";
import { NotificationsController } from "./notifications.controller";

const SECRET = "test-only-secret-at-least-32-characters-long";
process.env.JWT_ACCESS_SECRET = SECRET;

const e = (id: string, createdAt: string, extra: object = {}) => ({ id, actorId: "staff-1", action: "x", entity: "Order", entityId: "o1", createdAt, ...extra });
const person = (id: string, role = "CUSTOMER") => ({ id, fullName: `Name ${id}`, phone: "+237677000000", email: `${id}@mail.cm`, role, locale: "fr", isActive: true, createdAt: "2026-12-01T00:00:00.000Z" });
const anOrder = { id: "o1", number: "CMD-00001", userId: "c1", status: "PAID", history: [{ toStatus: "PAID", actorId: "staff-1", at: "2026-12-16T10:00:00.000Z" }] };
const page = (ids: string[], total = ids.length) => ({ items: ids.map((id) => person(id)), total, page: 1, pageSize: 50 });

const authSvc = {
  listCustomers: vi.fn((r: { excludeIds: string[]; restrictToIds: boolean; onlyIds: string[]; pageSize: number }) =>
    of(r.pageSize === 1 ? page([], r.excludeIds.length ? 3 : 5) : page(r.restrictToIds ? r.onlyIds : ["c9"], 1)),
  ),
  listStaff: vi.fn(() => of({ items: [person("staff-1", "ADMIN")] })),
  listUsersByIds: vi.fn((r: { ids: string[] }) => of({ items: r.ids.filter((id) => id !== "gone").map((id) => person(id, id.startsWith("staff") ? "ADMIN" : "CUSTOMER")) })),
  getCustomer: vi.fn(() => of(person("c1"))),
  setEmail: vi.fn((r: { userId: string; email: string }) => of({ ...person(r.userId, "SUPPORT_AGENT"), email: r.email })),
  setRole: vi.fn(() => of(person("x"))),
  setActive: vi.fn(() => of(person("x"))),
  listAuditLog: vi.fn(() => of({ items: [e("a2", "2026-12-17T10:00:00.000Z")] })),
};
const orderSvc = {
  adminListOrders: vi.fn(() => of({ items: [anOrder], counts: { PAID: 2, PROCESSING: 1 } })),
  getOrder: vi.fn(() => of(anOrder)),
  setOrderStatus: vi.fn(() => of({ ...anOrder, status: "PROCESSING" })),
  listBuyerIds: vi.fn(() => of({ ids: ["c1", "c2"] })),
  listBuyers: vi.fn(() => of({ items: [{ userId: "c1", ordersCount: 2, totalSpentXaf: 9000, lastOrderAt: "x" }, { userId: "gone", ordersCount: 1, totalSpentXaf: 1, lastOrderAt: "x" }], total: 2, page: 1, pageSize: 50 })),
  getCustomerStatsByIds: vi.fn(() => of({ items: [{ userId: "c1", ordersCount: 2, totalSpentXaf: 9000, lastOrderAt: "2026-12-10T00:00:00.000Z" }] })),
  listAddresses: vi.fn(() => of({ items: [] })),
  getSalesReport: vi.fn(() => of({ revenueXaf: 20000, orders: 2, previousRevenueXaf: 5000, previousOrders: 1, days: [{ date: "2026-12-16", revenueXaf: 20000, orders: 2 }], topProducts: [], regions: [] })),
  listAuditLog: vi.fn(() => of({ items: [e("o3", "2026-12-17T11:00:00.000Z"), e("o1", "2026-12-17T09:00:00.000Z")] })),
};
const productSvc = {
  listInventory: vi.fn((r: { status: string }) => of({ items: [], total: r.status === "low" ? 4 : 1 })),
  listAuditLog: vi.fn(() => of({ items: [] })),
};
const paymentSvc = {
  listPaymentsByOrderIds: vi.fn(() => of({ items: [{ id: "p1", orderId: "o1", status: "SUCCESSFUL", ussdCode: "*126#" }] })),
  getPaymentStats: vi.fn(() => of({ successful: 3, failed: 1, expired: 0, pendingNow: 2, needsRefund: 1 })),
};
const chatSvc = {
  listConversations: vi.fn(() => of({ items: [{ id: "cv1", status: "OPEN", lastMessageAt: "t" }], total: 6 })),
  listAuditLog: vi.fn(() => of({ items: [] })),
};
const notifSvc = { countByType: vi.fn(() => of({ items: [{ type: "PAYMENT_FAILED", unread: 1, total: 2 }, { type: "REFUND_NEEDED", unread: 0, total: 1 }, { type: "LOW_STOCK", unread: 3, total: 3 }] })) };
const client = (svc: object) => ({ getService: () => svc });

@Module({
  controllers: [AdminOrdersController, AdminCustomersController, AdminDashboardController, AdminAuditController, StaffController, ProfileController, NotificationsController],
  providers: [
    AdminClients,
    { provide: "auth", useValue: client(authSvc) },
    { provide: "order", useValue: client(orderSvc) },
    { provide: "product", useValue: client(productSvc) },
    { provide: "payment", useValue: client(paymentSvc) },
    { provide: "chat", useValue: client(chatSvc) },
    { provide: "notification", useValue: client(notifSvc) },
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
})
class TestModule {}

const as = async (role: Role, sub = `${role.toLowerCase()}-1`) =>
  `${ACCESS_COOKIE}=${await new SignJWT({ role }).setProtectedHeader({ alg: "HS256" }).setSubject(sub).setExpirationTime("15m").sign(new TextEncoder().encode(SECRET))}`;

describe("Phase 9 admin routes", () => {
  let app: INestApplication;
  let base: string;
  const call = async (path: string, role: Role | null, init: { method?: string; body?: unknown } = {}) =>
    fetch(`${base}${path}`, {
      method: init.method ?? "GET",
      headers: { "content-type": "application/json", [CSRF_HEADER]: "1", ...(role && { cookie: await as(role) }) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });

  beforeAll(async () => {
    app = await NestFactory.create(TestModule, { logger: false });
    await app.listen(0);
    base = await app.getUrl();
  });
  afterAll(() => app.close());
  beforeEach(() => vi.clearAllMocks());

  it("role matrix: orders read by all staff; customers ADMIN + SUPPORT_AGENT; dashboard and audit ADMIN; todo all staff; never customers", async () => {
    const matrix: [string, Role[]][] = [
      ["/admin/orders", ["ADMIN", "INVENTORY_MANAGER", "SUPPORT_AGENT"]],
      ["/admin/orders/o1", ["ADMIN", "INVENTORY_MANAGER", "SUPPORT_AGENT"]],
      ["/admin/customers", ["ADMIN", "SUPPORT_AGENT"]],
      ["/admin/customers/c1", ["ADMIN", "SUPPORT_AGENT"]],
      ["/admin/todo", ["ADMIN", "INVENTORY_MANAGER", "SUPPORT_AGENT"]],
      ["/admin/dashboard", ["ADMIN"]],
      ["/admin/audit", ["ADMIN"]],
      ["/admin/notifications/counts", ["ADMIN", "INVENTORY_MANAGER", "SUPPORT_AGENT"]],
    ];
    for (const [path, allowed] of matrix) {
      expect((await call(path, null)).status, path).toBe(401);
      for (const role of ["ADMIN", "INVENTORY_MANAGER", "SUPPORT_AGENT", "CUSTOMER"] as Role[])
        expect((await call(path, role)).status, `${role} ${path}`).toBe(allowed.includes(role) ? 200 : 403);
    }
  });

  it("status changes: fulfilment by ADMIN and INVENTORY_MANAGER, cancel by ADMIN only (with a reason), SUPPORT_AGENT read-only", async () => {
    const set = (role: Role, body: object) => call("/admin/orders/o1/status", role, { method: "PATCH", body });
    expect((await set("SUPPORT_AGENT", { status: "PROCESSING" })).status).toBe(403);
    expect((await set("INVENTORY_MANAGER", { status: "CANCELLED", reason: "x" })).status).toBe(403);
    expect((await set("ADMIN", { status: "CANCELLED" })).status).toBe(400); // reason required
    expect((await set("ADMIN", { status: "PAID" })).status).toBe(400); // not a staff step
    expect(orderSvc.setOrderStatus).not.toHaveBeenCalled();
    const res = await set("INVENTORY_MANAGER", { status: "PROCESSING", expectedStatus: "PAID", actorId: "forged" });
    expect(res.status).toBe(200);
    expect(orderSvc.setOrderStatus).toHaveBeenCalledWith({ orderId: "o1", status: "PROCESSING", actorId: "inventory_manager-1", reason: undefined, expectedStatus: "PAID" });
    expect((await set("ADMIN", { status: "CANCELLED", reason: " Rupture " })).status).toBe(200);
    expect(orderSvc.setOrderStatus).toHaveBeenLastCalledWith(expect.objectContaining({ status: "CANCELLED", reason: "Rupture", actorId: "admin-1" }));
  });

  it("order list: a view maps to statuses, store days to instants; a full phone also searches the account; detail joins payments and names", async () => {
    await call("/admin/orders?view=toShip&from=2026-12-01&to=2026-12-02&q=6%2077%2000%2000%2000&limit=20", "ADMIN");
    expect(authSvc.listCustomers).toHaveBeenCalledWith(expect.objectContaining({ search: "+237677000000" }));
    expect(orderSvc.adminListOrders).toHaveBeenCalledWith(
      expect.objectContaining({ statuses: ["PAID", "PROCESSING"], from: "2026-11-30T23:00:00.000Z", to: "2026-12-02T23:00:00.000Z", search: "6 77 00 00 00", userIds: ["c9"], limit: 20 }),
    );
    vi.clearAllMocks();
    await call("/admin/orders?status=SHIPPED,DELIVERED&view=unpaid&q=CMD-00012", "ADMIN");
    expect(authSvc.listCustomers).not.toHaveBeenCalled();
    expect(orderSvc.adminListOrders).toHaveBeenCalledWith(expect.objectContaining({ statuses: ["SHIPPED", "DELIVERED"], userIds: [] }));
    expect((await call("/admin/orders?status=LOST", "ADMIN")).status).toBe(400);
    expect((await call("/admin/orders?from=2026-12-05&to=2026-12-01", "ADMIN")).status).toBe(400);
    const detail = (await (await call("/admin/orders/o1", "SUPPORT_AGENT")).json()) as { customer: { id: string; email?: string }; actors: object; payments: object[] };
    expect(detail.customer).toMatchObject({ id: "c1", email: "c1@mail.cm" });
    // The account's email is customer data (ADMIN, SUPPORT_AGENT): the inventory manager packs without it.
    const packing = (await (await call("/admin/orders/o1", "INVENTORY_MANAGER")).json()) as { customer: object };
    expect(packing.customer).toMatchObject({ id: "c1", fullName: "Name c1", phone: "+237677000000" });
    expect(packing.customer).not.toHaveProperty("email");
    expect(detail.actors).toEqual({ c1: "Name c1", "staff-1": "Name staff-1" });
    expect(detail.payments[0]).not.toHaveProperty("ussdCode");
  });

  it("customers: tab counts, All via auth + stats, Buyers via order-service without staff, Never ordered excludes every buyer", async () => {
    const all = (await (await call("/admin/customers", "ADMIN")).json()) as { counts: object; items: { id: string; ordersCount: number }[] };
    expect(all.counts).toEqual({ all: 5, never: 3, buyers: 2 });
    expect(all.items).toEqual([expect.objectContaining({ id: "c9", ordersCount: 0, totalSpentXaf: 0 })]);
    const buyers = (await (await call("/admin/customers?view=buyers&sort=recent", "SUPPORT_AGENT")).json()) as { items: { id: string; totalSpentXaf: number }[] };
    expect(orderSvc.listBuyers).toHaveBeenCalledWith({ sort: "recent", page: 1, pageSize: 50, excludeUserIds: ["staff-1"] });
    expect(buyers.items.map((b) => [b.id, b.totalSpentXaf])).toEqual([["c1", 9000]]);
    await call("/admin/customers?view=buyers&q=awa", "ADMIN");
    expect(authSvc.listCustomers).toHaveBeenLastCalledWith(expect.objectContaining({ search: "awa", restrictToIds: true, onlyIds: ["c1", "c2"], pageSize: 50 }));
    await call("/admin/customers?view=never", "ADMIN");
    expect(authSvc.listCustomers).toHaveBeenLastCalledWith(expect.objectContaining({ excludeIds: ["c1", "c2"], restrictToIds: false, pageSize: 50 }));
    const one = (await (await call("/admin/customers/c1", "ADMIN")).json()) as { stats: object; conversations: object[] };
    expect(one.stats).toEqual({ ordersCount: 2, totalSpentXaf: 9000, lastOrderAt: "2026-12-10T00:00:00.000Z", averageBasketXaf: 4500 });
    expect(chatSvc.listConversations).toHaveBeenCalledWith(expect.objectContaining({ userId: "admin-1", role: "ADMIN", view: "all", customerId: "c1" }));
    expect(one.conversations).toEqual([{ id: "cv1", status: "OPEN", lastMessageAt: "t" }]);
  });

  it("todo counts per role; dashboard KPIs vs the previous span, every day filled", async () => {
    expect(await (await call("/admin/todo", "SUPPORT_AGENT")).json()).toEqual({ ordersToShip: 3, paymentsPending: 2, refundsNeeded: 1, lowStock: 4, outOfStock: 1, unassignedChats: 6 });
    expect(((await (await call("/admin/todo", "INVENTORY_MANAGER")).json()) as { unassignedChats: unknown }).unassignedChats).toBeNull();
    const d = (await (await call("/admin/dashboard?from=2026-12-15&to=2026-12-17", "ADMIN")).json()) as { kpis: object; days: object[] };
    expect(orderSvc.getSalesReport).toHaveBeenCalledWith({ from: "2026-12-14T23:00:00.000Z", to: "2026-12-17T23:00:00.000Z" });
    expect(paymentSvc.getPaymentStats).toHaveBeenCalledWith({ from: "2026-12-11T23:00:00.000Z", to: "2026-12-14T23:00:00.000Z" });
    expect(d.kpis).toEqual({
      revenueXaf: 20000,
      orders: 2,
      averageBasketXaf: 10000,
      paymentSuccessRate: 0.75,
      previous: { revenueXaf: 5000, orders: 1, averageBasketXaf: 5000, paymentSuccessRate: 0.75 },
    });
    expect(d.days.map((x) => (x as { date: string }).date)).toEqual(["2026-12-15", "2026-12-16", "2026-12-17"]);
    expect((await call("/admin/dashboard?from=2024-01-01&to=2026-12-17", "ADMIN")).status).toBe(400);
  });

  it("audit: merged newest first across services with actor names; filters passed as store-day instants", async () => {
    const res = (await (await call("/admin/audit?actorId=staff-1&from=2026-12-17&to=2026-12-17&limit=2", "ADMIN")).json()) as { items: { id: string; source: string; actorName: string }[]; nextCursor: string };
    expect(res.items.map((x) => [x.id, x.source, x.actorName])).toEqual([
      ["o3", "orders", "Name staff-1"],
      ["a2", "auth", "Name staff-1"],
    ]);
    expect(res.nextCursor).toBe("2026-12-17T10:00:00.000Z|a2");
    expect(authSvc.listAuditLog).toHaveBeenCalledWith(expect.objectContaining({ actorId: "staff-1", from: "2026-12-16T23:00:00.000Z", to: "2026-12-17T23:00:00.000Z", limit: 2 }));
  });

  it("staff email: own via /admin/profile (any staff), anyone's via /admin/staff/:id (ADMIN); notification group counts", async () => {
    expect((await call("/admin/profile", "INVENTORY_MANAGER", { method: "PATCH", body: { email: "bad" } })).status).toBe(400);
    expect((await call("/admin/profile", "CUSTOMER", { method: "PATCH", body: { email: "a@b.cm" } })).status).toBe(403);
    expect((await call("/admin/profile", "INVENTORY_MANAGER", { method: "PATCH", body: { email: "Me@Shop.cm" } })).status).toBe(200);
    expect(authSvc.setEmail).toHaveBeenCalledWith({ actorId: "inventory_manager-1", userId: "inventory_manager-1", email: "me@shop.cm" });
    expect((await call("/admin/staff/u2", "SUPPORT_AGENT", { method: "PATCH", body: { email: "x@shop.cm" } })).status).toBe(403);
    expect((await call("/admin/staff/u2", "ADMIN", { method: "PATCH", body: { email: null } })).status).toBe(200);
    expect(authSvc.setEmail).toHaveBeenLastCalledWith({ actorId: "admin-1", userId: "u2", email: "" });
    expect(await (await call("/admin/notifications/counts", "ADMIN")).json()).toEqual({
      all: { unread: 4, total: 6 },
      groups: { orders: { unread: 0, total: 0 }, payments: { unread: 1, total: 3 }, stock: { unread: 3, total: 3 }, imports: { unread: 0, total: 0 } },
    });
  });
});

describe("audit merge and day filling", () => {
  it("takes the global newest `limit` (ties by id), cursor at the last one; no cursor when every service is exhausted", () => {
    const pages = [
      { source: "auth" as const, items: [e("b", "2026-01-02T00:00:00.000Z"), e("a", "2026-01-01T00:00:00.000Z")] },
      { source: "orders" as const, items: [e("c", "2026-01-02T00:00:00.000Z")] },
    ];
    expect(mergeAuditPages(pages, 2)).toEqual({ items: [expect.objectContaining({ id: "c", source: "orders" }), expect.objectContaining({ id: "b", source: "auth" })], nextCursor: "2026-01-02T00:00:00.000Z|b" });
    expect(mergeAuditPages(pages, 3).nextCursor).toBeUndefined();
    expect(mergeAuditPages([{ source: "auth", items: [] }], 5)).toEqual({ items: [], nextCursor: undefined });
  });

  it("fills missing days with zeros", () => {
    expect(fillDays("2026-02-27", "2026-03-01", [{ date: "2026-02-28", revenueXaf: 5, orders: 1 }])).toEqual([
      { date: "2026-02-27", revenueXaf: 0, orders: 0 },
      { date: "2026-02-28", revenueXaf: 5, orders: 1 },
      { date: "2026-03-01", revenueXaf: 0, orders: 0 },
    ]);
  });
});
