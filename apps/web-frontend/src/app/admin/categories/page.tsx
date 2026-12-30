import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { forbidden } from "next/navigation";
import { CategoryManager } from "@/components/admin/category-manager";
import { canOpen } from "@/lib/admin-nav";
import { getSession } from "@/lib/session";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("adminCategories"))("title") };
}

// Books > Categories: the two-level tree manager, ADMIN + INVENTORY_MANAGER (the gateway enforces the same rule).
export default async function CategoriesPage() {
  const { user } = await getSession();
  if (!user || !canOpen(user.role, "/admin/categories")) forbidden();
  return <CategoryManager />;
}
