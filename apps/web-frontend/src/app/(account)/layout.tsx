import { SessionPending } from "@/components/session-pending";
import { ShopChrome } from "@/components/shop/shop-chrome";
import { requireUser } from "@/lib/session";

// Account pages need a signed-in user; same chrome as the shop (§11.5).
export default async function AccountLayout({ children }: LayoutProps<"/">) {
  const user = await requireUser("/account");
  return <ShopChrome>{user ? children : <SessionPending />}</ShopChrome>;
}
