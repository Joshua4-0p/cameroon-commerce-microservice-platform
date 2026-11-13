"use server";

import { updateTag } from "next/cache";
import { TAGS } from "./catalog";
import { getSession } from "./session";

const CATALOG_EDITORS = ["ADMIN", "INVENTORY_MANAGER"];
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Storefront revalidation for the admin (T2c). Call it from the client right after a successful save so the
 * shop shows the change on the next request (updateTag: read-your-own-writes, no stale copy served).
 * - Book create/update: `revalidateCatalog({ productSlug: res.revalidate.productSlug })`
 * - Category create/update/delete: `revalidateCatalog({ categories: true })`
 * Server actions are public endpoints: the caller's session is checked here, not trusted from the client.
 */
export async function revalidateCatalog(input: { productSlug?: string; categories?: boolean }): Promise<void> {
  const { user } = await getSession();
  if (!user || !CATALOG_EDITORS.includes(user.role)) throw new Error("FORBIDDEN");
  const slug = input?.productSlug;
  if (slug !== undefined && (typeof slug !== "string" || slug.length > 200 || !SLUG.test(slug))) throw new Error("INVALID_SLUG");
  updateTag(TAGS.products);
  if (slug) updateTag(TAGS.product(slug));
  if (input?.categories === true) updateTag(TAGS.categories);
}
