import { forbidden } from "next/navigation";
import { InventoryList } from "@/components/admin/inventory-list";
import { canOpen } from "@/lib/admin-nav";
import { getSession } from "@/lib/session";

// Books > Inventory (§11.6 index shape), ADMIN + INVENTORY_MANAGER. `?q=` prefills the search (the book form
// links here with the edition's ISBN); keyed so a new `q` starts a fresh search even if the page was kept alive.
export default async function InventoryPage({ searchParams }: PageProps<"/admin/inventory">) {
  const [{ user }, { q }] = await Promise.all([getSession(), searchParams]);
  if (!user || !canOpen(user.role, "/admin/inventory")) forbidden();
  const initialQ = typeof q === "string" ? q.slice(0, 200) : "";
  return <InventoryList key={initialQ} initialQ={initialQ} />;
}
