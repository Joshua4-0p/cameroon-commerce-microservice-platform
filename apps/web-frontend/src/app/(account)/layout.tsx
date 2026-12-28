import { Providers } from "@/components/providers";
import { SessionPending } from "@/components/session-pending";
import { ShopChrome } from "@/components/shop/shop-chrome";
import { requireUser } from "@/lib/session";

// Kept out of search results (robots.txt disallows these paths too).
export const metadata = { robots: { index: false, follow: false } };

// Account pages need a signed-in user; same chrome as the shop (§11.5). TanStack Query (Providers) for the account
// pages only: the storefront does not ship it.
// Signed-in only: entering this section waits for the session check (requireUser may redirect), so it may block.
export const instant = false;

export default async function AccountLayout({ children }: LayoutProps<"/">) {
  const user = await requireUser("/account");
  return <ShopChrome>{user ? <Providers>{children}</Providers> : <SessionPending />}</ShopChrome>;
}
