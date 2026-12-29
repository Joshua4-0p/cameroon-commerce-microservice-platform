import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { forbidden } from "next/navigation";
import { BookList } from "@/components/admin/book-list";
import { canOpen } from "@/lib/admin-nav";
import { getSession } from "@/lib/session";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("adminBooks"))("title") };
}

// Books > All books (§11.6 index shape), ADMIN + INVENTORY_MANAGER (the gateway enforces the same rule).
export default async function BooksPage() {
  const { user } = await getSession();
  if (!user || !canOpen(user.role, "/admin/products")) forbidden();
  return <BookList />;
}
