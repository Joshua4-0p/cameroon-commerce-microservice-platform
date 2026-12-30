// Bulk import worker against the dev DB with an in-memory stand-in for S3. Every row carries a random tag and is
// deleted afterwards.
import { Readable } from "node:stream";
import { IMPORT_COLUMNS } from "@repo/contracts";
import type { BulkImportJob } from "@repo/database";
import { PrismaService } from "@repo/service-kit";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CategoryController } from "./category.controller";
import { ImportController, toJob } from "./import.controller";
import { ImportWorker, reportCsv } from "./import.worker";

const BASE = "https://test-bucket.s3.us-east-1.amazonaws.com";
process.env.S3_PUBLIC_BASE_URL = BASE;
const tag = `t${Math.random().toString(36).slice(2, 8)}`;
const actorId = "00000000-0000-7000-8000-000000000003";

function isbn() {
  const d = `978${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;
  const sum = [...d].reduce((s, c, i) => s + Number(c) * (i % 2 ? 3 : 1), 0);
  return d + ((10 - (sum % 10)) % 10);
}

/** In-memory S3: the worker reads uploads and writes reports here. */
const objects = new Map<string, Buffer>();
const storage = {
  getObject: async (key: string) => {
    const body = objects.get(key);
    if (!body) throw new Error("The specified key does not exist.");
    return Readable.from([body]) as never;
  },
  put: async (key: string, body: string | Uint8Array) => {
    objects.set(key, Buffer.from(body));
    return {} as never;
  },
};
let n = 0;
const upload = (body: string, ext = "csv") => {
  const key = `private/imports/2026/00000000-0000-4000-8000-${String(++n).padStart(12, "0")}.${ext}`;
  objects.set(key, Buffer.from(body));
  return key;
};

type Row = Partial<Record<(typeof IMPORT_COLUMNS)[number], string>>;
const csv = (rows: Row[], sep = ",") =>
  [IMPORT_COLUMNS.join(sep), ...rows.map((r) => IMPORT_COLUMNS.map((c) => `"${(r[c] ?? "").replace(/"/g, '""')}"`).join(sep))].join("\r\n");

const prisma = new PrismaService();
const worker = new ImportWorker(prisma, {} as never); // no RabbitMQ: run() is called directly
worker.storage = storage;
const cats = new CategoryController(prisma);
let categoryId = "";
const jobIds: string[] = [];

const runJob = async (fileKey: string, dryRun: boolean): Promise<BulkImportJob> => {
  // Created as already claimed, so a product-service running against the same DB never picks it up.
  const job = await prisma.db.bulkImportJob.create({ data: { categoryId, fileKey, dryRun, actorId, status: "VALIDATING" } });
  jobIds.push(job.id);
  await worker.run(job);
  return prisma.db.bulkImportJob.findUniqueOrThrow({ where: { id: job.id } });
};
const taggedBooks = () =>
  prisma.db.product.findMany({ where: { title: { contains: tag } }, include: { variants: { orderBy: { isbn13: "asc" } } }, orderBy: { title: "asc" } });

afterAll(async () => {
  if (!process.env.DATABASE_URL) return;
  const books = await taggedBooks();
  const variants = books.flatMap((b) => b.variants.map((v) => v.id));
  await prisma.db.catalogOutboxEvent.deleteMany({ where: { aggregateId: { in: [...variants, ...jobIds] } } });
  await prisma.db.stockMovement.deleteMany({ where: { variantId: { in: variants } } });
  await prisma.db.catalogAuditLog.deleteMany({ where: { entityId: { in: [...books.map((b) => b.id), categoryId, ...jobIds] } } });
  await prisma.db.product.deleteMany({ where: { id: { in: books.map((b) => b.id) } } });
  await prisma.db.bulkImportJob.deleteMany({ where: { id: { in: jobIds } } });
  if (categoryId) await prisma.db.category.delete({ where: { id: categoryId } });
  await prisma.onModuleDestroy();
});

describe("error report CSV", () => {
  const errors = [
    { row: 7, isbn13: "=HYPERLINK(1)", issues: [{ column: "price_xaf", code: "not_whole_number" as const }, { column: "title", code: "required" as const }] },
  ];
  it("one per language: FR with ';' (French Excel), EN with ','; quoted when needed; formulas defused", () => {
    expect(reportCsv(errors, "fr")).toBe("\uFEFFligne;isbn13;erreur\r\n7;'=HYPERLINK(1);\"price_xaf : nombre entier attendu, ex. 4500; title : obligatoire\"\r\n");
    expect(reportCsv(errors, "en")).toBe("\uFEFFrow,isbn13,error\r\n7,'=HYPERLINK(1),\"price_xaf: enter a whole number, e.g. 4500; title: required\"\r\n");
    for (const evil of ["+1", "-1", "@SUM(A1)", "\t=1"]) expect(reportCsv([{ ...errors[0], isbn13: evil }], "en").split("\r\n")[1]).toMatch(/^7,'/);
  });
  it("a job stored before the codes keeps its old message", () => {
    const old = { id: "j", status: "DONE", createdAt: new Date(), failedRows: 1, updatedRows: 0, stockChangedRows: 0, errorsPreview: [{ row: 2, isbn13: "x", error: "isbn13: Required" }] };
    expect(toJob(old as unknown as BulkImportJob, "en").errorsPreview).toEqual([{ row: 2, isbn13: "x", error: "isbn13: Required", issues: [] }]);
  });
});

describe("worker robustness (fake database)", () => {
  type Update = { data: { status?: string } };
  const fake = (update: (a: Update) => Promise<unknown>, found: Partial<BulkImportJob> | null | (() => Partial<BulkImportJob> | null) = null, claims = [1]) => {
    const events: unknown[] = [];
    const bulkImportJob = {
      update: vi.fn(async (a: Update) => ({ id: "j", actorId, dryRun: true, totalRows: 0, failedRows: 0, createdRows: 0, updatedRows: 0, error: null, ...(await update(a)) as object, ...a.data })),
      findUnique: vi.fn(async () => (typeof found === "function" ? found() : found)),
      updateMany: vi.fn(async () => ({ count: claims.shift() ?? 1 })),
    };
    const catalogOutboxEvent = { create: vi.fn(async (a: { data: unknown }) => events.push(a.data)) };
    const db = { bulkImportJob, catalogOutboxEvent, $transaction: (fn: (tx: unknown) => Promise<unknown>) => fn({ bulkImportJob, catalogOutboxEvent }) };
    const w = new ImportWorker({ db } as never, {} as never);
    w.storage = { getObject: async () => Readable.from([]) as never, put: async () => ({}) as never };
    w.retryMs = 0;
    w.watchMs = 0;
    return { w, db, events, statuses: () => bulkImportJob.update.mock.calls.map(([a]) => a.data.status) };
  };
  const job = { id: "j", fileKey: "private/imports/2026/x.csv", dryRun: true } as BulkImportJob;

  it("handle(): a redelivered message of a finished job, or of an unknown job, does nothing; a queued or interrupted one runs", async () => {
    for (const status of ["DONE", "FAILED"] as const) {
      const f = fake(async () => ({}), { ...job, status });
      await f.w.handle("j");
      expect(f.statuses()).toEqual([]);
    }
    const gone = fake(async () => ({}));
    await gone.w.handle("j");
    expect(gone.statuses()).toEqual([]);
    for (const status of ["QUEUED", "IMPORTING"] as const) {
      const f = fake(async () => ({}), { ...job, status });
      f.w.staleMs = 0; // IMPORTING: its run died (no progress), taken over
      await f.w.handle("j");
      expect(f.statuses()).toEqual(["VALIDATING", undefined, "DONE"]);
      expect(f.db.bulkImportJob.updateMany).toHaveBeenCalledWith({ where: { id: "j", status, startedAt: undefined }, data: { status: "VALIDATING", startedAt: expect.any(Date) as Date } });
    }
  });

  it("handle(): a job another delivery is running (consumer-timeout redelivery, duplicate message) is not run twice", async () => {
    // Progress keeps moving, then the other run finishes: this delivery only watched.
    const reads = [{ status: "IMPORTING", processedRows: 0 }, { status: "IMPORTING", processedRows: 500 }, { status: "DONE" }] as const;
    const live = fake(async () => ({}), () => ({ ...job, ...reads[Math.min(live.db.bulkImportJob.findUnique.mock.calls.length - 1, 2)] }));
    live.w.staleMs = 60_000;
    await live.w.handle("j");
    expect(live.db.bulkImportJob.updateMany).not.toHaveBeenCalled();
    expect(live.statuses()).toEqual([]);
    // Two deliveries of a QUEUED job: the one that loses the claim waits for the winner's run to end.
    let n = 0;
    const lost = fake(async () => ({}), () => ({ ...job, status: n++ ? "DONE" : "QUEUED" }), [0]);
    await lost.w.handle("j");
    expect(lost.db.bulkImportJob.updateMany).toHaveBeenCalledTimes(1);
    expect(lost.statuses()).toEqual([]);
  });

  it("run(): the final status write and its import.completed event are retried once; a dead database throws (the message is retried)", async () => {
    let done = 0;
    const flaky = fake(async (a) => {
      if (a.data.status === "DONE" && !done++) throw new Error("Connection reset");
      return {};
    });
    await flaky.w.run(job);
    expect(flaky.statuses()).toEqual(["VALIDATING", undefined, "DONE", "DONE"]);
    expect(flaky.events).toEqual([{ type: "import.completed", aggregateId: "j", payload: expect.objectContaining({ jobId: "j", status: "DONE", dryRun: true, actorId }) as object }]);

    const dead = fake(async () => {
      throw new Error("Can't reach database server");
    });
    await expect(dead.w.run(job)).rejects.toThrow("Can't reach database server");
    expect(dead.statuses()).toEqual(["VALIDATING", "FAILED", "FAILED"]);
    expect(dead.events).toEqual([]);
  });
});

describe.skipIf(!process.env.DATABASE_URL)("bulk import against the database", () => {
  const A1 = isbn();
  const A2 = isbn();
  const B1 = isbn();
  const DUP = A1;
  const img = `${BASE}/public/products/2026/cover-${tag}.webp`;
  const book = (over: Row): Row => ({
    title: `Import ${tag} A`,
    authors: "Mongo Beti; Eza Boto",
    publisher: "Présence Africaine",
    published_year: "1956",
    page_count: "240",
    description: "Roman",
    format: "PAPERBACK",
    language: "fr",
    price_xaf: "4 500",
    stock_quantity: "7",
    ...over,
  });
  const rows: Row[] = [
    book({ book_handle: "a", isbn13: A1, image_urls: img }), // row 2
    book({ book_handle: "b", isbn13: B1, title: `Import ${tag} B`, authors: "Calixthe Beyala", price_xaf: "6000", stock_quantity: "0" }), // row 3
    book({ book_handle: "a", isbn13: "9782070360025" }), // row 4: bad checksum
    book({ book_handle: "a", isbn13: A2, title: "ignored: not the first row", format: "hardcover", language: "EN", price_xaf: "9500", stock_quantity: "3" }), // row 5
    book({ book_handle: "c", isbn13: isbn(), title: "" }), // row 6: no title
    book({ book_handle: "c", isbn13: isbn(), price_xaf: "abc" }), // row 7
    book({ book_handle: "c", isbn13: isbn(), format: "EBOOK" }), // row 8
    book({ book_handle: "c", isbn13: isbn(), image_urls: "https://evil.example/x.webp" }), // row 9
    book({ book_handle: "c", isbn13: DUP }), // row 10: same ISBN as row 2
    {}, // row 11: blank line, skipped
  ];
  let file = "";

  beforeAll(async () => {
    categoryId = (await cats.createCategory({ nameFr: `Import ${tag}`, nameEn: `Import ${tag}`, actorId })).id;
    file = upload(csv(rows));
  });

  it("StartBulkImport: the QUEUED job and its work-queue message (outbox) are written together", async () => {
    const started = await new ImportController(prisma).startBulkImport({ actorId, categoryId, fileKey: upload("x"), dryRun: true });
    jobIds.push(started.id);
    expect(started.status).toBe("QUEUED");
    const rows = await prisma.db.catalogOutboxEvent.findMany({ where: { aggregateId: started.id } });
    expect(rows.map((r) => [r.type, r.payload, r.publishedAt])).toEqual([["catalog.bulk_import.requested", { jobId: started.id }, null]]);
  });

  it("dry run validates every row, reports the bad ones, and writes nothing", async () => {
    const job = await runJob(file, true);
    expect(job).toMatchObject({ status: "DONE", totalRows: 9, validRows: 3, failedRows: 6, createdRows: 3, updatedRows: 0, stockChangedRows: 0, processedRows: 0 });
    // Stored as codes; the API renders them in the request's locale.
    expect(job.errorsPreview).toEqual([
      { row: 4, isbn13: "9782070360025", issues: [{ column: "isbn13", code: "invalid" }] },
      { row: 6, isbn13: expect.any(String), issues: [{ column: "title", code: "required" }] },
      { row: 7, isbn13: expect.any(String), issues: [{ column: "price_xaf", code: "not_whole_number" }] },
      { row: 8, isbn13: expect.any(String), issues: [{ column: "format", code: "invalid" }] },
      { row: 9, isbn13: expect.any(String), issues: [{ column: "image_urls", code: "invalid" }] },
      { row: 10, isbn13: A1, issues: [{ column: "isbn13", code: "duplicate_isbn", n: 2 }] },
    ]);
    const dup = (locale: "fr" | "en") => toJob(job, locale).errorsPreview.find((e) => e.row === 10);
    expect(dup("fr")).toEqual({ row: 10, isbn13: A1, error: "isbn13 : même ISBN-13 que la ligne 2", issues: [{ column: "isbn13", code: "duplicate_isbn", message: "isbn13 : même ISBN-13 que la ligne 2" }] });
    expect(dup("en")?.error).toBe("isbn13: same ISBN-13 as row 2");
    expect(toJob(job).summary).toEqual({ created: 3, restocked: 0, unchanged: 0, rejected: 6 });
    expect(objects.get(job.errorReportKey!.replace(/\.csv$/, ".en.csv"))!.toString("utf8")).toContain("image_urls: each image must be uploaded in the admin first");
    const report = objects.get(job.errorReportKey!)!.toString("utf8");
    expect(job.errorReportKey).toBe(`private/import-reports/${new Date().getUTCFullYear()}/${job.id}.csv`);
    expect(report.split("\r\n")[0]).toBe("\uFEFFligne;isbn13;erreur");
    expect(report.split("\r\n").filter(Boolean)).toHaveLength(7);
    expect(report).toContain("\r\n9;");
    expect(report).toContain("image_urls : chaque image doit d'abord être envoyée dans l'admin");
    expect(toJob(job)).toMatchObject({ progress: 100, dryRun: true, errorReportKey: job.errorReportKey });

    expect(await taggedBooks()).toEqual([]);
    expect(await prisma.db.productVariant.count({ where: { isbn13: { in: [A1, A2, B1] } } })).toBe(0);
    expect(await prisma.db.stockMovement.count({ where: { refId: job.id } })).toBe(0);
  });

  it("imports the valid rows: rows sharing book_handle become one book, opening stock is a BULK_IMPORT movement", async () => {
    const job = await runJob(file, false);
    expect(job).toMatchObject({ status: "DONE", totalRows: 9, validRows: 3, failedRows: 6, processedRows: 3, createdRows: 3, updatedRows: 0, stockChangedRows: 0 });
    const [a, b] = await taggedBooks();
    expect(a).toMatchObject({
      categoryId,
      title: `Import ${tag} A`, // from the first row of handle "a"
      authors: ["Mongo Beti", "Eza Boto"],
      publisher: "Présence Africaine",
      publishedYear: 1956,
      pageCount: 240,
      priceXaf: 4500,
      imageUrls: [img],
      isActive: true,
    });
    const byIsbn = new Map(a.variants.map((v) => [v.isbn13, v]));
    expect(byIsbn.get(A1)).toMatchObject({ format: "PAPERBACK", language: "fr", priceXaf: null, stockOnHand: 7, lowStockThreshold: 5 });
    expect(byIsbn.get(A2)).toMatchObject({ format: "HARDCOVER", language: "en", priceXaf: 9500, stockOnHand: 3 });
    expect(b.variants).toMatchObject([{ isbn13: B1, stockOnHand: 0 }]);
    const moves = await prisma.db.stockMovement.findMany({ where: { refId: job.id }, orderBy: { delta: "asc" } });
    expect(moves.map((m) => [m.delta, m.reason, m.actorId])).toEqual([
      [3, "BULK_IMPORT", actorId],
      [7, "BULK_IMPORT", actorId],
    ]);
    expect(await prisma.db.catalogAuditLog.count({ where: { entityId: { in: [a.id, b.id] }, action: "product.create", actorId } })).toBe(2);
    const batch = await prisma.db.catalogAuditLog.findMany({ where: { entityId: job.id, action: "import.batch", actorId } });
    expect(batch).toHaveLength(1);
    expect((batch[0].after as { editions: { isbn13: string }[] }).editions.map((e) => e.isbn13).sort()).toEqual([A1, A2, B1].sort());
    // New editions that start at/under their threshold or at 0 raise one alert each (A2: 3 <= 5, B1: 0).
    const created = await prisma.db.catalogOutboxEvent.findMany({ where: { aggregateId: { in: [...a.variants, ...b.variants].map((v) => v.id) } } });
    expect(created.map((e) => [e.type, (e.payload as { isbn13: string }).isbn13]).sort()).toEqual([
      ["stock.low", A2],
      ["stock.out", B1],
    ]);
    expect(objects.get(job.errorReportKey!)!.toString("utf8").split("\r\n").filter(Boolean)).toHaveLength(7);
  });

  it("re-importing the same file changes nothing: no duplicate, no movement", async () => {
    const job = await runJob(file, false);
    expect(job).toMatchObject({ status: "DONE", validRows: 3, createdRows: 0, updatedRows: 3, stockChangedRows: 0 });
    expect(toJob(job).summary).toEqual({ created: 0, restocked: 0, unchanged: 3, rejected: 6 });
    expect(await prisma.db.catalogAuditLog.count({ where: { entityId: job.id } })).toBe(0); // nothing changed, nothing audited
    expect((await taggedBooks()).flatMap((b) => b.variants)).toHaveLength(3);
    expect(await prisma.db.stockMovement.count({ where: { refId: job.id } })).toBe(0);
  });

  it("a sheet with new counts sets on hand: one movement per changed edition, low-stock rows on a worse level, reserved copies kept", async () => {
    const [a] = await taggedBooks();
    const a2 = a.variants.find((v) => v.isbn13 === A2)!;
    await prisma.db.productVariant.update({ where: { id: a2.id }, data: { stockReserved: 2 } });
    const A3 = isbn();
    const changed = upload(
      csv([
        book({ book_handle: "a", isbn13: A1, stock_quantity: "4" }), // 7 -> 4: low (threshold 5)
        book({ book_handle: "a2", isbn13: A2, stock_quantity: "1" }), // below the 2 reserved: refused
        book({ book_handle: "b", isbn13: B1, title: `Import ${tag} B`, stock_quantity: "12" }), // 0 -> 12
        book({ book_handle: "a2", isbn13: A3, format: "POCKET", price_xaf: "2500", stock_quantity: "9" }), // new edition of book A, via A2's handle
      ]),
    );
    const dry = await runJob(changed, true);
    expect(dry).toMatchObject({ validRows: 3, failedRows: 1, createdRows: 1, updatedRows: 2, stockChangedRows: 2 });
    expect(dry.errorsPreview).toEqual([{ row: 3, isbn13: A2, issues: [{ column: "stock_quantity", code: "below_reserved", n: 2 }] }]);
    expect(toJob(dry).summary).toEqual({ created: 1, restocked: 2, unchanged: 0, rejected: 1 });

    const job = await runJob(changed, false);
    expect(job).toMatchObject({ status: "DONE", validRows: 3, failedRows: 1, createdRows: 1, updatedRows: 2, stockChangedRows: 2 });
    const moves = await prisma.db.stockMovement.findMany({ where: { refId: job.id }, include: { variant: true } });
    expect(Object.fromEntries(moves.map((m) => [m.variant.isbn13, m.delta]))).toEqual({ [A1]: -3, [B1]: 12, [A3]: 9 });
    const audit = await prisma.db.catalogAuditLog.findFirstOrThrow({ where: { entityId: job.id, action: "import.batch" } });
    const after = audit.after as { stock: { id: string; from: number; qty: number }[]; editions: { isbn13: string }[] };
    expect(after.stock.map((s) => [s.from, s.qty]).sort()).toEqual([
      [0, 12],
      [7, 4],
    ]);
    expect(after.editions.map((e) => e.isbn13)).toEqual([A3]);
    const books = await taggedBooks();
    expect(books).toHaveLength(2); // A3 joined book A through handle "a2": A2's row was refused, but it names the book
    expect(books[0].variants.find((v) => v.isbn13 === A3)).toMatchObject({ format: "POCKET", priceXaf: 2500, stockOnHand: 9 });
    expect(books[0].variants.find((v) => v.isbn13 === A2)).toMatchObject({ stockOnHand: 3, stockReserved: 2 });
    const events = await prisma.db.catalogOutboxEvent.findMany({ where: { aggregateId: { in: books.flatMap((b) => b.variants.map((v) => v.id)) } }, orderBy: { createdAt: "asc" } });
    // A1 7 -> 4 got worse: stock.low. B1 0 -> 12 recovered and A3 starts at 9: nothing. (A2 and B1 rows are from the first import.)
    expect(events.slice(2).map((e) => [e.type, (e.payload as { isbn13: string }).isbn13])).toEqual([["stock.low", A1]]);
  });

  it("accepts a ';'-separated CSV (French Excel) and a JSON array", async () => {
    const semi = await runJob(upload(csv([book({ book_handle: "x", isbn13: isbn() })], ";")), true);
    expect(semi).toMatchObject({ status: "DONE", validRows: 1, failedRows: 0 });
    const json = JSON.stringify([
      { ...book({ book_handle: "y", isbn13: isbn() }), authors: ["Ferdinand Oyono"], price_xaf: 3500, stock_quantity: 2 },
      { book_handle: "y", isbn13: "123" },
    ]);
    const j = await runJob(upload(json, "json"), true);
    expect(j).toMatchObject({ status: "DONE", totalRows: 2, validRows: 1, failedRows: 1, createdRows: 1 });
    expect((j.errorsPreview as { row: number }[])[0].row).toBe(2);
  });

  it("fails the job with a clear message on a missing column or a missing file", async () => {
    const noStock = await runJob(upload("book_handle,title,isbn13\r\nx,y,9782070360024"), true);
    expect(noStock.status).toBe("FAILED");
    expect(noStock.error).toContain("Missing columns: subtitle, authors");
    const missing = await runJob("private/imports/2026/00000000-0000-4000-8000-999999999999.csv", true);
    expect(missing).toMatchObject({ status: "FAILED", error: "The specified key does not exist." });
  });
});
