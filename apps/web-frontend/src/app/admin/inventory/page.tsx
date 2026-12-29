import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { forbidden } from "next/navigation";
import { InventoryList } from "@/components/admin/inventory-list";
import { canOpen } from "@/lib/admin-nav";
import { getSession } from "@/lib/session";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("adminInventory"))("title") };
}

// Books > Inventory (§11.6 index shape), ADMIN + INVENTORY_MANAGER. `?q=` prefills the search (the book form
// links here with the edition's ISBN); `?status=low|out` opens that tab (Home's to-do cards); keyed so a new URL
// starts a fresh list even if the page was kept alive.
export default async function InventoryPage({ searchParams }: PageProps<"/admin/inventory">) {
  const [{ user }, { q, status }] = await Promise.all([getSession(), searchParams]);
  if (!user || !canOpen(user.role, "/admin/inventory")) forbidden();
  const initialQ = typeof q === "string" ? q.slice(0, 200) : "";
  const view = status === "low" || status === "out" ? status : "all";
  return <InventoryList key={`${view}:${initialQ}`} initialQ={initialQ} initialView={view} />;
}
