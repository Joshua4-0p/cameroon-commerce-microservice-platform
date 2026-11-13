// Plain constants and helpers with no zod import, so client components can use them without bundling zod:
// import them from "@repo/contracts/constants" there (the root entry re-exports everything here).

// ---- Auth, shared by the gateway and the web app ----

/** httpOnly cookies set by the gateway (R3). The web app never reads their values. */
export const ACCESS_COOKIE = "access_token";
export const REFRESH_COOKIE = "refresh_token";

/**
 * CSRF: every non-GET request to the gateway must carry this header (any non-empty value, send "1").
 * Browsers cannot add a custom header cross-site without a CORS preflight, which only our origin passes.
 */
export const CSRF_HEADER = "x-csrf";

export const ROLES = ["CUSTOMER", "ADMIN", "INVENTORY_MANAGER", "SUPPORT_AGENT"] as const;
export type Role = (typeof ROLES)[number];
export const STAFF_ROLES = ["ADMIN", "INVENTORY_MANAGER", "SUPPORT_AGENT"] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export const LOCALES = ["fr", "en"] as const;
export type Locale = (typeof LOCALES)[number];

// ---- Book catalogue (§11.8) ----

export const BOOK_FORMATS = ["PAPERBACK", "HARDCOVER", "POCKET"] as const;
export type BookFormat = (typeof BOOK_FORMATS)[number];

/** Edition price: its own override when set, otherwise the book's base price (integer XAF, U2). */
export const effectivePriceXaf = (basePriceXaf: number, overrideXaf?: number | null) => overrideXaf ?? basePriceXaf;

// ---- Inventory & bulk import (Phase 3) ----

/** Manual stock adjustments. RESTOCK/RETURN add, DAMAGE removes, CORRECTION is a signed change or a stock count. */
export const STOCK_ADJUST_REASONS = ["RESTOCK", "CORRECTION", "DAMAGE", "RETURN"] as const;
export type StockAdjustReason = (typeof STOCK_ADJUST_REASONS)[number];
export const INVENTORY_STATUSES = ["in", "low", "out"] as const;
export type InventoryStatus = (typeof INVENTORY_STATUSES)[number];

/**
 * Bulk-import CSV template columns, in order (the row schema has exactly these keys). One row per edition; rows
 * sharing `book_handle` are one book. `authors` and `image_urls` hold several values separated by ";".
 */
export const IMPORT_COLUMNS = [
  "book_handle",
  "title",
  "subtitle",
  "authors",
  "publisher",
  "published_year",
  "page_count",
  "description",
  "isbn13",
  "format",
  "language",
  "price_xaf",
  "stock_quantity",
  "low_stock_threshold",
  "image_urls",
] as const;
export type ImportColumn = (typeof IMPORT_COLUMNS)[number];
/** Upload rules of `private/imports/` (R7): S3 enforces them through the presigned POST. */
export const IMPORT_CONTENT_TYPES = ["text/csv", "application/json"] as const;
export const IMPORT_MAX_BYTES = 20 * 1024 * 1024;
