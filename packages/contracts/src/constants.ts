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

/** "en" or "fr" (the default) from any input: a cookie, a gRPC field. */
export const asLocale = (v: unknown): Locale => (v === "en" ? "en" : "fr");

/**
 * Import row errors (F01): a stable code per cell problem, rendered FR/EN by importIssueMessage. `n` is the limit
 * (too_small, too_large, too_long, too_many), the first row with the same ISBN (duplicate_isbn) or the reserved copies.
 */
export const IMPORT_ERROR_CODES = ["required", "invalid", "not_whole_number", "too_small", "too_large", "too_long", "too_many", "duplicate_isbn", "below_reserved"] as const;
export type ImportErrorCode = (typeof IMPORT_ERROR_CODES)[number];
export interface ImportIssue {
  column: string;
  code: ImportErrorCode;
  n?: number;
}

const IMPORT_MESSAGES: Record<Locale, Record<Exclude<ImportErrorCode, "invalid">, (n?: number) => string> & { invalid: Record<string, string> }> = {
  fr: {
    required: () => "obligatoire",
    not_whole_number: () => "nombre entier attendu, ex. 4500",
    too_small: (n) => `au moins ${n}`,
    too_large: (n) => `au plus ${n}`,
    too_long: (n) => `${n} caractères maximum`,
    too_many: (n) => `${n} valeurs maximum`,
    duplicate_isbn: (n) => `même ISBN-13 que la ligne ${n}`,
    below_reserved: (n) => `ne peut pas être inférieur aux ${n} exemplaires réservés par des commandes en cours`,
    invalid: {
      isbn13: "ISBN-13 invalide : 13 chiffres commençant par 978 ou 979, vérifiez le dernier chiffre",
      format: "utilisez PAPERBACK, HARDCOVER ou POCKET",
      language: "code à 2 lettres attendu, ex. fr ou en",
      image_urls: "chaque image doit d'abord être envoyée dans l'admin (adresse sous …/public/products/)",
      other: "valeur invalide",
    },
  },
  en: {
    required: () => "required",
    not_whole_number: () => "enter a whole number, e.g. 4500",
    too_small: (n) => `must be at least ${n}`,
    too_large: (n) => `must be at most ${n}`,
    too_long: (n) => `at most ${n} characters`,
    too_many: (n) => `at most ${n} values`,
    duplicate_isbn: (n) => `same ISBN-13 as row ${n}`,
    below_reserved: (n) => `cannot be below the ${n} copies reserved for pending orders`,
    invalid: {
      isbn13: "not a valid ISBN-13: 13 digits starting with 978 or 979, check the last digit",
      format: "use PAPERBACK, HARDCOVER or POCKET",
      language: "use a 2-letter code, e.g. fr or en",
      image_urls: "each image must be uploaded in the admin first (address under …/public/products/)",
      other: "invalid value",
    },
  },
};

/** "price_xaf : nombre entier attendu, ex. 4500" / "price_xaf: enter a whole number, e.g. 4500". */
export function importIssueMessage(i: ImportIssue, locale: Locale): string {
  const m = IMPORT_MESSAGES[locale];
  const text = i.code === "invalid" ? (m.invalid[i.column] ?? m.invalid.other) : (m[i.code]?.(i.n) ?? m.invalid.other);
  return `${i.column}${locale === "fr" ? " : " : ": "}${text}`;
}

/** The error report exists in both languages: `<jobId>.csv` (FR, the stored key) and `<jobId>.en.csv`. */
export const importReportKey = (key: string, locale: Locale) => (locale === "en" ? key.replace(/\.csv$/, ".en.csv") : key);
/** Every issue of one row, in one language, "; "-separated (the API `error` and the report's error cell). */
export const importErrorText = (issues: readonly ImportIssue[], locale: Locale) => issues.map((i) => importIssueMessage(i, locale)).join("; ");

// ---- Locations, shipping & address book (Phase 4) ----

/** The Cameroon tree, root first. A CITY spanning several sub-divisions (Douala, Yaoundé...) sits directly under its DIVISION. */
export const LOCATION_LEVELS = ["COUNTRY", "REGION", "DIVISION", "SUBDIVISION", "CITY", "QUARTER"] as const;
export type LocationLevel = (typeof LOCATION_LEVELS)[number];
/** The parent levels a node of each level may hang under. */
export const PARENT_LEVELS: Record<LocationLevel, readonly LocationLevel[]> = {
  COUNTRY: [],
  REGION: ["COUNTRY"],
  DIVISION: ["REGION"],
  SUBDIVISION: ["DIVISION"],
  CITY: ["SUBDIVISION", "DIVISION"],
  QUARTER: ["CITY"],
};
/** What an admin can add (and delete while unused); regions and divisions are the official, seeded ones. */
export const CREATABLE_LOCATION_LEVELS = ["SUBDIVISION", "CITY", "QUARTER"] as const;
export type CreatableLocationLevel = (typeof CREATABLE_LOCATION_LEVELS)[number];
/** Levels "set for all ... in this node" can target (every descendant at that level). */
export const BULK_RATE_LEVELS = ["DIVISION", "SUBDIVISION", "CITY", "QUARTER"] as const;
export const MAX_ADDRESSES_PER_USER = 20;

// ---- Cart, checkout & orders (Phase 5) ----

/** httpOnly guest-cart cookie (F03): an opaque random token set by the gateway; order-service stores only its hash. */
export const GUEST_CART_COOKIE = "guest_token";
/** Guest carts (and their cookie) live this long after their last change. */
export const GUEST_CART_DAYS = 30;
/** Per line and per cart. Adding past the per-line cap keeps the line at the cap. */
export const CART_MAX_QUANTITY = 20;
export const CART_MAX_LINES = 50;
/** Why a cart line cannot be bought as it is: the edition or book is no longer sold, none left, or fewer than asked. */
export const CART_ISSUES = ["UNAVAILABLE", "OUT_OF_STOCK", "INSUFFICIENT_STOCK"] as const;
export type CartIssue = (typeof CART_ISSUES)[number];

/** POST /checkout header: a fresh random value (a UUID) per checkout attempt; a retry of the same attempt reuses it. */
export const IDEMPOTENCY_HEADER = "idempotency-key";

/** Order lifecycle (G2). */
export const ORDER_STATUSES = ["PENDING_PAYMENT", "PAID", "PROCESSING", "SHIPPED", "DELIVERED", "CANCELLED", "EXPIRED", "REFUNDED"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/**
 * The only allowed status changes (G2); each one is written to the order's status history.
 * PENDING_PAYMENT becomes PAID on payment (Phase 6) or EXPIRED when the 15-minute window ends (sweeper).
 * EXPIRED -> PAID: a payment confirmed after the window, when the copies could be taken again (G5).
 * CANCELLED -> REFUNDED: a cancelled order that had been paid. Fulfilment steps are Phase 9 (admin).
 */
export const ORDER_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  PENDING_PAYMENT: ["PAID", "CANCELLED", "EXPIRED"],
  EXPIRED: ["PAID"],
  PAID: ["PROCESSING", "CANCELLED", "REFUNDED"],
  PROCESSING: ["SHIPPED", "CANCELLED", "REFUNDED"],
  SHIPPED: ["DELIVERED"],
  DELIVERED: ["REFUNDED"],
  CANCELLED: ["REFUNDED"],
  REFUNDED: [],
};
export const canTransition = (from: OrderStatus, to: OrderStatus) => ORDER_TRANSITIONS[from].includes(to);

// ---- Admin operations (Phase 9) ----

/** Statuses staff set by hand (F09): fulfilment steps and cancel. PAID comes from payments; REFUNDED with refunds (Phase 16). */
export const STAFF_ORDER_TARGETS = ["PROCESSING", "SHIPPED", "DELIVERED", "CANCELLED"] as const satisfies readonly OrderStatus[];
export type StaffOrderTarget = (typeof STAFF_ORDER_TARGETS)[number];
/** Who may set which status (the gateway enforces it): fulfilment = ADMIN + INVENTORY_MANAGER; cancel = ADMIN only. */
export const ORDER_STATUS_ROLES: Record<StaffOrderTarget, readonly Role[]> = {
  PROCESSING: ["ADMIN", "INVENTORY_MANAGER"],
  SHIPPED: ["ADMIN", "INVENTORY_MANAGER"],
  DELIVERED: ["ADMIN", "INVENTORY_MANAGER"],
  CANCELLED: ["ADMIN"],
};
/** The next fulfilment step of an order (the primary button on its page, §11.6); undefined when there is none. */
export const NEXT_ORDER_STATUS: Partial<Record<OrderStatus, StaffOrderTarget>> = { PAID: "PROCESSING", PROCESSING: "SHIPPED", SHIPPED: "DELIVERED" };
/** Orders index tabs (§11.6 saved views) -> the statuses each shows (empty = all). */
export const ADMIN_ORDER_VIEWS = {
  all: [],
  unpaid: ["PENDING_PAYMENT"],
  toShip: ["PAID", "PROCESSING"],
  shipped: ["SHIPPED"],
  delivered: ["DELIVERED"],
  cancelled: ["CANCELLED"],
} as const satisfies Record<string, readonly OrderStatus[]>;
export type AdminOrderTab = keyof typeof ADMIN_ORDER_VIEWS;
/** Dashboard days and admin date filters are store days: Cameroon, UTC+1 all year (no DST). */
export const STORE_TIME_ZONE = "Africa/Douala";
export const STORE_UTC_OFFSET = "+01:00";

// ---- Payments (Phase 6) ----

/** Mobile Money operators collected through Campay (S4). */
export const PAYMENT_CHANNELS = ["MTN_MOMO", "ORANGE_MONEY"] as const;
export type PaymentChannel = (typeof PAYMENT_CHANNELS)[number];
/** PENDING: waiting for the customer to approve on the phone. SUCCESSFUL, FAILED, EXPIRED (no answer in time) end it (U5). */
export const PAYMENT_STATUSES = ["PENDING", "SUCCESSFUL", "FAILED", "EXPIRED"] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

/**
 * Cameroon mobile prefixes (the 3 digits after +237) per operator (F05). The UI pre-selects the operator from the
 * payer's phone; the customer can always change it. ponytail: hand-kept table, update it when operators get new ranges.
 */
export const OPERATOR_PREFIXES: Record<PaymentChannel, RegExp> = {
  MTN_MOMO: /^6(7\d|5[0-4]|8[0-4])/,
  ORANGE_MONEY: /^6(9\d|5[5-9]|8[5-9]|40)/,
};
/** "6 77 12 34 56", "+237 699..." -> the likely operator, or undefined (another operator or not a mobile number). */
export function guessChannel(phone: string): PaymentChannel | undefined {
  const digits = phone.replace(/\D/g, "").replace(/^237(?=\d{9}$)/, "");
  if (digits.length !== 9) return undefined;
  return PAYMENT_CHANNELS.find((c) => OPERATOR_PREFIXES[c].test(digits));
}

// ---- Events & notifications (Phase 7) ----

/** Admin notification kinds (S6, F13): the bell renders its text from `type` + `data` (title/body are a fallback). */
export const NOTIFICATION_TYPES = ["ORDER_CREATED", "PAYMENT_SUCCEEDED", "PAYMENT_FAILED", "REFUND_NEEDED", "LOW_STOCK", "OUT_OF_STOCK", "BULK_IMPORT_DONE"] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];
/** Notification centre filter tabs -> the types they show. */
export const NOTIFICATION_GROUPS = {
  orders: ["ORDER_CREATED"],
  payments: ["PAYMENT_SUCCEEDED", "PAYMENT_FAILED", "REFUND_NEEDED"],
  stock: ["LOW_STOCK", "OUT_OF_STOCK"],
  imports: ["BULK_IMPORT_DONE"],
} as const satisfies Record<string, readonly NotificationType[]>;
export type NotificationGroup = keyof typeof NOTIFICATION_GROUPS;

/** Admin email topics (F17 admin channel, per-user preference): new orders, payments (incl. refunds), low/out of stock. */
export const EMAIL_TOPICS = ["orders", "payments", "stock"] as const;
export type EmailTopic = (typeof EMAIL_TOPICS)[number];
/** Which topics a role receives at all (show only these toggles). */
export const EMAIL_TOPICS_BY_ROLE: Record<StaffRole, readonly EmailTopic[]> = {
  ADMIN: ["orders", "payments", "stock"],
  SUPPORT_AGENT: ["orders", "payments"],
  INVENTORY_MANAGER: ["stock"],
};

/** Socket.IO namespaces on the gateway (NEXT_PUBLIC_WS_URL): staff notifications, and the signed-in user's own updates. */
export const ADMIN_NAMESPACE = "/admin";
export const ME_NAMESPACE = "/me";
/** /admin event: a NotificationView. */
export const NOTIFICATION_EVENT = "notification";
/** /me events: payloads are MeOrderEvent / MePaymentEvent (contracts notifications.ts). */
export const ME_EVENTS = ["order.status_changed", "payment.succeeded", "payment.failed"] as const;
export type MeEvent = (typeof ME_EVENTS)[number];

// ---- Live chat (Phase 8: S5, F14, F21 typing) ----

/** Socket.IO namespace of the live chat (same cookie auth as /admin and /me). */
export const CHAT_NAMESPACE = "/chat";
/** Staff who see and answer conversations (the inbox). INVENTORY_MANAGER has no chat access. */
export const CHAT_STAFF_ROLES = ["ADMIN", "SUPPORT_AGENT"] as const;
export const isChatStaff = (role: string) => (CHAT_STAFF_ROLES as readonly string[]).includes(role);
/** A message is plain text (the web app renders it as text, never HTML), 1..CHAT_MESSAGE_MAX characters after trimming. */
export const CHAT_MESSAGE_MAX = 2000;
/** Sends (messages + new conversations) per user per window, shared by every gateway instance (Redis). */
export const CHAT_SEND_LIMIT = { limit: 20, windowMs: 10_000 } as const;
/** Inbox views (GET /admin/conversations?view=). open = not closed. */
export const CHAT_VIEWS = ["open", "mine", "unassigned", "closed", "all"] as const;
export type ChatView = (typeof CHAT_VIEWS)[number];
/** Client -> server events on /chat (each with an ack callback, except typing). */
export const CHAT_CLIENT_EVENTS = { start: "conversation.start", send: "message.send", typing: "typing", read: "read" } as const;
/** Server -> client events on /chat. */
export const CHAT_SERVER_EVENTS = { ready: "ready", message: "message", conversation: "conversation", typing: "typing", read: "read", unavailable: "unavailable" } as const;
/** Ack error codes (ack = { error: { code, message } }). */
export const CHAT_ERROR_CODES = ["INVALID_ARGUMENT", "NOT_FOUND", "PERMISSION_DENIED", "FAILED_PRECONDITION", "RATE_LIMITED", "UNAVAILABLE", "INTERNAL"] as const;
export type ChatErrorCode = (typeof CHAT_ERROR_CODES)[number];

// ---- Catalogue helpers (zod-free; the schemas are in catalog.ts) ----

/** Folders an admin may upload images to (R7); the rest of the bucket is server-only. */
export const IMAGE_UPLOAD_FOLDERS = {
  "public/products": { maxBytes: 5 * 1024 * 1024 },
  "public/categories": { maxBytes: 2 * 1024 * 1024 },
} as const;
export type ImageFolder = keyof typeof IMAGE_UPLOAD_FOLDERS;
export const IMAGE_CONTENT_TYPES = ["image/jpeg", "image/png", "image/webp", "image/avif"] as const;

/** Strips spaces and hyphens ("978-2-07-036002-4" -> "9782070360024"). */
export const normalizeIsbn = (s: string) => s.replace(/[\s-]/g, "");

/** ISBN-13: 13 digits, 978/979 prefix, weights 1,3,1,3... and the sum is a multiple of 10. */
export function isValidIsbn13(raw: string): boolean {
  const s = normalizeIsbn(raw);
  if (!/^97[89]\d{10}$/.test(s)) return false;
  let sum = 0;
  for (let i = 0; i < 13; i++) sum += Number(s[i]) * (i % 2 ? 3 : 1);
  return sum % 10 === 0;
}
