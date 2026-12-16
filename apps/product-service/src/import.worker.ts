import { Readable } from "node:stream";
import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { parse as csvParse } from "csv-parse";
import { type BulkImportJob, Prisma } from "@repo/database";
import {
  IMPORT_COLUMNS,
  type ImportIssue,
  importErrorText,
  importIssues,
  importReportKey,
  type ImportRow,
  type ImportRowIssues,
  importRowSchema,
  type Locale,
  LOCALES,
  outboxEvent,
} from "@repo/contracts";
import { type Consumer, consumeEvents, PrismaService, Rabbit } from "@repo/service-kit";
import { createStorage, type Storage } from "@repo/storage";
import { lowStockEvent, nextSlug, saveEvents, slugify, type Tx, writeAudit } from "./common";

const BATCH = 500;
const PREVIEW = 50;

interface RawRecord {
  row: number;
  data: Record<string, unknown>;
}
interface ValidRow {
  row: number;
  raw: Record<string, unknown>;
  data: ImportRow;
}
/** book_handle -> the book its editions join: an existing book (one of its editions is in the file) or one this job created. */
type Books = Map<string, { productId: string; basePriceXaf: number; title: string }>;
interface Counts {
  created: number;
  updated: number;
  changed: number;
}

const isBlank = (data: Record<string, unknown>) => Object.values(data).every((v) => v === undefined || v === null || v === "");
const rawIsbn = (data: Record<string, unknown>) => String(data.isbn13 ?? "").trim().slice(0, 40); // as written, bounded

/**
 * CSV records, streamed through csv-parse. The delimiter is "," or ";" (French Excel saves ";"), read from the header,
 * which must hold every template column. `row` is the spreadsheet row number (header = row 1).
 */
async function* readCsv(body: AsyncIterable<Uint8Array>): AsyncGenerator<RawRecord> {
  const chunks = body[Symbol.asyncIterator]();
  const first = await chunks.next();
  if (first.done) return;
  const header = Buffer.from(first.value).toString("utf8").split(/\r?\n/, 1)[0];
  const delimiter = (header.match(/;/g)?.length ?? 0) > (header.match(/,/g)?.length ?? 0) ? ";" : ",";
  const rest = async function* () {
    yield first.value;
    for (let c = await chunks.next(); !c.done; c = await chunks.next()) yield c.value;
  };
  const parser = Readable.from(rest()).pipe(
    csvParse({
      bom: true,
      delimiter,
      relax_column_count: true,
      columns: (cols: string[]) => {
        const names = cols.map((c) => c.trim().toLowerCase());
        const missing = IMPORT_COLUMNS.filter((c) => !names.includes(c));
        if (missing.length) throw new Error(`Missing columns: ${missing.join(", ")}. Start from the template.`);
        return names;
      },
    }),
  );
  let row = 1;
  for await (const data of parser as AsyncIterable<Record<string, string>>) yield { row: ++row, data };
}

/** JSON: an array of row objects keyed like the CSV columns. Buffered whole (S3 caps uploads at 20 MB). */
async function* readJson(body: AsyncIterable<Uint8Array>): AsyncGenerator<RawRecord> {
  // ponytail: JSON.parse needs the whole document; add a streaming JSON parser if the 20 MB cap is ever raised.
  const parts: Uint8Array[] = [];
  for await (const c of body) parts.push(c);
  const rows: unknown = JSON.parse(Buffer.concat(parts).toString("utf8").replace(/^\uFEFF/, ""));
  if (!Array.isArray(rows)) throw new Error("A JSON import must be an array of row objects");
  for (const [i, r] of rows.entries()) yield { row: i + 1, data: r && typeof r === "object" ? (r as Record<string, unknown>) : {} };
}

/** A report cell: quoted when needed, and never read as a formula by Excel/Sheets (CSV injection). */
const csvCell = (v: string | number) => {
  const s = String(v).replace(/^([=+\-@\t\r])/, "'$1");
  return /[",;\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
/** The error report in one language. FR uses ";", the separator French Excel expects; EN uses ",". */
export function reportCsv(errors: ImportRowIssues[], locale: Locale) {
  const [sep, head] = locale === "fr" ? [";", ["ligne", "isbn13", "erreur"]] : [",", ["row", "isbn13", "error"]];
  const lines = [head, ...errors.map((e) => [e.row, e.isbn13, importErrorText(e.issues, locale)])];
  return `\uFEFF${lines.map((cells) => cells.map(csvCell).join(sep)).join("\r\n")}\r\n`;
}

const toJson = (v: object) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonObject;

/**
 * Bulk import worker (G8, F11). StartBulkImport writes the job and a catalog.bulk_import.requested outbox row in one
 * transaction; the relay publishes it to the durable work queue product-service.imports, consumed here one job at a time.
 * The message is acked only when run() ends, so a job interrupted by a restart (or a crash) is delivered again and
 * re-run from the start, by whichever replica gets it. A redelivered message of a finished job does nothing.
 * A job runs once at a time: a delivery claims it in the database (status + startedAt compare-and-set). RabbitMQ's
 * consumer timeout (30 min) redelivers a long job's message while it still runs (to another replica, or a duplicate
 * message from the at-least-once relay): that delivery waits while the job's progress columns keep moving and takes it
 * over only after staleMs without progress (the claimer died). In the same process rabbitmq-client re-subscribes only
 * after the running handler returns, so the redelivery then finds the job finished.
 */
@Injectable()
export class ImportWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(ImportWorker.name);
  /** S3 access; tests put a fake here. */
  storage?: Pick<Storage, "getObject" | "put">;
  /** Wait before retrying the final status write; tests set 0. */
  retryMs = 1000;
  /** A claimed job whose progress has not moved for this long is taken over (its run died). A batch is at most 60 s. */
  staleMs = 5 * 60_000;
  /** How often a delivery re-reads a job another delivery is running. */
  watchMs = 30_000;
  private consumer?: Consumer;

  constructor(
    private readonly prisma: PrismaService,
    private readonly rabbit: Rabbit,
  ) {}

  private get s3() {
    return (this.storage ??= createStorage());
  }

  onApplicationBootstrap() {
    this.consumer = consumeEvents(this.rabbit, "product-service.imports", (e) => (e.type === "catalog.bulk_import.requested" ? this.handle(e.data.jobId) : Promise.resolve()));
  }

  async onModuleDestroy() {
    await this.consumer?.close();
  }

  /**
   * One queued job: claims and runs it; an ended job (a redelivery) or an unknown id does nothing; a job another delivery
   * is running is watched until it ends, or taken over once its progress stalls for staleMs. Throws only if the DB is
   * unreachable (retried).
   */
  async handle(jobId: string) {
    const db = this.prisma.db;
    const read = () => db.bulkImportJob.findUnique({ where: { id: jobId } });
    const beat = (j: BulkImportJob | null) => j && `${j.status}|${j.startedAt?.getTime()}|${j.totalRows}|${j.failedRows}|${j.processedRows}`;
    let job = await read();
    let last = beat(job);
    let since = Date.now();
    for (;;) {
      if (!job || job.status === "DONE" || job.status === "FAILED") return;
      if (job.status === "QUEUED" || Date.now() - since >= this.staleMs) {
        const startedAt = new Date();
        const { count } = await db.bulkImportJob.updateMany({ where: { id: jobId, status: job.status, startedAt: job.startedAt }, data: { status: "VALIDATING", startedAt } });
        if (count) return this.run({ ...job, startedAt });
      }
      await new Promise((r) => setTimeout(r, this.watchMs));
      job = await read();
      if (beat(job) !== last) [last, since] = [beat(job), Date.now()];
    }
  }

  /**
   * Runs one job to DONE or FAILED. Pass 1 validates every row (a dry run stops there); pass 2 writes the valid rows in
   * batches of 500, one transaction each. Re-running a job or re-importing a file is safe: stock_quantity SETS on hand,
   * so rows already applied write nothing.
   */
  async run(job: BulkImportJob) {
    const db = this.prisma.db;
    try {
      const base = process.env.S3_PUBLIC_BASE_URL;
      if (!base) throw new Error("S3_PUBLIC_BASE_URL is not configured");
      const schema = importRowSchema(base);
      await db.bulkImportJob.update({
        where: { id: job.id },
        data: { status: "VALIDATING", startedAt: job.startedAt ?? new Date(), totalRows: 0, validRows: 0, failedRows: 0, processedRows: 0, createdRows: 0, updatedRows: 0, stockChangedRows: 0 },
      });
      const plan = await this.validate(job, schema);
      const counts = job.dryRun ? plan.counts : await this.write(job, schema, plan);
      const errors = plan.errors.sort((a, b) => a.row - b.row);
      let errorReportKey: string | null = null;
      if (errors.length) {
        errorReportKey = `private/import-reports/${new Date().getUTCFullYear()}/${job.id}.csv`;
        for (const locale of LOCALES) await this.s3.put(importReportKey(errorReportKey, locale), reportCsv(errors, locale), "text/csv");
      }
      await this.finish(job.id, {
        status: "DONE",
        finishedAt: new Date(),
        totalRows: plan.total,
        validRows: plan.total - errors.length,
        failedRows: errors.length,
        createdRows: counts.created,
        updatedRows: counts.updated,
        stockChangedRows: counts.changed,
        errorsPreview: errors.slice(0, PREVIEW) as unknown as Prisma.InputJsonArray,
        errorReportKey,
      });
    } catch (e) {
      this.log.error(`import ${job.id} failed: ${String(e)}`);
      const error = e instanceof Error ? e.message.slice(0, 1000) : String(e);
      // Still unreachable after the retry: thrown, so the message is retried (the job runs again).
      await this.finish(job.id, { status: "FAILED", finishedAt: new Date(), error });
    }
  }

  /**
   * The final status write with its import.completed event (same transaction), retried once: a dropped connection must
   * not leave the admin polling a job forever. Still failing: the job is redelivered and run again.
   */
  private async finish(id: string, data: Prisma.BulkImportJobUpdateInput) {
    const write = () =>
      this.prisma.db.$transaction(async (tx) => {
        const j = await tx.bulkImportJob.update({ where: { id }, data });
        await tx.catalogOutboxEvent.create({
          data: outboxEvent("import.completed", j.id, {
            jobId: j.id,
            actorId: j.actorId,
            status: j.status === "DONE" ? "DONE" : "FAILED",
            dryRun: j.dryRun,
            totalRows: j.totalRows,
            failedRows: j.failedRows,
            createdRows: j.createdRows,
            updatedRows: j.updatedRows,
            error: j.error ?? undefined,
          }),
        });
      });
    try {
      await write();
    } catch {
      await new Promise((r) => setTimeout(r, this.retryMs));
      await write();
    }
  }

  private async *records(job: BulkImportJob): AsyncGenerator<RawRecord> {
    const body = (await this.s3.getObject(job.fileKey)) as AsyncIterable<Uint8Array>;
    yield* job.fileKey.endsWith(".json") ? readJson(body) : readCsv(body);
  }

  /**
   * Pass 1: schema, duplicate ISBNs and (read-only) checks against the catalogue, batch by batch. Collects which book
   * each book_handle joins when one of its editions already exists, so pass 2 never creates that book twice.
   */
  private async validate(job: BulkImportJob, schema: ReturnType<typeof importRowSchema>) {
    const errors: ImportRowIssues[] = [];
    const bad = new Set<number>();
    const books: Books = new Map();
    const seen = new Map<string, number>();
    const counts: Counts = { created: 0, updated: 0, changed: 0 };
    const fail = (r: { row: number; raw: Record<string, unknown> }, issues: ImportIssue[]) => {
      errors.push({ row: r.row, isbn13: rawIsbn(r.raw), issues });
      bad.add(r.row);
    };
    let total = 0;
    let batch: ValidRow[] = [];

    const flush = async () => {
      const found = await this.prisma.db.$queryRaw<{ isbn13: string; productId: string; stockOnHand: number; stockReserved: number; basePriceXaf: number; title: string }[]>`
        SELECT v.isbn13, v."productId", v."stockOnHand", v."stockReserved", p."priceXaf" AS "basePriceXaf", p.title
        FROM catalog."ProductVariant" v JOIN catalog."Product" p ON p.id = v."productId" WHERE v.isbn13 = ANY(${batch.map((r) => r.data.isbn13)})`;
      const byIsbn = new Map(found.map((f) => [f.isbn13, f]));
      for (const r of batch) {
        const existing = byIsbn.get(r.data.isbn13);
        if (!existing) {
          counts.created++;
          continue;
        }
        // The handle names the book even when this row's stock is refused: its new editions still join that book.
        if (!books.has(r.data.book_handle)) books.set(r.data.book_handle, { productId: existing.productId, basePriceXaf: existing.basePriceXaf, title: existing.title });
        if (r.data.stock_quantity < existing.stockReserved) fail(r, belowReserved(existing.stockReserved));
        else {
          counts.updated++;
          if (r.data.stock_quantity !== existing.stockOnHand) counts.changed++;
        }
      }
      batch = [];
      await this.prisma.db.bulkImportJob.update({ where: { id: job.id }, data: { totalRows: total, failedRows: errors.length } });
    };

    for await (const { row, data } of this.records(job)) {
      if (isBlank(data)) continue;
      total++;
      const r = schema.safeParse(data);
      if (!r.success) {
        fail({ row, raw: data }, importIssues(r.error.issues));
        continue;
      }
      const dup = seen.get(r.data.isbn13);
      if (dup) {
        fail({ row, raw: data }, [{ column: "isbn13", code: "duplicate_isbn", n: dup }]);
        continue;
      }
      seen.set(r.data.isbn13, row);
      batch.push({ row, raw: data, data: r.data });
      if (batch.length === BATCH) await flush();
    }
    if (batch.length) await flush();
    await this.prisma.db.bulkImportJob.update({
      where: { id: job.id },
      data: { totalRows: total, validRows: total - errors.length, failedRows: errors.length, createdRows: counts.created, updatedRows: counts.updated, stockChangedRows: counts.changed },
    });
    return { total, errors, bad, books, counts };
  }

  /** Pass 2: the valid rows, upserted by SKU (ISBN-13) in batches of 500 per transaction. */
  private async write(job: BulkImportJob, schema: ReturnType<typeof importRowSchema>, plan: Awaited<ReturnType<ImportWorker["validate"]>>) {
    await this.prisma.db.bulkImportJob.update({ where: { id: job.id }, data: { status: "IMPORTING" } });
    const counts: Counts = { created: 0, updated: 0, changed: 0 };
    let processed = 0;
    let batch: ValidRow[] = [];
    const flush = async () => {
      // ~7 statements carrying up to 500 rows each: allow more than the 15 s default on a slow link (measured ~8 s from a
      // 270 ms RTT / ~100 KB/s uplink; milliseconds when the service runs next to the database).
      await this.prisma.db.$transaction(
        async (tx) => {
          await this.writeBatch(tx, job, batch, plan, counts);
          await tx.bulkImportJob.update({ where: { id: job.id }, data: { processedRows: processed + batch.length } });
        },
        { timeout: 60_000 },
      );
      processed += batch.length;
      batch = [];
    };
    for await (const { row, data } of this.records(job)) {
      if (plan.bad.has(row) || isBlank(data)) continue;
      const r = schema.safeParse(data); // same file, so this passes; re-checked rather than trusting pass 1
      if (!r.success) throw new Error(`Row ${row} changed since validation: start the import again`);
      batch.push({ row, raw: data, data: r.data });
      if (batch.length === BATCH) await flush();
    }
    if (batch.length) await flush();
    return counts;
  }

  private async writeBatch(tx: Tx, job: BulkImportJob, batch: ValidRow[], plan: { errors: ImportRowIssues[]; books: Books }, counts: Counts) {
    const { books } = plan;
    // Lock the editions that already exist, so a concurrent sale or adjustment cannot interleave with this batch. In id
    // order, so it cannot deadlock with another multi-row locker (Phase 5 reservations must lock by id too).
    const existing = await tx.$queryRaw<
      { id: string; isbn13: string; productId: string; stockOnHand: number; stockReserved: number; lowStockThreshold: number; title: string }[]
    >`SELECT v.id, v.isbn13, v."productId", v."stockOnHand", v."stockReserved", v."lowStockThreshold", p.title
      FROM catalog."ProductVariant" v JOIN catalog."Product" p ON p.id = v."productId"
      WHERE v.isbn13 = ANY(${batch.map((r) => r.data.isbn13)}) ORDER BY v.id FOR UPDATE OF v`;
    const byIsbn = new Map(existing.map((v) => [v.isbn13, v]));
    const movements: Prisma.StockMovementCreateManyInput[] = [];
    const events: ReturnType<typeof lowStockEvent>[] = [];
    const changes: { id: string; from: number; qty: number }[] = [];
    const editions: { id: string; isbn13: string; productId: string }[] = [];
    const fresh: ValidRow[] = [];

    // Existing editions: stock_quantity is the new on-hand count; the difference is one BULK_IMPORT movement.
    for (const r of batch) {
      const v = byIsbn.get(r.data.isbn13);
      if (!v) {
        fresh.push(r);
        continue;
      }
      const qty = r.data.stock_quantity;
      if (qty < v.stockReserved) {
        plan.errors.push({ row: r.row, isbn13: rawIsbn(r.raw), issues: belowReserved(v.stockReserved) }); // reserved grew since pass 1
        continue;
      }
      counts.updated++;
      if (qty === v.stockOnHand) continue;
      counts.changed++;
      changes.push({ id: v.id, from: v.stockOnHand, qty });
      movements.push({ variantId: v.id, delta: qty - v.stockOnHand, reason: "BULK_IMPORT", refId: job.id, actorId: job.actorId });
      events.push(lowStockEvent(v, { ...v, stockOnHand: qty }));
    }
    if (changes.length)
      await tx.$executeRaw`UPDATE catalog."ProductVariant" v SET "stockOnHand" = c.qty, "updatedAt" = now()
        FROM unnest(${changes.map((c) => c.id)}::text[], ${changes.map((c) => c.qty)}::int[]) AS c(id, qty) WHERE v.id = c.id`;

    // New books: the first valid row of each book_handle that has no book yet (book columns of later rows are ignored).
    const newBooks = new Map<string, ImportRow>();
    for (const { data } of fresh) if (!books.has(data.book_handle) && !newBooks.has(data.book_handle)) newBooks.set(data.book_handle, data);
    if (newBooks.size) {
      const bases = [...newBooks.values()].map((b) => slugify(b.title) || "livre");
      const taken = new Set(
        (await tx.product.findMany({ where: { OR: [...new Set(bases)].map((b) => ({ slug: { startsWith: b } })) }, select: { slug: true } })).map((p) => p.slug),
      );
      const handleOf = new Map<string, string>();
      const data = [...newBooks].map(([handle, b], i) => {
        const slug = nextSlug(bases[i], taken);
        taken.add(slug);
        handleOf.set(slug, handle);
        return {
          categoryId: job.categoryId,
          title: b.title,
          subtitle: b.subtitle,
          authors: b.authors,
          publisher: b.publisher,
          publishedYear: b.published_year,
          pageCount: b.page_count,
          description: b.description,
          priceXaf: b.price_xaf,
          imageUrls: b.image_urls,
          slug,
        };
      });
      const created = await tx.product.createManyAndReturn({ data });
      for (const p of created) books.set(handleOf.get(p.slug)!, { productId: p.id, basePriceXaf: p.priceXaf, title: p.title });
      await tx.catalogAuditLog.createMany({
        data: created.map((p) => ({ actorId: job.actorId, action: "product.create", entity: "Product", entityId: p.id, after: toJson({ ...p, importJobId: job.id }) })),
      });
    }

    // New editions, with their opening stock as a BULK_IMPORT movement. The edition price overrides the book's when it differs.
    if (fresh.length) {
      const variants = await tx.productVariant.createManyAndReturn({
        data: fresh.map(({ data: r }) => {
          const book = books.get(r.book_handle)!;
          return {
            productId: book.productId,
            format: r.format,
            language: r.language,
            isbn13: r.isbn13,
            priceXaf: r.price_xaf === book.basePriceXaf ? null : r.price_xaf,
            stockOnHand: r.stock_quantity,
            lowStockThreshold: r.low_stock_threshold,
          };
        }),
      });
      counts.created += variants.length;
      const titleOf = new Map([...books.values()].map((b) => [b.productId, b.title]));
      for (const v of variants) {
        if (v.stockOnHand > 0) movements.push({ variantId: v.id, delta: v.stockOnHand, reason: "BULK_IMPORT", refId: job.id, actorId: job.actorId });
        events.push(lowStockEvent(null, { ...v, title: titleOf.get(v.productId)! })); // starts low/out: one alert
        editions.push({ id: v.id, isbn13: v.isbn13, productId: v.productId });
      }
    }
    // F24: what the product.create rows above do not cover (stock set on existing editions, new editions), per batch.
    if (changes.length || editions.length)
      await writeAudit(tx, { actorId: job.actorId, action: "import.batch", entity: "BulkImportJob", entityId: job.id, after: { stock: changes, editions } });
    if (movements.length) await tx.stockMovement.createMany({ data: movements });
    await saveEvents(tx, events);
  }
}

const belowReserved = (reserved: number): ImportIssue[] => [{ column: "stock_quantity", code: "below_reserved", n: reserved }];
