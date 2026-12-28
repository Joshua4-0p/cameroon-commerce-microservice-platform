// Admin book form (§11.6 details shape) as plain values: inputs hold strings, so the form keeps exactly what the
// user typed; the API body is built and validated with the shared zod schema only on save.
import type { BookFormat, CatalogProduct, createProductSchema, UpdateProductInput, z } from "@repo/contracts";
import { isValidIsbn13, normalizeIsbn } from "@repo/contracts/constants";

export interface EditionValues {
  /** Saved editions only; a new edition has none until the book is saved. */
  id?: string;
  format: BookFormat;
  language: string;
  isbn13: string;
  /** "" = uses the book's base price. */
  priceXaf: string;
  /** Opening stock, new editions only (later changes go through inventory). */
  stockOnHand: string;
  lowStockThreshold: string;
  isActive: boolean;
}

export interface BookValues {
  categoryId: string;
  title: string;
  subtitle: string;
  authors: string[];
  publisher: string;
  publishedYear: string;
  pageCount: string;
  description: string;
  priceXaf: string;
  imageUrls: string[];
  isActive: boolean;
  variants: EditionValues[];
}

/** Edition languages offered in the admin (ISO 639-1); a saved edition in another language keeps its own. */
export const LANGUAGES = ["fr", "en", "de", "es", "it", "pt", "ar", "ja", "zh"];

export const newEdition =(format: BookFormat = "PAPERBACK", language = "fr"): EditionValues => ({
  format,
  language,
  isbn13: "",
  priceXaf: "",
  stockOnHand: "",
  lowStockThreshold: "5",
  isActive: true,
});

const str = (n: number | undefined) => (n === undefined ? "" : String(n));

/** Form values for a saved book, or an empty book with one edition (new page). */
export function toValues(p?: CatalogProduct): BookValues {
  if (!p)
    return {
      categoryId: "",
      title: "",
      subtitle: "",
      authors: [],
      publisher: "",
      publishedYear: "",
      pageCount: "",
      description: "",
      priceXaf: "",
      imageUrls: [],
      isActive: true,
      variants: [newEdition()],
    };
  return {
    categoryId: p.categoryId,
    title: p.title,
    subtitle: p.subtitle ?? "",
    authors: p.authors,
    publisher: p.publisher ?? "",
    publishedYear: str(p.publishedYear),
    pageCount: str(p.pageCount),
    description: p.description,
    priceXaf: String(p.priceXaf),
    imageUrls: p.imageUrls,
    isActive: p.isActive,
    variants: p.variants.map((v) => ({
      id: v.id,
      format: v.format,
      language: v.language,
      isbn13: v.isbn13,
      priceXaf: str(v.priceOverrideXaf),
      stockOnHand: "",
      lowStockThreshold: String(v.lowStockThreshold),
      isActive: v.isActive,
    })),
  };
}

/** "12 500" -> 12500, "" -> null (a required number left empty fails validation; an optional one is cleared). */
const num = (s: string) => {
  const t = s.replace(/\s/g, "");
  return t === "" ? null : Number(t);
};
const opt = (s: string) => s.trim() || null;

/** The create-shaped body (POST /admin/products); also what the PATCH diff compares. */
export function toBody(v: BookValues) {
  return {
    categoryId: v.categoryId,
    title: v.title.trim(),
    subtitle: opt(v.subtitle),
    authors: v.authors,
    publisher: opt(v.publisher),
    publishedYear: num(v.publishedYear),
    pageCount: num(v.pageCount),
    description: v.description.trim(),
    priceXaf: num(v.priceXaf),
    imageUrls: v.imageUrls,
    isActive: v.isActive,
    variants: v.variants.map((e) => ({
      ...(e.id && { id: e.id }),
      format: e.format,
      language: e.language,
      isbn13: normalizeIsbn(e.isbn13),
      priceXaf: num(e.priceXaf),
      ...(!e.id && num(e.stockOnHand) !== null && { stockOnHand: num(e.stockOnHand) }),
      lowStockThreshold: num(e.lowStockThreshold),
      isActive: e.isActive,
    })),
  };
}

export type CreateBody = z.output<typeof createProductSchema>;
/** The gateway's schema, passed in: the editor loads zod lazily (lib/lazy-schema.ts). */
export type BookSchema = typeof createProductSchema;

/**
 * Validates the whole book with the gateway's own schema. Errors are keyed by form path ("title",
 * "variants.1.isbn13", "variants" for the list itself) with a message key under adminBooks.errors.
 */
export function validate(v: BookValues, schema: BookSchema): { body?: CreateBody; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  // Duplicate ISBNs are marked on the fields themselves (the schema's list-level check only runs once the rest is valid).
  const isbns = v.variants.map((e) => normalizeIsbn(e.isbn13));
  isbns.forEach((s, i) => {
    if (s && isbns.indexOf(s) !== i) errors[`variants.${i}.isbn13`] = "isbnDuplicate";
  });
  const r = schema.safeParse(toBody(v));
  if (r.success && !Object.keys(errors).length) return { body: r.data, errors };
  for (const i of r.error?.issues ?? []) {
    const path = i.path.join(".");
    if (path === "variants" && i.code === "custom") continue; // the duplicate ISBNs, already marked above
    errors[path] ??= path === "variants" ? "variantsMin" : String(i.path.at(-1));
  }
  return { errors };
}

const BOOK_KEYS = [
  "categoryId",
  "title",
  "subtitle",
  "authors",
  "publisher",
  "publishedYear",
  "pageCount",
  "description",
  "priceXaf",
  "imageUrls",
  "isActive",
] as const;
const EDITION_KEYS = ["format", "language", "isbn13", "priceXaf", "lowStockThreshold", "isActive"] as const;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * PATCH /admin/products/:id body: only what changed between the saved values and the form. A saved edition sends
 * `{id, ...changed fields}` (`priceXaf: null` = back to the base price); a new edition is sent in full, without id.
 * Returns null when nothing changed. Call it after `validate` succeeded.
 */
export function toPatch(saved: BookValues, current: BookValues): UpdateProductInput | null {
  const a = toBody(saved);
  const b = toBody(current);
  const patch: Record<string, unknown> = {};
  for (const k of BOOK_KEYS) if (!same(a[k], b[k])) patch[k] = b[k];

  const variants: Record<string, unknown>[] = [];
  for (const e of b.variants) {
    if (!e.id) {
      const { priceXaf, ...rest } = e;
      variants.push(priceXaf === null ? rest : e);
      continue;
    }
    const before = a.variants.find((x) => x.id === e.id);
    const changed: Record<string, unknown> = {};
    for (const k of EDITION_KEYS) if (!before || !same(before[k], e[k])) changed[k] = e[k];
    if (Object.keys(changed).length) variants.push({ id: e.id, ...changed });
  }
  if (variants.length) patch.variants = variants;
  return Object.keys(patch).length ? (patch as UpdateProductInput) : null;
}

export type IsbnState = "empty" | "incomplete" | "invalid" | "valid";

/** Live ISBN-13 feedback while typing: hyphens and spaces are ignored; the checksum is checked once 13 digits are in. */
export function isbnState(raw: string): IsbnState {
  const s = normalizeIsbn(raw);
  if (s === "") return "empty";
  if (!/^\d+$/.test(s) || s.length > 13 || (s.length >= 3 && !/^97[89]/.test(s))) return "invalid";
  if (s.length < 13) return "incomplete";
  return isValidIsbn13(s) ? "valid" : "invalid";
}
