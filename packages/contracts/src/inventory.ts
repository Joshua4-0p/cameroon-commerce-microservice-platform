import { z } from "zod";
import { bookFormatSchema, type CatalogVariant, isbn13Schema, isPublicImageUrl, languageSchema } from "./catalog";
import {
  type BookFormat,
  IMPORT_CONTENT_TYPES,
  INVENTORY_STATUSES,
  type InventoryStatus,
  STOCK_ADJUST_REASONS,
  type StockAdjustReason,
} from "./constants";

// ---- Stock adjustments (G9, F10) ----

const MAX_STOCK = 1_000_000;
const pageSchema = z.coerce.number().pipe(z.int().min(1).max(10_000)).default(1);
const pageSizeSchema = (def: number) => z.coerce.number().pipe(z.int().min(1).max(100)).default(def);

/** POST /admin/variants/:id/stock. Exactly one of `delta` (signed change) or `newOnHand` (a stock count, CORRECTION only). */
export const adjustStockSchema = z
  .object({
    reason: z.enum(STOCK_ADJUST_REASONS),
    delta: z.int().min(-MAX_STOCK).max(MAX_STOCK).optional(),
    newOnHand: z.int().min(0).max(MAX_STOCK).optional(),
    note: z
      .string()
      .trim()
      .max(500)
      .optional()
      .transform((s) => s || undefined),
  })
  .superRefine((v, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    if ((v.delta === undefined) === (v.newOnHand === undefined)) issue("delta", "Send either delta or newOnHand");
    else if (v.newOnHand !== undefined) {
      if (v.reason !== "CORRECTION") issue("reason", "A stock count (newOnHand) is a CORRECTION");
    } else if (v.delta === 0) issue("delta", "delta must not be 0");
    else if ((v.reason === "RESTOCK" || v.reason === "RETURN") && v.delta! < 0) issue("delta", `${v.reason} adds copies: delta must be positive`);
    else if (v.reason === "DAMAGE" && v.delta! > 0) issue("delta", "DAMAGE removes copies: delta must be negative");
  });

/** GET /admin/inventory: one row per edition. `q` = title/author words or ISBN digits; `status` = badge filter. */
export const inventoryQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  status: z.enum(INVENTORY_STATUSES).optional(),
  page: pageSchema,
  pageSize: pageSizeSchema(50),
});

/** GET /admin/variants/:id/movements (newest first). */
export const movementsQuerySchema = z.object({ page: pageSchema, pageSize: pageSizeSchema(20) });

// ---- Bulk import (G8, F11) ----

/** The only file keys an import accepts: exactly the shape POST /admin/imports/sign issues (no other folder, no `..`). */
export const IMPORT_FILE_KEY = /^private\/imports\/\d{4}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(csv|json)$/;

export const signImportSchema = z.object({ contentType: z.enum(IMPORT_CONTENT_TYPES) });

export const startImportSchema = z.object({
  categoryId: z.string().min(1),
  fileKey: z.string().regex(IMPORT_FILE_KEY, "Upload the file through POST /admin/imports/sign first"),
  dryRun: z.boolean(),
});

export const listImportsQuerySchema = z.object({ limit: z.coerce.number().pipe(z.int().min(1).max(100)).default(20) });

/** A cell as text: trimmed, empty = absent. JSON numbers are accepted where text is expected (e.g. an ISBN). */
const cell = (v: unknown) => (typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() || undefined : v);
/** Whole numbers only; spaces are ignored so "4 500" (French spreadsheets) reads 4500. "4.5", "1e3", "abc" are rejected. */
const wholeCell = (v: unknown) => {
  const s = cell(v);
  if (typeof s !== "string") return s;
  const digits = s.replace(/\s/g, "");
  return /^-?\d+$/.test(digits) ? Number(digits) : Number.NaN;
};
/** ";"-separated values (a JSON array also works), blanks dropped. */
const listCell = (v: unknown) => {
  const items: unknown = Array.isArray(v) ? v : typeof v === "string" ? v.split(";") : (v ?? []);
  return Array.isArray(items) ? items.map((s: unknown) => (typeof s === "string" ? s.trim() : s)).filter((s) => s !== "") : items;
};

// Each check carries its own message: a schema-level `error` would otherwise also replace the min/max messages.
const maxChars = (max: number) => `At most ${max} characters`;
const required = (max: number) => z.preprocess(cell, z.string({ error: "Required" }).max(max, maxChars(max)));
const optional = (max: number) => z.preprocess(cell, z.string().max(max, maxChars(max)).optional());
const whole = (min: number, max: number) =>
  z
    .int({ error: "Enter a whole number" })
    .min(min, `Must be at least ${min}`)
    .max(max, `Must be at most ${max}`);

/**
 * One import row (one edition), keyed by IMPORT_COLUMNS. Book columns (title ... description, image_urls) are taken
 * from the FIRST valid row of each book_handle; edition columns (isbn13 ... low_stock_threshold) apply per row.
 * Images must already be uploads under `${publicBaseUrl}/public/products/`.
 */
export function importRowSchema(publicBaseUrl: string) {
  return z.object({
    book_handle: required(100),
    title: required(300),
    subtitle: optional(300),
    authors: z.preprocess(listCell, z.array(z.string().max(120)).min(1, "At least one author").max(20)),
    publisher: optional(200),
    published_year: z.preprocess(wholeCell, whole(1450, 2100).optional()),
    page_count: z.preprocess(wholeCell, whole(1, 20_000).optional()),
    description: z.preprocess(cell, z.string().max(20_000).default("")),
    isbn13: z.preprocess(cell, z.string({ error: "Required" }).pipe(isbn13Schema)),
    format: z.preprocess((v) => (typeof cell(v) === "string" ? (cell(v) as string).toUpperCase() : cell(v)), bookFormatSchema),
    language: z.preprocess(cell, z.string({ error: "Required" }).pipe(languageSchema)),
    price_xaf: z.preprocess(wholeCell, whole(0, 100_000_000)),
    stock_quantity: z.preprocess(wholeCell, whole(0, MAX_STOCK)),
    low_stock_threshold: z.preprocess(wholeCell, whole(0, MAX_STOCK).default(5)),
    image_urls: z.preprocess(
      listCell,
      z
        .array(z.string())
        .max(12)
        .refine((urls) => urls.every((u) => isPublicImageUrl(u, publicBaseUrl, "public/products")), {
          error: `Each image must be an upload under ${publicBaseUrl.replace(/\/$/, "")}/public/products/`,
        }),
    ),
  });
}
export type ImportRow = z.output<ReturnType<typeof importRowSchema>>;

// ---- Types ----

export type AdjustStockInput = z.input<typeof adjustStockSchema>;
export type InventoryQuery = z.input<typeof inventoryQuerySchema>;
export type StartImportInput = z.input<typeof startImportSchema>;

/** REST response shapes (absent optional fields are omitted). */
export interface StockAdjustmentResponse {
  variant: CatalogVariant;
  /** Applied change; 0 when newOnHand equalled the current count (nothing written). */
  delta: number;
  /** Call revalidateCatalog({ productSlug }) after a change. */
  revalidate: { productSlug: string };
}
export interface StockMovementItem {
  id: string;
  delta: number;
  reason: StockAdjustReason | "INITIAL" | "BULK_IMPORT" | "SALE";
  note?: string;
  /** Import job id, order id... */
  refId?: string;
  actorId?: string;
  createdAt: string;
}
export interface StockMovementPageResponse {
  items: StockMovementItem[];
  total: number;
  page: number;
  pageSize: number;
}
export interface InventoryRow {
  variantId: string;
  productId: string;
  title: string;
  slug: string;
  authors: string[];
  imageUrl?: string;
  format: BookFormat;
  language: string;
  isbn13: string;
  stockOnHand: number;
  stockReserved: number;
  stockAvailable: number;
  lowStockThreshold: number;
  status: InventoryStatus;
  isActive: boolean;
  productActive: boolean;
}
export interface InventoryPageResponse {
  items: InventoryRow[];
  total: number;
  page: number;
  pageSize: number;
}
export type ImportStatus = "QUEUED" | "VALIDATING" | "IMPORTING" | "DONE" | "FAILED";
export interface ImportRowError {
  /** CSV: spreadsheet row (header = row 1). JSON: 1-based array position. */
  row: number;
  isbn13: string;
  error: string;
}
export interface ImportJob {
  id: string;
  status: ImportStatus;
  categoryId: string;
  fileKey: string;
  dryRun: boolean;
  totalRows: number;
  validRows: number;
  failedRows: number;
  processedRows: number;
  createdRows: number;
  updatedRows: number;
  stockChangedRows: number;
  /** 0-100. */
  progress: number;
  /** First 50 invalid rows. */
  errorsPreview: ImportRowError[];
  /** Present when there are invalid rows: download through GET /admin/imports/:id/report. */
  errorReportKey?: string;
  /** Why the job FAILED. */
  error?: string;
  actorId: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
}
export interface SignImportResponse {
  /** POST a multipart form to `url` with every entry of `fields`, then the file as `file` (last). */
  url: string;
  fields: Record<string, string>;
  /** Send as `fileKey` to POST /admin/imports. */
  key: string;
  maxBytes: number;
}
export interface ImportReportResponse {
  /** Presigned GET, valid for `expiresIn` seconds. */
  url: string;
  expiresIn: number;
}
