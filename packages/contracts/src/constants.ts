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
