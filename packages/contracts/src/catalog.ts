import { z } from "zod";

// ---- Book catalogue (§11.8): a product is a book, a variant is an edition with its ISBN-13 as SKU ----

export const BOOK_FORMATS = ["PAPERBACK", "HARDCOVER", "POCKET"] as const;
export type BookFormat = (typeof BOOK_FORMATS)[number];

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

/** Edition price: its own override when set, otherwise the book's base price (integer XAF, U2). */
export const effectivePriceXaf = (basePriceXaf: number, overrideXaf?: number | null) => overrideXaf ?? basePriceXaf;

/**
 * An image URL a product or category may store: an object we issued an upload for, i.e.
 * `${S3_PUBLIC_BASE_URL}/${folder}/...` with no query, fragment or `..` tricks (checked on the parsed URL).
 */
export function isPublicImageUrl(url: string, publicBaseUrl: string, folder: ImageFolder): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  const prefix = `${publicBaseUrl.replace(/\/$/, "")}/${folder}/`;
  return u.href === url && !u.search && !u.hash && url.startsWith(prefix) && url.length > prefix.length;
}

// ---- Field rules ----

export const isbn13Schema = z
  .string()
  .transform(normalizeIsbn)
  .refine(isValidIsbn13, "Enter a valid ISBN-13 (13 digits starting with 978 or 979)");
export const bookFormatSchema = z.enum(BOOK_FORMATS);
/** ISO 639-1 code, stored lower case. */
export const languageSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z]{2}$/, "Use a 2-letter ISO 639-1 code, e.g. fr or en");
export const priceXafSchema = z.int().min(0).max(100_000_000);
const stockSchema = z.int().min(0).max(1_000_000);
const text = (max: number) => z.string().trim().min(1).max(max);
/** null or "" clears an optional text field. */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((s) => (s === "" ? null : s));
const imageUrlsSchema = z.array(z.url()).max(12);

// ---- Categories ----

export const createCategorySchema = z.object({
  nameFr: text(80),
  nameEn: text(80),
  parentId: z.string().min(1).nullish(),
  imageUrl: z.url().nullish(),
  sortOrder: z.int().min(0).max(10_000).optional(),
});
export const updateCategorySchema = createCategorySchema
  .partial()
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Nothing to update");

// ---- Books and editions ----

/** One edition. `id` present = update that edition, absent = add a new one. */
export const variantInputSchema = z.object({
  id: z.string().min(1).optional(),
  format: bookFormatSchema,
  language: languageSchema,
  isbn13: isbn13Schema,
  /** null/absent = the book's base price. */
  priceXaf: priceXafSchema.nullish(),
  /** Opening stock of a NEW edition (an INITIAL stock movement). Later changes go through inventory (Phase 4). */
  stockOnHand: stockSchema.optional(),
  lowStockThreshold: stockSchema.default(5),
  isActive: z.boolean().default(true),
});

/** An existing edition in PATCH: only the fields sent change. `priceXaf: null` = back to the base price. */
export const variantPatchSchema = z.object({
  id: z.string().min(1),
  format: bookFormatSchema.optional(),
  language: languageSchema.optional(),
  isbn13: isbn13Schema.optional(),
  priceXaf: priceXafSchema.nullish(),
  lowStockThreshold: stockSchema.optional(),
  isActive: z.boolean().optional(),
});

const uniqueIsbns = (vs: { isbn13?: string }[]) => {
  const isbns = vs.flatMap((v) => (v.isbn13 ? [v.isbn13] : []));
  return new Set(isbns).size === isbns.length;
};

const bookFields = {
  categoryId: z.string().min(1),
  title: text(300),
  subtitle: optionalText(300),
  authors: z.array(text(120)).min(1).max(20),
  publisher: optionalText(200),
  publishedYear: z.int().min(1450).max(2100).nullish(),
  pageCount: z.int().min(1).max(20_000).nullish(),
  description: z.string().trim().max(20_000),
  /** Base price; each edition may override it. */
  priceXaf: priceXafSchema,
  /** Ordered public URLs, front cover first (from POST /admin/uploads/sign). */
  imageUrls: imageUrlsSchema,
  isActive: z.boolean(),
};

export const createProductSchema = z.object({
  ...bookFields,
  description: bookFields.description.default(""),
  imageUrls: imageUrlsSchema.default([]),
  isActive: z.boolean().default(true),
  variants: z.array(variantInputSchema).min(1).max(30).refine(uniqueIsbns, "Each edition needs its own ISBN-13"),
});

/**
 * Every field optional. `variants` lists only the editions to change (with `id`: a partial patch) or add (no `id`:
 * a full new edition); editions not listed are left as they are.
 */
export const updateProductSchema = z
  .object({
    ...bookFields,
    variants: z
      .array(z.union([variantPatchSchema, variantInputSchema.omit({ id: true })]))
      .max(30)
      .refine(uniqueIsbns, "Each edition needs its own ISBN-13"),
  })
  .partial()
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Nothing to update");

// ---- Listing / search (storefront category & search pages, admin book list) ----

export const PRODUCT_SORTS = ["relevance", "newest", "price_asc", "price_desc"] as const;
export type ProductSort = (typeof PRODUCT_SORTS)[number];

const queryBool = z.preprocess((v) => (v === "true" || v === "1" ? true : v === "false" || v === "0" ? false : v), z.boolean());

/** Query string of GET /products (values arrive as strings). */
export const listProductsQuerySchema = z.object({
  /** Category id or slug; includes its sub-categories. */
  category: z.string().trim().min(1).optional(),
  /** Title, subtitle, author words (prefix match, accents ignored) or an ISBN. */
  q: z.string().trim().max(200).optional(),
  inStock: queryBool.optional(),
  author: z.string().trim().min(1).max(120).optional(),
  language: languageSchema.optional(),
  format: bookFormatSchema.optional(),
  minPrice: z.coerce.number().pipe(priceXafSchema).optional(),
  maxPrice: z.coerce.number().pipe(priceXafSchema).optional(),
  /** Default: relevance when `q` is set, otherwise newest. */
  sort: z.enum(PRODUCT_SORTS).optional(),
  page: z.coerce.number().pipe(z.int().min(1).max(10_000)).default(1),
  pageSize: z.coerce.number().pipe(z.int().min(1).max(100)).default(24),
});

export const signUploadSchema = z.object({
  folder: z.enum(Object.keys(IMAGE_UPLOAD_FOLDERS) as [ImageFolder, ...ImageFolder[]]),
  contentType: z.enum(IMAGE_CONTENT_TYPES),
});

// ---- Types ----

export type CreateCategoryInput = z.input<typeof createCategorySchema>;
export type UpdateCategoryInput = z.input<typeof updateCategorySchema>;
export type VariantInput = z.input<typeof variantInputSchema>;
export type VariantPatch = z.input<typeof variantPatchSchema>;
export type CreateProductInput = z.input<typeof createProductSchema>;
export type UpdateProductInput = z.input<typeof updateProductSchema>;
export type ListProductsQuery = z.input<typeof listProductsQuerySchema>;
export type SignUploadInput = z.input<typeof signUploadSchema>;

/** REST response shapes (gRPC objects as the gateway returns them; absent optional fields are omitted). */
export interface CatalogCategory {
  id: string;
  nameFr: string;
  nameEn: string;
  slug: string;
  parentId?: string;
  imageUrl?: string;
  sortOrder: number;
}
export interface CatalogVariant {
  id: string;
  productId: string;
  format: BookFormat;
  language: string;
  /** Also the SKU. */
  isbn13: string;
  /** The edition's own price, when it overrides the base price. */
  priceOverrideXaf?: number;
  /** What the customer pays: override or base price. */
  priceXaf: number;
  stockOnHand: number;
  stockReserved: number;
  stockAvailable: number;
  lowStockThreshold: number;
  isActive: boolean;
}
export interface CatalogProduct {
  id: string;
  categoryId: string;
  title: string;
  subtitle?: string;
  authors: string[];
  publisher?: string;
  publishedYear?: number;
  pageCount?: number;
  slug: string;
  description: string;
  /** Base price. */
  priceXaf: number;
  imageUrls: string[];
  isActive: boolean;
  /** Public endpoints return active editions only. */
  variants: CatalogVariant[];
  createdAt: string;
  updatedAt: string;
}
export interface ProductFacets {
  authors: { value: string; count: number }[];
  languages: { value: string; count: number }[];
  formats: { value: BookFormat; count: number }[];
  minPriceXaf?: number;
  maxPriceXaf?: number;
}
export interface ProductPageResponse {
  items: CatalogProduct[];
  total: number;
  page: number;
  pageSize: number;
  facets?: ProductFacets;
}
/** Admin mutations: the slugs the storefront must revalidate. */
export interface ProductMutationResponse {
  product: CatalogProduct;
  revalidate: { productSlug: string; categorySlugs: string[] };
}
export interface SignUploadResponse {
  /** POST a multipart form to `url` with every entry of `fields`, then the file as `file` (last). */
  url: string;
  fields: Record<string, string>;
  key: string;
  /** Store this on the product/category once the upload succeeded. */
  publicUrl: string;
  maxBytes: number;
}
