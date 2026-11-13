import { type BookFormat, listProductsQuerySchema, type ProductSort } from "@repo/contracts";

/** Catalogue filters as they live in the URL (§11.5 category page and search). */
export interface Filters {
  q?: string;
  category?: string;
  author?: string;
  language?: string;
  format?: BookFormat;
  minPrice?: number;
  maxPrice?: number;
  inStock?: boolean;
  sort?: ProductSort;
  page: number;
  /** "Load more": first page shown; pages `from`..`page` are listed together. */
  from?: number;
}

export const PAGE_SIZE = 24;
/** ponytail: "Load more" stacks at most 5 pages (120 books); past that the oldest page drops off. */
const MAX_STACK = 5;

const KEYS = ["q", "category", "author", "language", "format", "minPrice", "maxPrice", "inStock", "sort", "page", "from"] as const;
const FIELDS = ["q", "category", "author", "language", "format", "minPrice", "maxPrice", "inStock", "sort", "page"] as const;

type SearchParams = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

/**
 * URL -> filters. Each value is checked with the gateway's own schema (listProductsQuerySchema) and dropped when
 * invalid, so a bad parameter never breaks the page and the API never gets a value it would reject.
 */
export function parseFilters(sp: SearchParams): Filters {
  const out: Record<string, unknown> = {};
  for (const k of FIELDS) {
    const r = listProductsQuerySchema.shape[k].safeParse(first(sp[k]));
    if (r.success && r.data !== undefined && r.data !== "") out[k] = r.data;
  }
  const f = out as unknown as Filters;
  f.page ??= 1;
  if (f.inStock === false) delete f.inStock;
  const from = Number(first(sp.from));
  if (Number.isInteger(from) && from >= 1 && from < f.page) f.from = Math.max(from, f.page - MAX_STACK + 1);
  return f;
}

/** Filters -> query string (stable key order; defaults left out). */
export function filtersQuery(f: Partial<Filters>): string {
  const sp = new URLSearchParams();
  for (const k of KEYS) {
    const v = f[k];
    if (v === undefined || v === "" || v === false || (k === "page" && v === 1)) continue;
    sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}

/** Link for a change of filters. Anything but a page change goes back to page 1. */
export function filterHref(path: string, f: Filters, patch: Partial<Filters>): string {
  return path + filtersQuery({ ...f, page: 1, from: undefined, ...patch });
}

/** The pages listed together ("Load more" stacks them). */
export function shownPages(f: Filters): number[] {
  const start = f.from ?? f.page;
  return Array.from({ length: f.page - start + 1 }, (_, i) => start + i);
}

/** Gateway query for one page of results (`category` comes from the route on category pages). */
export function apiQuery(f: Filters, page: number, category = f.category) {
  return {
    q: f.q,
    category,
    author: f.author,
    language: f.language,
    format: f.format,
    minPrice: f.minPrice,
    maxPrice: f.maxPrice,
    inStock: f.inStock,
    sort: f.sort,
    page,
    pageSize: PAGE_SIZE,
  };
}

/** Number of active filters (shown on the mobile "Filters" button). */
export const activeFilterCount = (f: Filters) =>
  [f.author, f.language, f.format, f.minPrice ?? f.maxPrice, f.inStock, f.category].filter((v) => v !== undefined).length;
