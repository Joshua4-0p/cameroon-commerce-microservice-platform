import { type INestApplication, Module } from "@nestjs/common";
import { APP_GUARD, NestFactory } from "@nestjs/core";
import { ACCESS_COOKIE, CSRF_HEADER, type Role } from "@repo/contracts";
import { SignJWT } from "jose";
import { of } from "rxjs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthGuard } from "./auth.guard";
import { AddressBookController, AdminShippingController, LocationsController } from "./shipping.controller";

const SECRET = "test-only-secret-at-least-32-characters-long";
process.env.JWT_ACCESS_SECRET = SECRET;

// Stand-in for the order-service gRPC client: records what the gateway sends.
const svc = {
  listLocations: vi.fn((_req: unknown) => of({ items: [{ id: "cm", name: "Cameroun", nameEn: "Cameroon", level: "COUNTRY", isActive: true, sortOrder: 0 }] })),
  getLocationPath: vi.fn((_req: unknown) => of({ items: [] })),
  getShippingQuote: vi.fn((_req: unknown) => of({ feeXaf: 1000, etaMinDays: 1, etaMaxDays: 2, matched: { id: "q", level: "QUARTER" } })),
  listAddresses: vi.fn((_req: unknown) => of({ items: [] })),
  getAddress: vi.fn((_req: unknown) => of({ id: "a1" })),
  createAddress: vi.fn((_req: unknown) => of({ id: "a1" })),
  updateAddress: vi.fn((_req: unknown) => of({ id: "a1" })),
  deleteAddress: vi.fn((_req: unknown) => of({})),
  setDefaultAddress: vi.fn((_req: unknown) => of({ id: "a1", isDefault: true })),
  listShippingTree: vi.fn((_req: unknown) => of({ nodes: [] })),
  upsertShippingRate: vi.fn((_req: unknown) => of({ locationId: "l1", feeXaf: 1500 })),
  deleteShippingRate: vi.fn((_req: unknown) => of({})),
  setRateForChildren: vi.fn((_req: unknown) => of({ count: 3 })),
  createLocation: vi.fn((_req: unknown) => of({ id: "n1" })),
  updateLocation: vi.fn((_req: unknown) => of({ id: "n1" })),
  deleteLocation: vi.fn((_req: unknown) => of({})),
};

@Module({
  controllers: [LocationsController, AddressBookController, AdminShippingController],
  providers: [
    { provide: "order", useValue: { getService: () => svc } },
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
})
class TestModule {}

const token = (role: Role, sub = `user-${role}`) =>
  new SignJWT({ role }).setProtectedHeader({ alg: "HS256" }).setSubject(sub).setExpirationTime("15m").sign(new TextEncoder().encode(SECRET));

const address = {
  recipientName: "Awa Ngono",
  recipientPhone: "699887766",
  regionId: "r",
  divisionId: "d",
  cityId: "c",
  quarterText: "Bonamoussadi",
  landmark: "Face à la pharmacie",
};

describe("locations, shipping and address book routes", () => {
  let app: INestApplication;
  let base: string;
  const call = async (path: string, init: { method?: string; role?: Role; sub?: string; body?: unknown } = {}) =>
    fetch(`${base}${path}`, {
      method: init.method ?? "GET",
      headers: {
        "content-type": "application/json",
        [CSRF_HEADER]: "1",
        ...(init.role && { cookie: `${ACCESS_COOKIE}=${await token(init.role, init.sub)}` }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });

  beforeAll(async () => {
    app = await NestFactory.create(TestModule, { logger: false });
    await app.listen(0);
    base = await app.getUrl();
  });
  afterAll(() => app.close());
  beforeEach(() => vi.clearAllMocks());

  const admin = [
    ["GET", "/admin/shipping-tree"],
    ["PUT", "/admin/shipping-rates"],
    ["DELETE", "/admin/shipping-rates/l1"],
    ["POST", "/admin/shipping-rates/bulk"],
    ["POST", "/admin/locations"],
    ["PATCH", "/admin/locations/n1"],
    ["DELETE", "/admin/locations/n1"],
  ];

  it("admin shipping is ADMIN only: SUPPORT_AGENT, CUSTOMER and INVENTORY_MANAGER get 403, anonymous 401, nothing reaches the service", async () => {
    for (const role of ["SUPPORT_AGENT", "CUSTOMER", "INVENTORY_MANAGER"] as Role[])
      for (const [method, path] of admin) expect((await call(path, { method, role, body: method === "GET" ? undefined : {} })).status, `${role} ${method} ${path}`).toBe(403);
    for (const [method, path] of admin) expect((await call(path, { method, body: method === "GET" ? undefined : {} })).status).toBe(401);
    for (const fn of Object.values(svc)) expect(fn).not.toHaveBeenCalled();
  });

  it("public: locations (cached) and the quote work without login; queries and bodies are validated", async () => {
    const res = await call("/locations");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=300, stale-while-revalidate=3600");
    expect(svc.listLocations).toHaveBeenLastCalledWith({});
    expect((await call("/locations?parentId=d1&level=CITY")).status).toBe(200);
    expect(svc.listLocations).toHaveBeenLastCalledWith({ parentId: "d1", level: "CITY" });
    expect((await call("/locations?level=CITY")).status).toBe(400);
    const path = await call("/locations/q1/path");
    expect(path.headers.get("cache-control")).toContain("public");
    expect(svc.getLocationPath).toHaveBeenLastCalledWith({ id: "q1" });

    const q = await call("/shipping/quote", { method: "POST", body: { regionId: "r", divisionId: "d", cityId: "c", quarterText: " Bonamoussadi " } });
    expect(q.status).toBe(200);
    expect(await q.json()).toMatchObject({ feeXaf: 1000, etaMinDays: 1, etaMaxDays: 2 });
    expect(svc.getShippingQuote).toHaveBeenLastCalledWith({ regionId: "r", divisionId: "d", cityId: "c", quarterText: "Bonamoussadi" });
    expect((await call("/shipping/quote", { method: "POST", body: { regionId: "r", cityId: "c" } })).status).toBe(400);
  });

  it("address book needs a login; the user id is the token subject, a forged userId/id in the body is ignored", async () => {
    expect((await call("/me/addresses")).status).toBe(401);
    expect((await call("/me/addresses", { method: "POST", body: address })).status).toBe(401);

    const sub = "customer-42";
    expect((await call("/me/addresses", { role: "CUSTOMER", sub })).status).toBe(200);
    expect(svc.listAddresses).toHaveBeenLastCalledWith({ userId: sub });

    const created = await call("/me/addresses", { method: "POST", role: "CUSTOMER", sub, body: { ...address, userId: "victim", id: "x" } });
    expect(created.status).toBe(201);
    expect(svc.createAddress).toHaveBeenLastCalledWith(expect.objectContaining({ userId: sub, id: undefined, recipientPhone: "+237699887766", isDefault: false }));
    expect(svc.createAddress.mock.lastCall![0]).not.toHaveProperty("userId", "victim");

    expect((await call("/me/addresses/a1", { method: "PUT", role: "CUSTOMER", sub, body: { ...address, userId: "victim" } })).status).toBe(200);
    expect(svc.updateAddress).toHaveBeenLastCalledWith(expect.objectContaining({ id: "a1", userId: sub }));
    expect((await call("/me/addresses/a1", { role: "CUSTOMER", sub })).status).toBe(200);
    expect(svc.getAddress).toHaveBeenLastCalledWith({ id: "a1", userId: sub });
    expect((await call("/me/addresses/a1/default", { method: "POST", role: "CUSTOMER", sub })).status).toBe(200);
    expect(svc.setDefaultAddress).toHaveBeenLastCalledWith({ id: "a1", userId: sub });
    expect((await call("/me/addresses/a1", { method: "DELETE", role: "CUSTOMER", sub })).status).toBe(204);
    expect(svc.deleteAddress).toHaveBeenLastCalledWith({ id: "a1", userId: sub });
  });

  it("address body: landmark and a Cameroon recipient phone are required (400 with the field)", async () => {
    const res = await call("/me/addresses", { method: "POST", role: "CUSTOMER", body: { ...address, landmark: "", recipientPhone: "123" } });
    expect(res.status).toBe(400);
    const paths = ((await res.json()) as { issues: { path: string[] }[] }).issues.map((i) => i.path[0]);
    expect(paths.sort()).toEqual(["landmark", "recipientPhone"]);
    expect(svc.createAddress).not.toHaveBeenCalled();
  });

  it("ADMIN: rates, bulk, tree and locations; the actor is the token subject", async () => {
    const sub = "admin-1";
    const rate = await call("/admin/shipping-rates", { method: "PUT", role: "ADMIN", sub, body: { locationId: "l1", feeXaf: 1500, etaMinDays: 1, etaMaxDays: 2, actorId: "forged" } });
    expect(rate.status).toBe(200);
    expect(svc.upsertShippingRate).toHaveBeenLastCalledWith({ locationId: "l1", feeXaf: 1500, etaMinDays: 1, etaMaxDays: 2, isActive: true, actorId: sub });
    expect((await call("/admin/shipping-rates", { method: "PUT", role: "ADMIN", body: { locationId: "l1", feeXaf: 1500, etaMinDays: 3, etaMaxDays: 2 } })).status).toBe(400);
    expect((await call("/admin/shipping-rates/l1", { method: "DELETE", role: "ADMIN", sub })).status).toBe(204);
    expect(svc.deleteShippingRate).toHaveBeenLastCalledWith({ locationId: "l1", actorId: sub });

    const bulk = await call("/admin/shipping-rates/bulk", { method: "POST", role: "ADMIN", sub, body: { parentId: "d1", level: "CITY", feeXaf: 1200, etaMinDays: 1, etaMaxDays: 3 } });
    expect(bulk.status).toBe(200);
    expect(await bulk.json()).toEqual({ count: 3 });
    expect(svc.setRateForChildren).toHaveBeenLastCalledWith({ parentId: "d1", level: "CITY", feeXaf: 1200, etaMinDays: 1, etaMaxDays: 3, actorId: sub });

    expect((await call("/admin/shipping-tree", { role: "ADMIN" })).status).toBe(200);
    expect((await call("/admin/locations", { method: "POST", role: "ADMIN", sub, body: { parentId: "c1", level: "QUARTER", name: "Bonamoussadi" } })).status).toBe(201);
    expect(svc.createLocation).toHaveBeenLastCalledWith({ parentId: "c1", level: "QUARTER", name: "Bonamoussadi", actorId: sub });
    expect((await call("/admin/locations/n1", { method: "PATCH", role: "ADMIN", sub, body: { nameEn: null, isActive: false } })).status).toBe(200);
    expect(svc.updateLocation).toHaveBeenLastCalledWith({ id: "n1", nameEn: "", isActive: false, actorId: sub });
    expect((await call("/admin/locations/n1", { method: "DELETE", role: "ADMIN", sub })).status).toBe(204);
    expect(svc.deleteLocation).toHaveBeenLastCalledWith({ id: "n1", actorId: sub });
  });
});
