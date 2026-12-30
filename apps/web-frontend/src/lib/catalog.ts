import type { CatalogCategory, CatalogProduct, ProductPageResponse } from "@repo/contracts";
import { cacheLife, cacheTag } from "next/cache";
import { API_INTERNAL_URL, SERVER_FETCH_TIMEOUT_MS } from "./session";

/**
 * Cache tags of the public catalogue data. The admin expires them after a save through revalidateCatalog
 * (lib/catalog-actions.ts). Lists are one tag: a book edit can move it in any list (search, price sort, home).
 */
export const TAGS = {
  categories: "categories",
  products: "products",
  product: (slug: string) => `product:${slug}`,
};

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`${API_INTERNAL_URL}${path}`, { signal: AbortSignal.timeout(SERVER_FETCH_TIMEOUT_MS) });
  // Thrown, so a failure is never cached: the next request tries again.
  if (!res.ok) throw new Error(`GET ${path} ${res.status}`);
  return (await res.json()) as T;
}

/** Every category, flat and ordered (build the tree from parentId). Changes only through the admin. */
export async function getCategories(): Promise<CatalogCategory[]> {
  "use cache";
  cacheLife("hours");
  cacheTag(TAGS.categories);
  return (await getJson<{ items?: CatalogCategory[] }>("/categories")).items ?? [];
}

export interface ProductQuery {
  q?: string;
  category?: string;
  author?: string;
  language?: string;
  format?: string;
  minPrice?: number;
  maxPrice?: number;
  inStock?: boolean;
  sort?: string;
  page?: number;
  pageSize?: number;
}

/** A listed book; `isNew` (published this year or last) drives the card's "New" badge. */
export type ListedProduct = CatalogProduct & { isNew: boolean };

/** One page of books. Minutes: stock moves without an admin edit (orders, Phase 5), so lists refresh on their own. */
export async function listProducts(query: ProductQuery): Promise<ProductPageResponse & { items: ListedProduct[] }> {
  "use cache";
  cacheLife("minutes");
  cacheTag(TAGS.products);
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== "") qs.set(k, String(v));
  const page = await getJson<ProductPageResponse>(`/products?${qs}`);
  // The clock is read here, inside the cache scope, not while rendering (Cache Components forbid that).
  const newSince = new Date().getFullYear() - 1;
  return { ...page, items: page.items.map((p) => ({ ...p, isNew: (p.publishedYear ?? 0) >= newSince })) };
}

/** One book by slug, or null when it does not exist or is inactive (cached too; a save expires the tag). */
export async function getProduct(slug: string): Promise<CatalogProduct | null> {
  "use cache";
  cacheLife("minutes");
  cacheTag(TAGS.product(slug));
  const res = await fetch(`${API_INTERNAL_URL}/products/${encodeURIComponent(slug)}`, { signal: AbortSignal.timeout(SERVER_FETCH_TIMEOUT_MS) });
  if (res.status === 404 || res.status === 400) return null;
  if (!res.ok) throw new Error(`GET /products/${slug} ${res.status}`);
  return (await res.json()) as CatalogProduct;
}

/** Category name in the page's language (categories carry both). */
export const catName = (c: Pick<CatalogCategory, "nameFr" | "nameEn">, locale: string) => (locale === "en" ? c.nameEn : c.nameFr);
