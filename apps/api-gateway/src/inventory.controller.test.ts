import { type INestApplication, Module } from "@nestjs/common";
import { APP_GUARD, NestFactory } from "@nestjs/core";
import { ACCESS_COOKIE, CSRF_HEADER, IMPORT_COLUMNS, type Role } from "@repo/contracts";
import { SignJWT } from "jose";
import { of } from "rxjs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AuthGuard } from "./auth.guard";
import { AdminInventoryController } from "./inventory.controller";

const SECRET = "test-only-secret-at-least-32-characters-long";
process.env.JWT_ACCESS_SECRET = SECRET;

const s3 = vi.hoisted(() => ({
  presignUpload: vi.fn(async (folder: string, contentType: string) => ({ url: "https://s3/upload", fields: { "Content-Type": contentType }, key: `${folder}/2026/k.csv` })),
  presignDownload: vi.fn(async (key: string, ttl: number, _filename?: string) => `https://s3/${key}?ttl=${ttl}`),
}));
vi.mock("@repo/storage", () => ({ createStorage: () => s3 }));

const KEY = "private/imports/2026/0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b.csv";
const job = (over: object = {}) => ({ id: "j1", status: "DONE", fileKey: KEY, errorsPreview: [], ...over });
// Stand-in for the product-service gRPC client: records what the gateway sends.
const svc = {
  adjustStock: vi.fn((_req: unknown) => of({ variant: { id: "v1", stockOnHand: 9 }, delta: 4, productSlug: "l-etranger" })),
  listStockMovements: vi.fn(() => of({ items: [], total: 0, page: 1, pageSize: 20 })),
  listInventory: vi.fn(() => of({ items: [], total: 0, page: 1, pageSize: 50 })),
  startBulkImport: vi.fn((_req: unknown) => of(job({ status: "QUEUED" }))),
  getBulkImportJob: vi.fn((_req: { id: string }) => of(job({ errorReportKey: "private/import-reports/2026/j1.csv" }))),
  listBulkImportJobs: vi.fn(() => of({ items: [] })),
};

@Module({
  controllers: [AdminInventoryController],
  providers: [
    { provide: "product", useValue: { getService: () => svc } },
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
})
class TestModule {}

const token = (role: Role) =>
  new SignJWT({ role }).setProtectedHeader({ alg: "HS256" }).setSubject(`user-${role}`).setExpirationTime("15m").sign(new TextEncoder().encode(SECRET));

describe("inventory & import routes", () => {
  let app: INestApplication;
  let base: string;
  const call = async (path: string, init: { method?: string; role?: Role; body?: unknown; cookie?: string } = {}) =>
    fetch(`${base}${path}`, {
      method: init.method ?? "GET",
      headers: {
        "content-type": "application/json",
        [CSRF_HEADER]: "1",
        ...(init.role && { cookie: [`${ACCESS_COOKIE}=${await token(init.role)}`, init.cookie].filter(Boolean).join("; ") }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });

  beforeAll(async () => {
    app = await NestFactory.create(TestModule, { logger: false });
    await app.listen(0);
    base = await app.getUrl();
  });
  afterAll(() => app.close());

  const routes = [
    ["POST", "/admin/variants/v1/stock"],
    ["GET", "/admin/variants/v1/movements"],
    ["GET", "/admin/inventory"],
    ["GET", "/admin/imports/template"],
    ["POST", "/admin/imports/sign"],
    ["POST", "/admin/imports"],
    ["GET", "/admin/imports"],
    ["GET", "/admin/imports/j1"],
    ["GET", "/admin/imports/j1/report"],
  ];

  it("SUPPORT_AGENT and CUSTOMER get 403 on every inventory and import route, anonymous 401", async () => {
    for (const role of ["SUPPORT_AGENT", "CUSTOMER"] as Role[])
      for (const [method, path] of routes) {
        const res = await call(path, { method, role, body: method === "GET" ? undefined : {} });
        expect(res.status, `${role} ${method} ${path}`).toBe(403);
      }
    for (const [method, path] of routes) expect((await call(path, { method, body: method === "GET" ? undefined : {} })).status).toBe(401);
    expect(svc.adjustStock).not.toHaveBeenCalled();
    expect(svc.startBulkImport).not.toHaveBeenCalled();
  });

  it("INVENTORY_MANAGER adjusts stock: actor from the JWT, body validated, slug to revalidate returned", async () => {
    const res = await call("/admin/variants/v1/stock", { method: "POST", role: "INVENTORY_MANAGER", body: { reason: "RESTOCK", delta: 4, note: " Arrivage ", actorId: "forged" } });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ variant: { id: "v1", stockOnHand: 9 }, delta: 4, revalidate: { productSlug: "l-etranger" } });
    expect(svc.adjustStock).toHaveBeenLastCalledWith({ reason: "RESTOCK", delta: 4, note: "Arrivage", variantId: "v1", actorId: "user-INVENTORY_MANAGER" });
    expect((await call("/admin/variants/v1/stock", { method: "POST", role: "ADMIN", body: { reason: "DAMAGE", delta: 3 } })).status).toBe(400);
  });

  it("inventory list and movements: query validated and passed through", async () => {
    expect((await call("/admin/inventory?q=camus&status=low&page=2", { role: "ADMIN" })).status).toBe(200);
    expect(svc.listInventory).toHaveBeenLastCalledWith({ q: "camus", status: "low", page: 2, pageSize: 50 });
    expect((await call("/admin/inventory?status=gone", { role: "ADMIN" })).status).toBe(400);
    expect((await call("/admin/variants/v1/movements?pageSize=10", { role: "ADMIN" })).status).toBe(200);
    expect(svc.listStockMovements).toHaveBeenLastCalledWith({ variantId: "v1", page: 1, pageSize: 10 });
  });

  it("template: a CSV download with exactly the plan's columns; ';' in French (French Excel), ',' in English", async () => {
    const res = await call("/admin/imports/template", { role: "INVENTORY_MANAGER" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-disposition")).toContain("attachment");
    const bytes = Buffer.from(await res.arrayBuffer()); // res.text() would drop the BOM
    const columns = "book_handle,title,subtitle,authors,publisher,published_year,page_count,description,isbn13,format,language,price_xaf,stock_quantity,low_stock_threshold,image_urls";
    expect(bytes.toString("utf8")).toBe(`\uFEFF${columns.replaceAll(",", ";")}\r\n`);
    const en = await call("/admin/imports/template", { role: "INVENTORY_MANAGER", cookie: "NEXT_LOCALE=en" });
    expect(Buffer.from(await en.arrayBuffer()).toString("utf8")).toBe(`\uFEFF${columns}\r\n`);
    expect(IMPORT_COLUMNS).toHaveLength(15);
  });

  it("upload signing: private/imports only, CSV or JSON, 20 MB", async () => {
    const res = await call("/admin/imports/sign", { method: "POST", role: "ADMIN", body: { contentType: "text/csv" } });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ key: "private/imports/2026/k.csv", maxBytes: 20 * 1024 * 1024 });
    expect(s3.presignUpload).toHaveBeenLastCalledWith("private/imports", "text/csv");
    expect((await call("/admin/imports/sign", { method: "POST", role: "ADMIN", body: { contentType: "image/png" } })).status).toBe(400);
  });

  it("start import: fileKey must be a presigned upload under private/imports/; 202 with the queued job", async () => {
    for (const fileKey of ["private/import-reports/2026/j1.csv", "public/products/2026/a.csv", "private/imports/../x.csv", `/${KEY}`, "private/imports/2026/a.exe"]) {
      const res = await call("/admin/imports", { method: "POST", role: "ADMIN", body: { categoryId: "c1", fileKey, dryRun: true } });
      expect(res.status, fileKey).toBe(400);
    }
    expect(svc.startBulkImport).not.toHaveBeenCalled();
    const res = await call("/admin/imports", { method: "POST", role: "INVENTORY_MANAGER", body: { categoryId: "c1", fileKey: KEY, dryRun: true, actorId: "forged" } });
    expect(res.status).toBe(202);
    expect(svc.startBulkImport).toHaveBeenLastCalledWith({ categoryId: "c1", fileKey: KEY, dryRun: true, actorId: "user-INVENTORY_MANAGER" });
  });

  it("report: a 5-minute presigned GET of the job's report in the UI language (FR default); 404 when there is none", async () => {
    const res = await call("/admin/imports/j1/report", { role: "ADMIN" });
    expect(await res.json()).toEqual({ url: "https://s3/private/import-reports/2026/j1.csv?ttl=300", expiresIn: 300 });
    expect(svc.getBulkImportJob).toHaveBeenLastCalledWith({ id: "j1", locale: "fr" });
    const en = await call("/admin/imports/j1/report", { role: "ADMIN", cookie: "NEXT_LOCALE=en" });
    expect(((await en.json()) as { url: string }).url).toBe("https://s3/private/import-reports/2026/j1.en.csv?ttl=300");
    // forced download with a localized file name
    expect(s3.presignDownload).toHaveBeenCalledWith("private/import-reports/2026/j1.csv", 300, "rapport-erreurs-import.csv");
    expect(s3.presignDownload).toHaveBeenLastCalledWith("private/import-reports/2026/j1.en.csv", 300, "import-error-report.csv");
    svc.getBulkImportJob.mockReturnValueOnce(of(job()));
    expect((await call("/admin/imports/j1/report", { role: "ADMIN" })).status).toBe(404);
  });

  it("job and job list: row errors are asked for in the NEXT_LOCALE language, FR when absent or unknown", async () => {
    expect((await call("/admin/imports/j1", { role: "INVENTORY_MANAGER", cookie: "NEXT_LOCALE=en" })).status).toBe(200);
    expect(svc.getBulkImportJob).toHaveBeenLastCalledWith({ id: "j1", locale: "en" });
    expect((await call("/admin/imports?limit=5", { role: "ADMIN", cookie: "NEXT_LOCALE=de" })).status).toBe(200);
    expect(svc.listBulkImportJobs).toHaveBeenLastCalledWith({ limit: 5, locale: "fr" });
  });
});
