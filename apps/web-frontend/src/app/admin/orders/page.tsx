import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { forbidden } from "next/navigation";
import { OrderList } from "@/components/admin/order-list";
import { canOpen } from "@/lib/admin-nav";
import { parseOrderFilters } from "@/lib/admin-orders";
import { getSession } from "@/lib/session";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("adminOrders"))("title") };
}

// Orders (§11.6 index shape), every staff role. The URL holds the tab and filters (?view=toShip from the Home to-do
// card, ?q= from the global search, ?customerId= from a customer's page); keyed so a new URL starts a fresh list.
export default async function OrdersPage({ searchParams }: PageProps<"/admin/orders">) {
  const [{ user }, sp] = await Promise.all([getSession(), searchParams]);
  if (!user || !canOpen(user.role, "/admin/orders")) forbidden();
  const initial = parseOrderFilters(sp);
  return <OrderList key={JSON.stringify(initial)} initial={initial} role={user.role} />;
}
