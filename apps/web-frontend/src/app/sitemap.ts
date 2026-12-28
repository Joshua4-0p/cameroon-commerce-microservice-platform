import type { MetadataRoute } from "next";
import { connection } from "next/server";
import { SITE_URL } from "@/lib/brand";
import { getCategories, listProducts } from "@/lib/catalog";
import { LEGAL_PAGES } from "@/lib/legal";

/**
 * sitemap.xml: home, categories, every active book, the legal pages. Built at request time (connection()), not at
 * `next build` (no gateway there); the catalogue reads are the cached ones the pages use.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  await connection();
  const url = (path: string) => `${SITE_URL}${path}`;
  const [categories, first] = await Promise.all([getCategories(), listProducts({ pageSize: 100, page: 1 })]);
  const rest = await Promise.all(
    Array.from({ length: Math.min(Math.ceil(first.total / 100), 500) - 1 }, (_, i) => listProducts({ pageSize: 100, page: i + 2 })),
  );
  const books = [first, ...rest].flatMap((p) => p.items);
  return [
    { url: url("/"), changeFrequency: "daily", priority: 1 },
    { url: url("/categories"), changeFrequency: "weekly", priority: 0.6 },
    ...categories.map((c) => ({ url: url(`/c/${c.slug}`), changeFrequency: "daily" as const, priority: c.parentId ? 0.7 : 0.8 })),
    ...books.map((b) => ({ url: url(`/p/${b.slug}`), lastModified: b.updatedAt, changeFrequency: "weekly" as const, priority: 0.9 })),
    ...LEGAL_PAGES.map((p) => ({ url: url(`/${p}`), changeFrequency: "yearly" as const, priority: 0.2 })),
  ];
}
