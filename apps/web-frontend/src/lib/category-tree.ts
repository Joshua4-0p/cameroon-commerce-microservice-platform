// zod-free: runs in client components
import type { CatalogCategory } from "@repo/contracts";
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";

export type CategoryNode = CatalogCategory & { children: CatalogCategory[] };

export const CATEGORIES_KEY = ["admin-categories"];

/**
 * Every category for the admin (category manager, book form, book list filter). `no-store`: the public endpoint
 * is browser-cacheable for 60 s, and the admin must see its own edits at once.
 */
export const useCategories = () =>
  useQuery({
    queryKey: CATEGORIES_KEY,
    queryFn: async () => (await api<{ items?: CatalogCategory[] }>("/categories", { cache: "no-store" })).items ?? [],
  });

export const categoryName = (c: Pick<CatalogCategory, "nameFr" | "nameEn">, locale: string) => (locale === "en" ? c.nameEn : c.nameFr);

/** <select> options: each shelf followed by its sub-categories as "Shelf › Sub-category" (readable when closed and by screen readers). */
export const categoryOptions = (items: CatalogCategory[], locale: string) =>
  buildTree(items).flatMap((top) => [
    { value: top.id, label: categoryName(top, locale) },
    ...top.children.map((c) => ({ value: c.id, label: `${categoryName(top, locale)} › ${categoryName(c, locale)}` })),
  ]);

const bySortOrder = (a: CatalogCategory, b: CatalogCategory) => a.sortOrder - b.sortOrder || a.nameFr.localeCompare(b.nameFr);

/** Two-level tree (§11.8) in display order, the same order as the storefront (sortOrder, then French name). */
export function buildTree(items: CatalogCategory[]): CategoryNode[] {
  return items
    .filter((c) => !c.parentId)
    .sort(bySortOrder)
    .map((top) => ({ ...top, children: items.filter((c) => c.parentId === top.id).sort(bySortOrder) }));
}

/**
 * Moves one category up (-1) or down (+1) among its siblings (already in display order) and returns the
 * `{id, sortOrder}` PATCHes needed: siblings are renumbered 0..n-1, and only those whose number changes are sent.
 */
export function reorder(siblings: CatalogCategory[], id: string, delta: -1 | 1): { id: string; sortOrder: number }[] {
  const from = siblings.findIndex((c) => c.id === id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= siblings.length) return [];
  const order = [...siblings];
  [order[from], order[to]] = [order[to], order[from]];
  return order.flatMap((c, i) => (c.sortOrder === i ? [] : [{ id: c.id, sortOrder: i }]));
}

/** sortOrder for a new category: after its last sibling. */
export const nextSortOrder = (siblings: CatalogCategory[]) => Math.max(-1, ...siblings.map((c) => c.sortOrder)) + 1;
