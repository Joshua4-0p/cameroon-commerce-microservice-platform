import { type INestApplication, Module } from "@nestjs/common";
import { APP_GUARD, NestFactory } from "@nestjs/core";
import { ACCESS_COOKIE, CSRF_HEADER, type Role } from "@repo/contracts";
import { SignJWT } from "jose";
import { of } from "rxjs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AuthGuard } from "./auth.guard";
import { AdminCatalogController, CatalogController } from "./catalog.controller";

const SECRET = "test-only-secret-at-least-32-characters-long";
process.env.JWT_ACCESS_SECRET = SECRET;

const book = { id: "b1", slug: "l-etranger", variants: [] };
// Stand-in for the product-service gRPC client: records what the gateway sends.
const svc = {
  listCategories: vi.fn(() => of({ items: [] })),
  listProducts: vi.fn(() => of({ items: [], total: 0, page: 1, pageSize: 24 })),
  getProduct: vi.fn(() => of(book)),
  createProduct: vi.fn((_req: unknown) => of({ product: book, categorySlugs: ["romans-fiction", "classiques"] })),
  updateProduct: vi.fn(() => of({ product: book, categorySlugs: ["classiques"] })),
  createCategory: vi.fn(() => of({ id: "c1" })),
};

@Module({
  controllers: [CatalogController, AdminCatalogController],
  providers: [
    { provide: "product", useValue: { getService: () => svc } },
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
})
class TestModule {}

const token = (role: Role) =>
  new SignJWT({ role }).setProtectedHeader({ alg: "HS256" }).setSubject(`user-${role}`).setExpirationTime("15m").sign(new TextEncoder().encode(SECRET));

describe("catalog routes", () => {
  let app: INestApplication;
  let base: string;
  const call = async (path: string, init: { method?: string; role?: Role; body?: unknown } = {}) =>
    fetch(`${base}${path}`, {
      method: init.method ?? "GET",
      headers: {
        "content-type": "application/json",
        [CSRF_HEADER]: "1",
        ...(init.role && { cookie: `${ACCESS_COOKIE}=${await token(init.role)}` }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });

  beforeAll(async () => {
    app = await NestFactory.create(TestModule, { logger: false });
    await app.listen(0);
    base = await app.getUrl();
  });
  afterAll(() => app.close());

  it("public catalog: no login, cache headers, validated query mapped to the RPC", async () => {
    const res = await call("/products?category=classiques&inStock=true&minPrice=1000&format=PAPERBACK");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=60, stale-while-revalidate=300");
    expect(svc.listProducts).toHaveBeenLastCalledWith(
      expect.objectContaining({ category: "classiques", inStockOnly: true, minPrice: 1000, format: "PAPERBACK", page: 1, pageSize: 24, includeInactive: false }),
    );
    expect((await call("/products?pageSize=1000")).status).toBe(400);
    expect((await call("/products/l-etranger")).headers.get("cache-control")).toContain("max-age=60");
    expect(svc.getProduct).toHaveBeenLastCalledWith({ idOrSlug: "l-etranger", includeInactive: false });
  });

  it("public catalog shows availability, never on-hand or reserved counts (A-M7); the admin book keeps them", async () => {
    const variant = { id: "v1", stockOnHand: 12, stockReserved: 3, stockAvailable: 9, lowStockThreshold: 5, isActive: true };
    const stocked = { ...book, variants: [variant] };
    svc.getProduct.mockReturnValueOnce(of(stocked) as never);
    expect(((await (await call("/products/l-etranger")).json()) as typeof stocked).variants).toEqual([{ id: "v1", stockAvailable: 9, lowStockThreshold: 5, isActive: true }]);
    svc.listProducts.mockReturnValueOnce(of({ items: [stocked], total: 1, page: 1, pageSize: 24 }) as never);
    const page = (await (await call("/products")).json()) as { items: (typeof stocked)[]; total: number };
    expect(page.total).toBe(1);
    expect(page.items[0].variants[0]).not.toHaveProperty("stockOnHand");
    expect(page.items[0].variants[0]).not.toHaveProperty("stockReserved");
    svc.getProduct.mockReturnValueOnce(of(stocked) as never);
    expect(((await (await call("/admin/products/b1", { role: "ADMIN" })).json()) as typeof stocked).variants[0]).toMatchObject({ stockOnHand: 12, stockReserved: 3 });
  });

  it("admin routes: SUPPORT_AGENT and CUSTOMER get 403, anonymous 401", async () => {
    for (const role of ["SUPPORT_AGENT", "CUSTOMER"] as Role[]) {
      for (const [method, path] of [
        ["GET", "/admin/products"],
        ["GET", "/admin/products/b1"],
        ["POST", "/admin/products"],
        ["PATCH", "/admin/categories/c1"],
        ["DELETE", "/admin/categories/c1"],
        ["PATCH", "/admin/products/b1"],
        ["POST", "/admin/categories"],
        ["POST", "/admin/uploads/sign"],
      ]) {
        const res = await call(path, { method, role, body: method === "GET" ? undefined : {} });
        expect(res.status, `${role} ${method} ${path}`).toBe(403);
      }
    }
    expect((await call("/admin/products")).status).toBe(401);
    expect(svc.createProduct).not.toHaveBeenCalled();
  });

  it("admin book list: inactive books included, saved view (status) passed through and validated", async () => {
    const res = await call("/admin/products?status=inactive&q=camus&pageSize=50", { role: "INVENTORY_MANAGER" });
    expect(res.status).toBe(200);
    expect(svc.listProducts).toHaveBeenLastCalledWith(expect.objectContaining({ status: "inactive", q: "camus", pageSize: 50, includeInactive: true }));
    expect((await call("/admin/products?status=deleted", { role: "ADMIN" })).status).toBe(400);
  });

  it("INVENTORY_MANAGER creates a book; actor comes from the JWT, never the body; slugs to revalidate are returned", async () => {
    const res = await call("/admin/products", {
      method: "POST",
      role: "INVENTORY_MANAGER",
      body: {
        actorId: "forged",
        categoryId: "c1",
        title: "L'Étranger",
        authors: ["Albert Camus"],
        priceXaf: 4500,
        variants: [{ format: "PAPERBACK", language: "fr", isbn13: "978-2-07-036002-4", priceXaf: null }],
      },
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ product: book, revalidate: { productSlug: "l-etranger", categorySlugs: ["romans-fiction", "classiques"] } });
    const sent = svc.createProduct.mock.lastCall![0] as Record<string, unknown>;
    expect(sent).toMatchObject({ actorId: "user-INVENTORY_MANAGER", variants: [{ isbn13: "9782070360024", priceXaf: undefined }] });
  });

  it("ADMIN PATCH maps null (clear) to the proto convention and lists to wrappers", async () => {
    const res = await call("/admin/products/b1", {
      method: "PATCH",
      role: "ADMIN",
      body: { subtitle: null, publishedYear: null, priceXaf: 5000, imageUrls: [] },
    });
    expect(res.status).toBe(200);
    expect(svc.updateProduct).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "b1", subtitle: "", publishedYear: 0, priceXaf: 5000, imageUrls: { values: [] }, authors: undefined, variants: [], actorId: "user-ADMIN" }),
    );
  });

  it("edition patch: only sent fields go through; priceXaf null becomes clearPrice; a new edition gets defaults", async () => {
    const res = await call("/admin/products/b1", {
      method: "PATCH",
      role: "ADMIN",
      body: { variants: [{ id: "v1", priceXaf: null }, { id: "v2", isActive: false }, { format: "POCKET", language: "fr", isbn13: "978-2-07-036002-4" }] },
    });
    expect(res.status).toBe(200);
    const [v1, v2, added] = (svc.updateProduct.mock.lastCall as unknown as [{ variants: Record<string, unknown>[] }])[0].variants;
    expect(v1).toEqual({ id: "v1", priceXaf: undefined, clearPrice: true });
    expect(v2).toEqual({ id: "v2", isActive: false, priceXaf: undefined, clearPrice: false });
    expect(added).toMatchObject({ format: "POCKET", isbn13: "9782070360024", lowStockThreshold: 5, isActive: true, clearPrice: false });
  });

  it("upload signing only allows the public image folders and image types", async () => {
    for (const body of [
      { folder: "private/imports", contentType: "text/csv" },
      { folder: "public/products", contentType: "application/pdf" },
    ])
      expect((await call("/admin/uploads/sign", { method: "POST", role: "ADMIN", body })).status).toBe(400);
  });
});
