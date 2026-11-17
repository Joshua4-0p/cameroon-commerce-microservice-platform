import { forbidden } from "next/navigation";
import { ShippingManager } from "@/components/admin/shipping-manager";
import { canOpen } from "@/lib/admin-nav";
import { getSession } from "@/lib/session";

// Shipping (§11.6 index shape): the location tree with each node's delivery fee. ADMIN only, like the gateway routes.
export default async function ShippingPage() {
  const { user } = await getSession();
  if (!user || !canOpen(user.role, "/admin/shipping")) forbidden();
  return <ShippingManager />;
}
